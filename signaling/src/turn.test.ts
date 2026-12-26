import assert from 'node:assert/strict';
import type { SignalingConfig } from './env.js';
import { normalizeMeteredIceServers } from './turn.js';

const testConfig: SignalingConfig = {
  nodeEnv: 'test',
  port: 3001,
  host: '0.0.0.0',
  corsOrigin: 'http://localhost:5173',
  jwtSecret: 'unit-test-secret-key-minimum-32-chars!!',
  jwtTtlSeconds: 900,
  turnRestUrl: 'https://example.invalid/api/v1/turn/credentials',
  turnApiKey: 'dummy-api-key-never-real',
  turnTtlSeconds: 600,
};

// 1. Normalizes string + array urls, skips STUN-only entries, groups matching creds
const normalized = normalizeMeteredIceServers(
  [
    { urls: 'stun:stun.example.invalid:3478' },
    {
      urls: 'turn:turn.example.invalid:80',
      username: 'u1',
      credential: 'p1',
    },
    {
      urls: ['turns:turn.example.invalid:443', 'stun:ignored.example.invalid:3478'],
      username: 'u1',
      credential: 'p1',
    },
    {
      urls: 'turn:other.example.invalid:3478',
      username: 'u2',
      credential: 'p2',
    },
  ],
  testConfig,
);

assert.deepEqual(normalized, {
  urls: ['turn:turn.example.invalid:80', 'turns:turn.example.invalid:443'],
  username: 'u1',
  credential: 'p1',
  ttl: 600,
});

// 2. Rejects non-array / STUN-only / empty
assert.equal(normalizeMeteredIceServers({ not: 'an-array' }, testConfig), null);
assert.equal(
  normalizeMeteredIceServers([{ urls: 'stun:stun.example.invalid:3478', username: 'u', credential: 'p' }], testConfig),
  null,
);

// 3. Defense-in-depth: rejects if upstream response echoes TURN_API_KEY or TURN_REST_URL
assert.equal(
  normalizeMeteredIceServers(
    [
      {
        urls: 'turn:turn.example.invalid:80',
        username: testConfig.turnApiKey,
        credential: 'p1',
      },
    ],
    testConfig,
  ),
  null,
);

console.log('[PASS] normalizeMeteredIceServers unit tests (flatten, prefer turn/turns, invalid rejection, leak guard)');
