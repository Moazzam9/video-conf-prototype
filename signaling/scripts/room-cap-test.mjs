/**
 * Option A room-cap verification script (T7 primary test).
 * Opens ROOM_MAX_PARTICIPANTS (10) concurrent non-media socket.io-client
 * connections with distinct userIds into the same room, confirms all 10
 * succeed, attempts an 11th connection and asserts rejection with 'room-full',
 * then closes all sockets cleanly with zero dangling handles.
 *
 * Optionally pass --keep-alive-ms=<ms> to keep the 10 idle sockets joined
 * while a separate multi-tab media call runs.
 *
 * Usage:
 *   npm run room-cap -w @video-conf/signaling
 *   node signaling/scripts/room-cap-test.mjs --url=http://127.0.0.1:3001 --room=room-cap-a
 */

import { io } from 'socket.io-client';

function readArg(name, fallback) {
  const prefix = `--${name}=`;
  const match = process.argv.find((arg) => arg.startsWith(prefix));
  return match ? match.slice(prefix.length) : fallback;
}

const API_URL = readArg('url', 'http://127.0.0.1:3001').replace(/\/+$/, '');
const ROOM_ID = readArg('room', 'room-cap-test');
const MAX_PARTICIPANTS = 10;
const KEEP_ALIVE_MS = Number.parseInt(readArg('keep-alive-ms', '0'), 10) || 0;

async function issueToken(displayName, roomId) {
  const res = await fetch(`${API_URL}/auth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ displayName, roomId }),
  });
  if (!res.ok) {
    throw new Error(`POST /auth/token failed with HTTP ${res.status}`);
  }
  return res.json();
}

function connectSocket(token, roomId) {
  return new Promise((resolve, reject) => {
    const socket = io(API_URL, {
      transports: ['websocket'],
      reconnection: false,
      timeout: 5000,
      auth: { token, roomId },
    });
    const timer = setTimeout(() => {
      socket.disconnect();
      reject(new Error('socket connect timeout'));
    }, 6000);
    socket.once('connect', () => {
      clearTimeout(timer);
      resolve(socket);
    });
    socket.once('connect_error', (err) => {
      clearTimeout(timer);
      socket.disconnect();
      reject(err);
    });
  });
}

function joinWithAck(socket, roomId) {
  return new Promise((resolve) => {
    socket.timeout(5000).emit('join', { roomId }, (err, res) => {
      if (err) resolve({ error: 'ack-timeout' });
      else resolve(res);
    });
  });
}

async function main() {
  const sockets = [];
  const userIds = new Set();

  try {
    for (let i = 1; i <= MAX_PARTICIPANTS; i++) {
      const auth = await issueToken(`CapUser-${i}`, ROOM_ID);
      if (userIds.has(auth.user.userId)) {
        throw new Error(`Duplicate userId detected: ${auth.user.userId}`);
      }
      userIds.add(auth.user.userId);

      const socket = await connectSocket(auth.token, ROOM_ID);
      sockets.push(socket);

      const joinAck = await joinWithAck(socket, ROOM_ID);
      if (!joinAck?.ok) {
        throw new Error(`Participant ${i} failed to join: ${JSON.stringify(joinAck)}`);
      }
      console.log(`[PASS] Socket ${i}/${MAX_PARTICIPANTS} joined ${ROOM_ID} (userId=${auth.user.userId}, peers=${joinAck.peers?.length ?? 0})`);
    }

    // Attempt 11th connection into the full room
    const auth11 = await issueToken('CapUser-11', ROOM_ID);
    const socket11 = await connectSocket(auth11.token, ROOM_ID);
    sockets.push(socket11);

    const join11 = await joinWithAck(socket11, ROOM_ID);
    if (join11?.error !== 'room-full') {
      throw new Error(`Expected 11th join to fail with 'room-full', got: ${JSON.stringify(join11)}`);
    }
    console.log(`[PASS] 11th socket rejected with error='${join11.error}'`);

    if (KEEP_ALIVE_MS > 0) {
      console.log(`READY_KEEP_ALIVE room=${ROOM_ID} count=${MAX_PARTICIPANTS} durationMs=${KEEP_ALIVE_MS}`);
      await new Promise((r) => setTimeout(r, KEEP_ALIVE_MS));
    }
  } finally {
    for (const sock of sockets) {
      try {
        sock.disconnect();
      } catch {
        // Ignore cleanup errors.
      }
    }
  }

  console.log(`\nRoom-cap test PASSED: ${MAX_PARTICIPANTS} admitted, 11th rejected with 'room-full', all sockets closed.`);
}

main().catch((err) => {
  console.error(`Room-cap test FAILED: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
