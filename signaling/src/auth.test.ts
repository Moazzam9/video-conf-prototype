import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import { signToken, verifyToken } from './auth.js';

const TEST_SECRET = 'unit-test-secret-key-minimum-32-chars!!';
const WRONG_SECRET = 'different-test-secret-key-32-chars-long!';

// 1. Valid token & matching room
const { token, user } = signToken({ displayName: 'Alice', roomId: 'room-a', role: 'host' }, TEST_SECRET, 60);
const valid = verifyToken(token, 'room-a', TEST_SECRET);
assert.equal(valid.ok, true);
if (valid.ok) {
  assert.equal(valid.payload.userId, user.userId);
  assert.equal(valid.payload.roomId, 'room-a');
  assert.equal(valid.payload.role, 'host');
}

// 2. Missing token -> unauthorized
const missing = verifyToken(undefined, 'room-a', TEST_SECRET);
assert.equal(missing.ok, false);
if (!missing.ok) assert.equal(missing.code, 'unauthorized');

const empty = verifyToken('   ', 'room-a', TEST_SECRET);
assert.equal(empty.ok, false);
if (!empty.ok) assert.equal(empty.code, 'unauthorized');

// 3. Invalid token (malformed + bad signature) -> invalid-token
const malformed = verifyToken('not-a-jwt', 'room-a', TEST_SECRET);
assert.equal(malformed.ok, false);
if (!malformed.ok) assert.equal(malformed.code, 'invalid-token');

const badSigToken = jwt.sign(
  {
    userId: 'user-1',
    displayName: 'Bob',
    roomId: 'room-a',
    role: 'participant',
    exp: Math.floor(Date.now() / 1000) + 60,
  },
  WRONG_SECRET,
  { algorithm: 'HS256' },
);
const badSig = verifyToken(badSigToken, 'room-a', TEST_SECRET);
assert.equal(badSig.ok, false);
if (!badSig.ok) assert.equal(badSig.code, 'invalid-token');

// 4. Expired token -> token-expired
const expiredToken = jwt.sign(
  {
    userId: 'user-2',
    displayName: 'Carol',
    roomId: 'room-a',
    role: 'participant',
    exp: Math.floor(Date.now() / 1000) - 30,
  },
  TEST_SECRET,
  { algorithm: 'HS256' },
);
const expired = verifyToken(expiredToken, 'room-a', TEST_SECRET);
assert.equal(expired.ok, false);
if (!expired.ok) assert.equal(expired.code, 'token-expired');

// 5. Wrong room -> wrong-room
const wrongRoom = verifyToken(token, 'room-b', TEST_SECRET);
assert.equal(wrongRoom.ok, false);
if (!wrongRoom.ok) assert.equal(wrongRoom.code, 'wrong-room');

console.log('[PASS] verifyToken unit tests (valid, unauthorized, malformed, bad-signature, token-expired, wrong-room)');
