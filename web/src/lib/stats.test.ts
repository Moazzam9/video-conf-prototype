import assert from 'node:assert/strict';
import { collectLatencyStats, parseLatencyStats } from './stats.js';

// 1. Complete synthetic getStats() array with inbound-rtp video + nominated candidate-pair
const fullReport = [
  {
    type: 'inbound-rtp',
    kind: 'audio',
    jitterBufferDelay: 10,
    jitterBufferEmittedCount: 100,
  },
  {
    type: 'inbound-rtp',
    kind: 'video',
    jitterBufferDelay: 4.5, // seconds
    jitterBufferEmittedCount: 100, // avg 45 ms per frame
    framesPerSecond: 30,
    framesDropped: 2,
  },
  {
    type: 'candidate-pair',
    nominated: false,
    currentRoundTripTime: 0.9,
    availableIncomingBitrate: 100_000,
  },
  {
    type: 'candidate-pair',
    nominated: true,
    currentRoundTripTime: 0.024, // 24 ms
    availableIncomingBitrate: 1_500_000,
  },
];

const parsed = parseLatencyStats(fullReport);
assert.ok(parsed.jitterBufferDelayMs !== null);
assert.equal(Math.round(parsed.jitterBufferDelayMs * 100) / 100, 45);
assert.equal(parsed.rttMs, 24);
assert.equal(parsed.framesPerSecond, 30);
assert.equal(parsed.framesDropped, 2);
assert.equal(parsed.availableIncomingBitrate, 1_500_000);

// 2. Missing fields and zero jitterBufferEmittedCount safely return null (no throw, no NaN)
const sparseReport = [
  {
    type: 'inbound-rtp',
    kind: 'video',
    jitterBufferDelay: 1.2,
    jitterBufferEmittedCount: 0,
  },
  {
    type: 'candidate-pair',
    nominated: true,
  },
];

const sparseParsed = parseLatencyStats(sparseReport);
assert.deepEqual(sparseParsed, {
  jitterBufferDelayMs: null,
  rttMs: null,
  framesPerSecond: null,
  framesDropped: null,
  availableIncomingBitrate: null,
});

// 3. Null / empty / throwing sources never throw
assert.deepEqual(parseLatencyStats(null), {
  jitterBufferDelayMs: null,
  rttMs: null,
  framesPerSecond: null,
  framesDropped: null,
  availableIncomingBitrate: null,
});

const collectedFallback = await collectLatencyStats(
  {
    async getStats() {
      return [
        {
          type: 'inbound-rtp',
          kind: 'video',
          jitterBufferDelay: 0.6,
          jitterBufferEmittedCount: 20, // 30 ms
          framesPerSecond: 24,
          framesDropped: 0,
        },
      ];
    },
  },
  {
    async getStats() {
      return [
        {
          type: 'candidate-pair',
          nominated: true,
          currentRoundTripTime: 0.012, // 12 ms
          availableIncomingBitrate: 2_200_000,
        },
      ];
    },
  },
);
assert.equal(collectedFallback.jitterBufferDelayMs, 30);
assert.equal(collectedFallback.rttMs, 12);
assert.equal(collectedFallback.framesPerSecond, 24);
assert.equal(collectedFallback.framesDropped, 0);
assert.equal(collectedFallback.availableIncomingBitrate, 2_200_000);

const collectedFromThrowing = await collectLatencyStats({
  async getStats() {
    throw new Error('transient closed state');
  },
});
assert.deepEqual(collectedFromThrowing, {
  jitterBufferDelayMs: null,
  rttMs: null,
  framesPerSecond: null,
  framesDropped: null,
  availableIncomingBitrate: null,
});

console.log('[PASS] stats parser unit tests (full report, sparse/zero-divisor, fallback, throwing source)');
