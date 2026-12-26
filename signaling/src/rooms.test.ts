import assert from 'node:assert/strict';
import { ROOM_MAX_PARTICIPANTS, type User } from '@video-conf/shared';
import { RoomRegistry } from './rooms.js';

const registry = new RoomRegistry();

function makeUser(i: number, roomId = 'room-1'): User {
  return {
    userId: `user-${i}`,
    displayName: `User ${i}`,
    roomId,
    role: i === 1 ? 'host' : 'participant',
  };
}

// Fill room to capacity
for (let i = 1; i <= ROOM_MAX_PARTICIPANTS; i++) {
  const res = registry.joinRoom('room-1', `sock-${i}`, makeUser(i));
  assert.equal(res.ok, true);
  if (res.ok) {
    assert.equal(res.existingPeers.length, i - 1);
  }
}

assert.equal(registry.getRoomSize('room-1'), ROOM_MAX_PARTICIPANTS);

// Re-joining with an existing socketId is allowed (idempotent)
const rejoinExisting = registry.joinRoom('room-1', 'sock-1', makeUser(1));
assert.equal(rejoinExisting.ok, true);

// 11th distinct socket must be rejected with room-full
const overflow = registry.joinRoom('room-1', 'sock-11', makeUser(11));
assert.equal(overflow.ok, false);
if (!overflow.ok) {
  assert.equal(overflow.code, 'room-full');
}

// Separate room still admits participants independently
const otherRoom = registry.joinRoom('room-2', 'sock-12', makeUser(12, 'room-2'));
assert.equal(otherRoom.ok, true);

// Leave frees a slot
const removed = registry.leaveRoom('room-1', 'sock-10');
assert.equal(removed?.userId, 'user-10');
assert.equal(registry.getRoomSize('room-1'), ROOM_MAX_PARTICIPANTS - 1);

const replacement = registry.joinRoom('room-1', 'sock-11', makeUser(11));
assert.equal(replacement.ok, true);
assert.equal(registry.getRoomSize('room-1'), ROOM_MAX_PARTICIPANTS);

// Clearing all peers removes room cleanly
for (let i = 1; i <= 9; i++) registry.leaveRoom('room-1', `sock-${i}`);
registry.leaveRoom('room-1', 'sock-11');
assert.equal(registry.getRoomSize('room-1'), 0);

console.log('[PASS] RoomRegistry unit tests (capacity=10, room-full, idempotent rejoin, leave/re-admit, cleanup)');
