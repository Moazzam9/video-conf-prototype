import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import type { ApiErrorResponse, TurnCredentials } from '@video-conf/shared';
import { extractBearerToken, verifyToken } from './auth.js';
import type { SignalingConfig } from './env.js';

const TURN_FETCH_TIMEOUT_MS = 5000;

interface RawIceServer {
  urls?: unknown;
  username?: unknown;
  credential?: unknown;
}

function toStringArray(value: unknown): string[] {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed ? [trimmed] : [];
  }
  if (Array.isArray(value)) {
    return value
      .filter((item): item is string => typeof item === 'string')
      .map((item) => item.trim())
      .filter(Boolean);
  }
  return [];
}

function isTurnUrl(url: string): boolean {
  const lower = url.toLowerCase();
  return lower.startsWith('turn:') || lower.startsWith('turns:');
}

function containsSecretLeak(value: string, config: SignalingConfig): boolean {
  if (config.turnApiKey && value.includes(config.turnApiKey)) return true;
  if (config.turnRestUrl && value.includes(config.turnRestUrl)) return true;
  return false;
}

/**
 * Normalizes Metered's ICE server array into a single TurnCredentials object,
 * preferring entries containing turn: or turns: URLs.
 */
export function normalizeMeteredIceServers(
  raw: unknown,
  config: SignalingConfig,
): TurnCredentials | null {
  if (!Array.isArray(raw)) return null;

  const candidates = raw
    .filter((entry): entry is RawIceServer => Boolean(entry) && typeof entry === 'object')
    .map((entry) => ({
      urls: toStringArray(entry.urls),
      username: typeof entry.username === 'string' ? entry.username.trim() : '',
      credential: typeof entry.credential === 'string' ? entry.credential.trim() : '',
    }))
    .filter((entry) => entry.urls.length > 0 && entry.username.length > 0 && entry.credential.length > 0);

  const turnEntries = candidates.filter((entry) => entry.urls.some(isTurnUrl));
  const primary = turnEntries[0];
  if (!primary) return null;

  const urlSet = new Set<string>();
  for (const entry of turnEntries) {
    if (entry.username === primary.username && entry.credential === primary.credential) {
      for (const url of entry.urls) {
        if (isTurnUrl(url)) {
          urlSet.add(url);
        }
      }
    }
  }

  const urls = Array.from(urlSet);
  if (urls.length === 0) return null;

  // Defense-in-depth: never return any upstream API key or endpoint URL.
  if (
    containsSecretLeak(primary.username, config) ||
    containsSecretLeak(primary.credential, config) ||
    urls.some((url) => containsSecretLeak(url, config))
  ) {
    return null;
  }

  return {
    urls,
    username: primary.username,
    credential: primary.credential,
    ttl: config.turnTtlSeconds,
  };
}

export async function fetchTurnCredentials(
  config: SignalingConfig,
  userId: string,
  logger: FastifyBaseLogger,
  correlationId?: string,
): Promise<{ ok: true; credentials: TurnCredentials } | { ok: false; code: 'turn-unavailable' }> {
  if (!config.turnRestUrl || !config.turnApiKey || config.turnRestUrl.includes('?')) {
    logger.warn({ correlationId, userId, reason: 'not-configured' }, 'turn-credentials unavailable');
    return { ok: false, code: 'turn-unavailable' };
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), TURN_FETCH_TIMEOUT_MS);

  try {
    const endpoint = `${config.turnRestUrl}?apiKey=${encodeURIComponent(config.turnApiKey)}`;
    const response = await fetch(endpoint, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });

    if (!response.ok) {
      logger.warn(
        { correlationId, userId, status: response.status },
        'turn-credentials upstream returned non-200',
      );
      return { ok: false, code: 'turn-unavailable' };
    }

    const body: unknown = await response.json();
    const normalized = normalizeMeteredIceServers(body, config);
    if (!normalized) {
      logger.warn(
        { correlationId, userId, reason: 'invalid-shape' },
        'turn-credentials normalization failed',
      );
      return { ok: false, code: 'turn-unavailable' };
    }

    logger.info(
      { correlationId, userId, ttl: normalized.ttl, urlCount: normalized.urls.length },
      `turn-credentials issued for userId=${userId} ttl=${normalized.ttl}`,
    );
    return { ok: true, credentials: normalized };
  } catch (err) {
    const reason =
      err instanceof Error && err.name === 'AbortError' ? 'timeout' : 'network-error';
    // Never log the raw error object because fetch errors can include the request URL.
    logger.warn({ correlationId, userId, reason }, 'turn-credentials upstream fetch failed');
    return { ok: false, code: 'turn-unavailable' };
  } finally {
    clearTimeout(timeout);
  }
}

export function registerTurnRoutes(app: FastifyInstance, config: SignalingConfig): void {
  app.get('/turn-credentials', async (request, reply) => {
    const token = extractBearerToken(request.headers.authorization);
    const authResult = verifyToken(token, undefined, config.jwtSecret);
    if (!authResult.ok) {
      const errorBody: ApiErrorResponse = {
        error: authResult.message,
        code: authResult.code,
      };
      return reply.status(401).send(errorBody);
    }

    const turnResult = await fetchTurnCredentials(
      config,
      authResult.payload.userId,
      request.log,
      request.id,
    );
    if (!turnResult.ok) {
      const errorBody: ApiErrorResponse = {
        error: 'TURN credentials temporarily unavailable',
        code: 'turn-unavailable',
      };
      return reply.status(503).send(errorBody);
    }

    reply.header('Cache-Control', 'no-store');
    return reply.status(200).send(turnResult.credentials);
  });
}
