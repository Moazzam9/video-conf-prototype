import { io, type Socket } from 'socket.io-client';
import type { ClientToServerEvents, ServerToClientEvents } from '@video-conf/shared';

export type SignalingSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

export const API_URL = (import.meta.env.VITE_API_URL || 'http://localhost:3001').replace(/\/+$/, '');

export function createSignalingSocket(token: string, roomId: string): SignalingSocket {
  return io(API_URL, {
    autoConnect: false,
    auth: { token, roomId },
    reconnection: true,
    reconnectionAttempts: Infinity,
    transports: ['websocket', 'polling'],
  });
}

export function emitWithAck<TRes>(
  socket: SignalingSocket,
  event: keyof ClientToServerEvents,
  payload: unknown,
  timeoutMs = 8000,
): Promise<TRes> {
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => {
      reject(new Error(`Signaling timeout waiting for ${String(event)}`));
    }, timeoutMs);

    const emitter = socket as unknown as {
      emit: (ev: string, data: unknown, ack: (res: TRes) => void) => void;
    };

    emitter.emit(String(event), payload, (res: TRes) => {
      window.clearTimeout(timer);
      resolve(res);
    });
  });
}
