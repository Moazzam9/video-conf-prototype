import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { Server as SocketIOServer } from 'socket.io';
import type { SfuBridge, SfuPeerContext } from '@video-conf/sfu';
import {
  SOCKET_EVENTS,
  type AdaptationEvent,
  type AuthTokenPayload,
  type ClientToServerEvents,
  type ProducerClosedEvent,
  type ServerToClientEvents,
  type SignalingErrorCode,
} from '@video-conf/shared';
import { verifyToken } from './auth.js';
import type { SignalingConfig } from './env.js';
import { RoomRegistry } from './rooms.js';

interface SocketData {
  user: AuthTokenPayload;
  token: string;
  correlationId: string;
  joinedRoomId?: string;
}

export type TypedSocketIOServer = SocketIOServer<
  ClientToServerEvents,
  ServerToClientEvents,
  Record<string, never>,
  SocketData
>;

function safeAck<T>(ack: unknown, payload: T): void {
  if (typeof ack === 'function') {
    (ack as (res: T) => void)(payload);
  }
}

export interface AttachedSocketServer {
  io: TypedSocketIOServer;
  rooms: RoomRegistry;
  broadcastProducerClosed: (roomId: string, event: ProducerClosedEvent) => void;
  broadcastAdaptation: (roomId: string, event: AdaptationEvent) => void;
}

