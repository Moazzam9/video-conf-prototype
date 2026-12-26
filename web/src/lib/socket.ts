import { io, type Socket } from 'socket.io-client';
import type { ClientToServerEvents, ServerToClientEvents } from '@video-conf/shared';

export type SignalingSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

const rawApiUrl = import.meta.env.VITE_API_URL;
export const API_URL = (
  rawApiUrl !== undefined
    ? rawApiUrl.trim()
    : import.meta.env.DEV
      ? 'http://localhost:3001'
      : ''
).replace(/\/+$/, '');

export function createSignalingSocket(token: string, roomId: string): SignalingSocket {
  const options = {
    autoConnect: false,
    auth: { token, roomId },
    reconnection: true,
    reconnectionAttempts: Infinity,
    transports: ['websocket', 'polling'] as string[],
  };
  // When API_URL is empty (same-origin production build), let Socket.IO connect to window.location.origin.
  return API_URL ? io(API_URL, options) : io(options);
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
