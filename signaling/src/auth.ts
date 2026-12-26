import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import jwt from 'jsonwebtoken';
import type {
  ApiErrorResponse,
  AuthErrorCode,
  AuthTokenPayload,
  AuthTokenResponse,
  User,
  UserRole,
} from '@video-conf/shared';
import type { SignalingConfig } from './env.js';

const ROOM_ID_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/;
const MAX_DISPLAY_NAME_LEN = 64;

export type VerifyTokenResult =
  | { ok: true; payload: AuthTokenPayload }
  | { ok: false; code: AuthErrorCode; message: string };

function isUserRole(value: unknown): value is UserRole {
  return value === 'host' || value === 'participant';
}

function isValidAuthPayload(decoded: unknown): decoded is AuthTokenPayload {
  if (!decoded || typeof decoded !== 'object') return false;
  const obj = decoded as Record<string, unknown>;
  return (
    typeof obj.userId === 'string' &&
    obj.userId.length > 0 &&
    typeof obj.displayName === 'string' &&
    obj.displayName.length > 0 &&
    typeof obj.roomId === 'string' &&
    obj.roomId.length > 0 &&
    isUserRole(obj.role) &&
    typeof obj.exp === 'number' &&
    Number.isFinite(obj.exp)
  );
}

export function signToken(
  input: { displayName: string; roomId: string; role?: UserRole },
  secret: string,
  ttlSeconds: number,
): AuthTokenResponse {
  const user: User = {
    userId: crypto.randomUUID(),
    displayName: input.displayName,
    roomId: input.roomId,
    role: input.role ?? 'participant',
  };

  const payload: AuthTokenPayload = {
    ...user,
    exp: Math.floor(Date.now() / 1000) + ttlSeconds,
  };

  const token = jwt.sign(payload, secret, { algorithm: 'HS256' });
  return { token, user };
}

export function verifyToken(
  token: string | undefined,
  roomId?: string,
  secret: string = process.env.JWT_SECRET ?? '',
): VerifyTokenResult {
  if (!token || typeof token !== 'string' || token.trim() === '') {
    return { ok: false, code: 'unauthorized', message: 'Missing authentication token' };
  }

  if (!secret) {
    return { ok: false, code: 'invalid-token', message: 'Server auth secret unavailable' };
  }

  let decoded: unknown;
  try {
    decoded = jwt.verify(token.trim(), secret, { algorithms: ['HS256'] });
  } catch (err) {
    if (err instanceof jwt.TokenExpiredError) {
      return { ok: false, code: 'token-expired', message: 'Authentication token has expired' };
    }
    return { ok: false, code: 'invalid-token', message: 'Invalid authentication token' };
  }

  if (!isValidAuthPayload(decoded)) {
    return { ok: false, code: 'invalid-token', message: 'Malformed authentication token payload' };
  }

  if (roomId && decoded.roomId !== roomId) {
    return { ok: false, code: 'wrong-room', message: 'Token roomId does not match requested room' };
  }

  return { ok: true, payload: decoded };
}

export function extractBearerToken(authHeader: string | undefined): string | undefined {
  if (!authHeader) return undefined;
  const match = /^Bearer\s+(\S+)$/i.exec(authHeader.trim());
  return match?.[1];
}

function parseTokenRequest(
  body: unknown,
): { ok: true; value: { displayName: string; roomId: string; role: UserRole } } | { ok: false; error: string } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, error: 'Request body must be a JSON object' };
  }

  const raw = body as Record<string, unknown>;
  const displayName = typeof raw.displayName === 'string' ? raw.displayName.trim() : '';
  const roomId = typeof raw.roomId === 'string' ? raw.roomId.trim() : '';

  if (displayName.length === 0 || displayName.length > MAX_DISPLAY_NAME_LEN) {
    return { ok: false, error: `displayName must be a non-empty string (max ${MAX_DISPLAY_NAME_LEN} chars)` };
  }

  if (!ROOM_ID_PATTERN.test(roomId)) {
    return {
      ok: false,
      error: 'roomId must be 1-64 characters matching letters, numbers, underscores, or hyphens',
    };
  }

  let role: UserRole = 'participant';
  if (raw.role !== undefined) {
    if (!isUserRole(raw.role)) {
      return { ok: false, error: "role must be 'host' or 'participant'" };
    }
    role = raw.role;
  }

  return { ok: true, value: { displayName, roomId, role } };
}

export function registerAuthRoutes(app: FastifyInstance, config: SignalingConfig): void {
  app.post('/auth/token', async (request, reply) => {
    const parsed = parseTokenRequest(request.body);
    if (!parsed.ok) {
      const errorBody: ApiErrorResponse = { error: parsed.error, code: 'invalid-request' };
      return reply.status(400).send(errorBody);
    }

    const result = signToken(parsed.value, config.jwtSecret, config.jwtTtlSeconds);
    request.log.info(
      { userId: result.user.userId, roomId: result.user.roomId, role: result.user.role },
      'auth token issued',
    );
    return reply.status(200).send(result);
  });
}