export function attachSocketServer(
  app: FastifyInstance,
  config: SignalingConfig,
  sfu: SfuBridge,
): AttachedSocketServer {
  const rooms = new RoomRegistry();

  const io: TypedSocketIOServer = new SocketIOServer(app.server, {
    cors: {
      origin: config.corsOrigin,
      credentials: true,
    },
  });

  if (sfu.setAdaptationListener) {
    sfu.setAdaptationListener(({ socketId, payload }) => {
      io.to(socketId).emit(SOCKET_EVENTS.ADAPTATION, payload);
    });
  }

  // Handshake JWT verification with distinct connect_error messages.
  io.use((socket, next) => {
    const rawToken =
      typeof socket.handshake.auth?.token === 'string'
        ? socket.handshake.auth.token
        : undefined;
    const requestedRoomId =
      typeof socket.handshake.auth?.roomId === 'string' &&
      socket.handshake.auth.roomId.trim() !== ''
        ? socket.handshake.auth.roomId.trim()
        : undefined;

    const result = verifyToken(rawToken, requestedRoomId, config.jwtSecret);
    if (!result.ok) {
      app.log.warn(
        { socketId: socket.id, code: result.code },
        'socket handshake rejected',
      );
      return next(new Error(result.code));
    }

    const headerCid = socket.handshake.headers['x-correlation-id'];
    const correlationId =
      typeof headerCid === 'string' && headerCid.trim() !== ''
        ? headerCid.trim()
        : crypto.randomUUID();

    socket.data.user = result.payload;
    socket.data.token = rawToken!.trim();
    socket.data.correlationId = correlationId;
    next();
  });

  io.on('connection', (socket) => {
    const log = app.log.child({
      socketId: socket.id,
      userId: socket.data.user.userId,
      correlationId: socket.data.correlationId,
    });

    log.info({ roomId: socket.data.user.roomId }, 'socket connected');

    const getPeerContext = (): SfuPeerContext | null => {
      const roomId = socket.data.joinedRoomId;
      if (!roomId) return null;
      return {
        roomId,
        socketId: socket.id,
        userId: socket.data.user.userId,
      };
    };

    const emitError = (error: SignalingErrorCode, message: string): void => {
      socket.emit(SOCKET_EVENTS.ERROR, { error, message });
    };

    const leaveCurrentRoom = async (): Promise<void> => {
      const roomId = socket.data.joinedRoomId;
      if (!roomId) return;

      socket.data.joinedRoomId = undefined;
      const removed = rooms.leaveRoom(roomId, socket.id);
      await socket.leave(roomId);
      const closedProducerIds = await sfu.closePeer({
        roomId,
        socketId: socket.id,
        userId: socket.data.user.userId,
      });

      for (const producerId of closedProducerIds) {
        socket.to(roomId).emit(SOCKET_EVENTS.PRODUCER_CLOSED, {
          producerId,
          userId: socket.data.user.userId,
        });
      }

      if (removed) {
        socket.to(roomId).emit(SOCKET_EVENTS.PEER_LEFT, {
          userId: removed.userId,
          roomId,
        });
        log.info(
          { roomId, remaining: rooms.getRoomSize(roomId), closedProducers: closedProducerIds.length },
          'peer left room',
        );
      }
    };

    socket.on(SOCKET_EVENTS.JOIN, async (req, ack) => {
      const roomId = typeof req?.roomId === 'string' ? req.roomId.trim() : '';
      if (!roomId) {
        emitError('invalid-request', 'roomId is required');
        return safeAck(ack, { error: 'invalid-request', message: 'roomId is required' });
      }

      const tokenCheck = verifyToken(socket.data.token, roomId, config.jwtSecret);
      if (!tokenCheck.ok) {
        emitError(tokenCheck.code, tokenCheck.message);
        return safeAck(ack, { error: tokenCheck.code, message: tokenCheck.message });
      }

      if (socket.data.joinedRoomId && socket.data.joinedRoomId !== roomId) {
        await leaveCurrentRoom();
      }

      const { userId, displayName, role } = tokenCheck.payload;
      const user = { userId, displayName, roomId, role };
      const joined = rooms.joinRoom(roomId, socket.id, user);
      if (!joined.ok) {
        emitError('room-full', 'Room has reached maximum capacity');
        return safeAck(ack, { error: 'room-full', message: 'Room has reached maximum capacity' });
      }

      socket.data.joinedRoomId = roomId;
      await socket.join(roomId);

      let rtpCapabilities: Record<string, unknown> | undefined;
      if (sfu.getRouterRtpCapabilities) {
        try {
          rtpCapabilities = (await sfu.getRouterRtpCapabilities(roomId)) as unknown as Record<
            string,
            unknown
          >;
        } catch (err) {
          log.error(
            { roomId, errName: err instanceof Error ? err.name : 'unknown' },
            'failed to fetch router RTP capabilities on join',
          );
        }
      }

      const existingProducers = sfu.listProducers
        ? sfu.listProducers(roomId, socket.id).map((p) => ({
            producerId: p.producerId,
            userId: p.userId,
            kind: p.kind,
          }))
        : [];

      socket.to(roomId).emit(SOCKET_EVENTS.PEER_JOINED, { user });
      log.info({ roomId, roomSize: rooms.getRoomSize(roomId) }, 'peer joined room');
      return safeAck(ack, {
        ok: true as const,
        peers: joined.existingPeers,
        ...(rtpCapabilities ? { rtpCapabilities } : {}),
        existingProducers,
      });
    });

    socket.on(SOCKET_EVENTS.LEAVE, async (_req, ack) => {
      await leaveCurrentRoom();
      return safeAck(ack, { ok: true as const });
    });

    socket.on(SOCKET_EVENTS.TRANSPORT_CREATE, async (req, ack) => {
      const ctx = getPeerContext();
      if (!ctx) {
        return safeAck(ack, { error: 'unauthorized', message: 'Join a room first' });
      }
      const res = await sfu.createTransport(ctx, req);
      return safeAck(ack, res);
    });

    socket.on(SOCKET_EVENTS.CONNECT_TRANSPORT, async (req, ack) => {
      const ctx = getPeerContext();
      if (!ctx) {
        return safeAck(ack, { error: 'unauthorized', message: 'Join a room first' });
      }
      const res = await sfu.connectTransport(ctx, req);
      return safeAck(ack, res);
    });

    socket.on(SOCKET_EVENTS.PRODUCE, async (req, ack) => {
      const ctx = getPeerContext();
      if (!ctx) {
        return safeAck(ack, { error: 'unauthorized', message: 'Join a room first' });
      }
      const res = await sfu.produce(ctx, req);
      if ('ok' in res && res.ok) {
        socket.to(ctx.roomId).emit(SOCKET_EVENTS.NEW_PRODUCER, {
          producerId: res.producerId,
          userId: ctx.userId,
          kind: req.kind,
        });
      }
      return safeAck(ack, res);
    });

    socket.on(SOCKET_EVENTS.CONSUME, async (req, ack) => {
      const ctx = getPeerContext();
      if (!ctx) {
        return safeAck(ack, { error: 'unauthorized', message: 'Join a room first' });
      }
      const res = await sfu.consume(ctx, req);
      return safeAck(ack, res);
    });

    socket.on(SOCKET_EVENTS.RESUME, async (req, ack) => {
      const ctx = getPeerContext();
      if (!ctx) {
        return safeAck(ack, { error: 'unauthorized', message: 'Join a room first' });
      }
      const res = await sfu.resume(ctx, req);
      return safeAck(ack, res);
    });

    socket.on(SOCKET_EVENTS.SET_PREFERRED_LAYERS, async (req, ack) => {
      const ctx = getPeerContext();
      if (!ctx) {
        return safeAck(ack, { error: 'unauthorized', message: 'Join a room first' });
      }
      const res = await sfu.setPreferredLayers(ctx, req);
      return safeAck(ack, res);
    });

    socket.on(SOCKET_EVENTS.SET_AUTO_LAYERS, async (req, ack) => {
      const ctx = getPeerContext();
      if (!ctx) {
        return safeAck(ack, { error: 'unauthorized', message: 'Join a room first' });
      }
      const res = await sfu.setAutoLayers(ctx, req ?? {});
      return safeAck(ack, res);
    });

    socket.on('disconnect', () => {
      void leaveCurrentRoom().catch((err: unknown) => {
        log.error(
          { errName: err instanceof Error ? err.name : 'unknown' },
          'error cleaning up disconnected peer',
        );
      });
    });
  });

  return {
    io,
    rooms,
    broadcastProducerClosed(roomId, event) {
      io.to(roomId).emit(SOCKET_EVENTS.PRODUCER_CLOSED, event);
    },
    broadcastAdaptation(roomId, event) {
      io.to(roomId).emit(SOCKET_EVENTS.ADAPTATION, event);
    },
  };
}
