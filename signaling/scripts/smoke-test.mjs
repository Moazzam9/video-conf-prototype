/**
 * Standalone smoke test for @video-conf/signaling.
 * Verifies HTTP endpoints, JWT auth, Metered TURN REST proxy (+ failure path),
 * Socket.IO handshake rejection codes, room join/peer-joined, SFU stub relay,
 * room-full limit, and zero secret leaks in responses or server logs.
 *
 * Usage: npm run smoke -w @video-conf/signaling
 * (Requires `npm run build` first.)
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import jwt from 'jsonwebtoken';
import { io } from 'socket.io-client';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootEnv = path.resolve(__dirname, '../../.env');
if (fs.existsSync(rootEnv)) {
  dotenv.config({ path: rootEnv, override: false });
}

const JWT_SECRET = process.env.JWT_SECRET ?? '';
const TURN_API_KEY = process.env.TURN_API_KEY ?? '';
const TURN_REST_URL = process.env.TURN_REST_URL ?? '';
const DIST_ENTRY = path.resolve(__dirname, '../dist/index.js');

const PRIMARY_PORT = 3099;
const FAILURE_PORT = 3100;
const PRIMARY_URL = `http://127.0.0.1:${PRIMARY_PORT}`;
const FAILURE_URL = `http://127.0.0.1:${FAILURE_PORT}`;

const results = [];

function record(name, passed, detail = '') {
  results.push({ name, passed, detail });
  const tag = passed ? 'PASS' : 'FAIL';
  console.log(`[${tag}] ${name}${detail ? ` — ${detail}` : ''}`);
}

function assertNoSecrets(text, label) {
  const leaks = [];
  if (TURN_API_KEY && text.includes(TURN_API_KEY)) leaks.push('TURN_API_KEY');
  if (TURN_REST_URL && text.includes(TURN_REST_URL)) leaks.push('TURN_REST_URL');
  if (JWT_SECRET && text.includes(JWT_SECRET)) leaks.push('JWT_SECRET');
  record(
    `No secrets in ${label}`,
    leaks.length === 0,
    leaks.length === 0 ? 'clean' : `leaked: ${leaks.join(', ')}`,
  );
}

async function waitForHealth(baseUrl, timeoutMs = 8000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${baseUrl}/health`);
      if (res.ok) return true;
    } catch {
      // Retry until ready.
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  return false;
}

const FAKE_DTLS_PARAMETERS = {
  role: 'client',
  fingerprints: [
    {
      algorithm: 'sha-256',
      value:
        '00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF',
    },
  ],
};

function buildVp8SimulcastRtpParameters() {
  return {
    mid: '0',
    codecs: [
      {
        mimeType: 'video/VP8',
        payloadType: 96,
        clockRate: 90000,
        parameters: { 'x-google-start-bitrate': 1000 },
        rtcpFeedback: [
          { type: 'nack' },
          { type: 'nack', parameter: 'pli' },
          { type: 'ccm', parameter: 'fir' },
          { type: 'goog-remb' },
          { type: 'transport-cc' },
        ],
      },
    ],
    headerExtensions: [],
    encodings: [
      { rid: 'r0', ssrc: 111111, scaleResolutionDownBy: 4, maxBitrate: 150000 },
      { rid: 'r1', ssrc: 222222, scaleResolutionDownBy: 2, maxBitrate: 600000 },
      { rid: 'r2', ssrc: 333333, scaleResolutionDownBy: 1, maxBitrate: 2000000 },
    ],
    rtcp: { cname: 'smoke-video', reducedSize: true },
  };
}

function startServer(port, extraEnv = {}) {
  const logs = [];
  const child = spawn(process.execPath, [DIST_ENTRY], {
    env: {
      ...process.env,
      PORT: String(port),
      NODE_ENV: 'production',
      MEDIASOUP_MIN_PORT: String(port === PRIMARY_PORT ? 40200 : 40350),
      MEDIASOUP_MAX_PORT: String(port === PRIMARY_PORT ? 40300 : 40450),
      ...extraEnv,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  child.stdout.on('data', (chunk) => logs.push(chunk.toString('utf8')));
  child.stderr.on('data', (chunk) => logs.push(chunk.toString('utf8')));

  return {
    child,
    getLogs: () => logs.join(''),
    stop: () =>
      new Promise((resolve) => {
        if (child.exitCode !== null) return resolve();
        child.once('exit', () => resolve());
        child.kill('SIGTERM');
        setTimeout(() => {
          if (child.exitCode === null) child.kill('SIGKILL');
          resolve();
        }, 2000);
      }),
  };
}

function connectSocket(baseUrl, auth) {
  return new Promise((resolve) => {
    const socket = io(baseUrl, {
      transports: ['websocket'],
      autoConnect: true,
      reconnection: false,
      timeout: 4000,
      auth,
    });

    const timer = setTimeout(() => {
      socket.disconnect();
      resolve({ connected: false, error: 'timeout', socket: null });
    }, 5000);

    socket.once('connect', () => {
      clearTimeout(timer);
      resolve({ connected: true, error: null, socket });
    });

    socket.once('connect_error', (err) => {
      clearTimeout(timer);
      socket.disconnect();
      resolve({ connected: false, error: err.message, socket: null });
    });
  });
}

function emitWithAck(socket, event, payload) {
  return new Promise((resolve) => {
    socket.timeout(4000).emit(event, payload, (err, res) => {
      if (err) return resolve({ error: 'ack-timeout' });
      resolve(res);
    });
  });
}

async function issueToken(baseUrl, body) {
  const res = await fetch(`${baseUrl}/auth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, text, json: JSON.parse(text), headers: res.headers };
}

async function run() {
  if (!JWT_SECRET) {
    console.error('Missing JWT_SECRET in .env; cannot run smoke test.');
    process.exit(1);
  }
  if (!fs.existsSync(DIST_ENTRY)) {
    console.error('Missing signaling/dist/index.js; run `npm run build` first.');
    process.exit(1);
  }

  const primary = startServer(PRIMARY_PORT);
  const failure = startServer(FAILURE_PORT, {
    TURN_REST_URL: 'http://127.0.0.1:1/unreachable-turn-endpoint',
  });
  const openSockets = [];

  try {
    const primaryUp = await waitForHealth(PRIMARY_URL);
    const failureUp = await waitForHealth(FAILURE_URL);
    record('Primary server /health ready', primaryUp);
    record('Failure-mode server /health ready', failureUp);
    if (!primaryUp || !failureUp) return;

    // 1. /health and /ready + correlation ID header
    const healthRes = await fetch(`${PRIMARY_URL}/health`, {
      headers: { 'x-correlation-id': 'smoke-cid-123' },
    });
    const healthJson = await healthRes.json();
    record(
      'GET /health returns { status: ok } and echoes correlation ID',
      healthRes.status === 200 &&
        healthJson.status === 'ok' &&
        healthRes.headers.get('x-correlation-id') === 'smoke-cid-123',
      `status=${healthRes.status}`,
    );

    const readyRes = await fetch(`${PRIMARY_URL}/ready`);
    const readyJson = await readyRes.json();
    record(
      'GET /ready returns { status: ok }',
      readyRes.status === 200 && readyJson.status === 'ok',
      `status=${readyRes.status}`,
    );

    // 2. POST /auth/token valid body
    const validAuth = await issueToken(PRIMARY_URL, {
      displayName: 'Alice',
      roomId: 'room-smoke',
      role: 'host',
    });
    const decoded = jwt.decode(validAuth.json.token);
    const payloadShapeOk =
      decoded &&
      typeof decoded === 'object' &&
      typeof decoded.userId === 'string' &&
      decoded.displayName === 'Alice' &&
      decoded.roomId === 'room-smoke' &&
      decoded.role === 'host' &&
      typeof decoded.exp === 'number';
    record(
      'POST /auth/token valid body returns 200 + valid JWT payload',
      validAuth.status === 200 && Boolean(payloadShapeOk),
      `status=${validAuth.status} payloadOk=${Boolean(payloadShapeOk)}`,
    );

    // 3. POST /auth/token invalid body
    const invalidAuth = await issueToken(PRIMARY_URL, {
      displayName: '',
      roomId: 'bad room!',
    });
    record(
      'POST /auth/token invalid body returns 400',
      invalidAuth.status === 400 && invalidAuth.json.code === 'invalid-request',
      `status=${invalidAuth.status} code=${invalidAuth.json.code}`,
    );

    // 4. GET /turn-credentials without JWT -> 401
    const turnNoAuth = await fetch(`${PRIMARY_URL}/turn-credentials`);
    const turnNoAuthJson = await turnNoAuth.json();
    record(
      'GET /turn-credentials without JWT returns 401',
      turnNoAuth.status === 401 && turnNoAuthJson.code === 'unauthorized',
      `status=${turnNoAuth.status} code=${turnNoAuthJson.code}`,
    );

    // 5. GET /turn-credentials with valid JWT -> 200 normalized shape (no secret printing!)
    const turnOkRes = await fetch(`${PRIMARY_URL}/turn-credentials`, {
      headers: { Authorization: `Bearer ${validAuth.json.token}` },
    });
    const turnOkText = await turnOkRes.text();
    let turnOkJson = {};
    try {
      turnOkJson = JSON.parse(turnOkText);
    } catch {
      turnOkJson = {};
    }
    const urlsOk =
      Array.isArray(turnOkJson.urls) &&
      turnOkJson.urls.length > 0 &&
      turnOkJson.urls.every((u) => typeof u === 'string' && u.length > 0);
    const usernameOk = typeof turnOkJson.username === 'string' && turnOkJson.username.length > 0;
    const credentialOk =
      typeof turnOkJson.credential === 'string' && turnOkJson.credential.length > 0;
    const ttlOk = typeof turnOkJson.ttl === 'number' && turnOkJson.ttl > 0;
    const shapeOk = urlsOk && usernameOk && credentialOk && ttlOk;
    record(
      'GET /turn-credentials with valid JWT returns 200 + normalized shape',
      turnOkRes.status === 200 && shapeOk,
      `status=${turnOkRes.status} ${shapeOk ? 'shape ok' : 'shape invalid'} urlsOk=${urlsOk} usernamePresent=${usernameOk} credentialPresent=${credentialOk} ttlOk=${ttlOk}`,
    );
    assertNoSecrets(turnOkText, 'GET /turn-credentials (200) response');

    // 6. GET /turn-credentials simulated Metered failure -> 503 turn-unavailable
    const turnFailRes = await fetch(`${FAILURE_URL}/turn-credentials`, {
      headers: { Authorization: `Bearer ${validAuth.json.token}` },
    });
    const turnFailText = await turnFailRes.text();
    const turnFailJson = JSON.parse(turnFailText);
    record(
      'GET /turn-credentials Metered failure returns 503 turn-unavailable',
      turnFailRes.status === 503 && turnFailJson.code === 'turn-unavailable',
      `status=${turnFailRes.status} code=${turnFailJson.code}`,
    );
    assertNoSecrets(turnFailText, 'GET /turn-credentials (503) response');

    // 7. Socket handshake rejection cases
    const missingTok = await connectSocket(PRIMARY_URL, {});
    record(
      'Socket rejects missing token (unauthorized)',
      !missingTok.connected && missingTok.error === 'unauthorized',
      `error=${missingTok.error}`,
    );

    const invalidTok = await connectSocket(PRIMARY_URL, { token: 'not-a-valid-jwt' });
    record(
      'Socket rejects invalid token (invalid-token)',
      !invalidTok.connected && invalidTok.error === 'invalid-token',
      `error=${invalidTok.error}`,
    );

    const badSigToken = jwt.sign(
      {
        userId: 'bad-sig-user',
        displayName: 'BadSig',
        roomId: 'room-smoke',
        role: 'participant',
        exp: Math.floor(Date.now() / 1000) + 60,
      },
      'wrong-secret-key-for-smoke-test-only',
      { algorithm: 'HS256' },
    );
    const badSigTok = await connectSocket(PRIMARY_URL, { token: badSigToken });
    record(
      'Socket rejects bad-signature token (invalid-token)',
      !badSigTok.connected && badSigTok.error === 'invalid-token',
      `error=${badSigTok.error}`,
    );

    const expiredToken = jwt.sign(
      {
        userId: 'expired-user',
        displayName: 'Expired',
        roomId: 'room-smoke',
        role: 'participant',
        exp: Math.floor(Date.now() / 1000) - 60,
      },
      JWT_SECRET,
      { algorithm: 'HS256' },
    );
    const expiredTok = await connectSocket(PRIMARY_URL, { token: expiredToken });
    record(
      'Socket rejects expired token (token-expired)',
      !expiredTok.connected && expiredTok.error === 'token-expired',
      `error=${expiredTok.error}`,
    );

    const wrongRoomAuth = await issueToken(PRIMARY_URL, {
      displayName: 'WrongRoom',
      roomId: 'room-other',
    });
    const wrongRoomTok = await connectSocket(PRIMARY_URL, {
      token: wrongRoomAuth.json.token,
      roomId: 'room-smoke',
    });
    record(
      'Socket rejects wrong-room token on handshake (wrong-room)',
      !wrongRoomTok.connected && wrongRoomTok.error === 'wrong-room',
      `error=${wrongRoomTok.error}`,
    );

    // 8. Two clients join same room -> first receives peer-joined
    const peer1Auth = await issueToken(PRIMARY_URL, { displayName: 'Peer1', roomId: 'room-smoke' });
    const peer2Auth = await issueToken(PRIMARY_URL, { displayName: 'Peer2', roomId: 'room-smoke' });
    const c1 = await connectSocket(PRIMARY_URL, { token: peer1Auth.json.token });
    const c2 = await connectSocket(PRIMARY_URL, { token: peer2Auth.json.token });
    if (c1.socket) openSockets.push(c1.socket);
    if (c2.socket) openSockets.push(c2.socket);

    const peerJoinedPromise = new Promise((resolve) => {
      const t = setTimeout(() => resolve(null), 3000);
      c1.socket.once('peer-joined', (evt) => {
        clearTimeout(t);
        resolve(evt);
      });
    });

    const join1 = await emitWithAck(c1.socket, 'join', { roomId: 'room-smoke' });
    const join2 = await emitWithAck(c2.socket, 'join', { roomId: 'room-smoke' });
    const peerJoined = await peerJoinedPromise;

    record(
      'Two clients join same room; first receives peer-joined',
      join1.ok === true &&
        join2.ok === true &&
        peerJoined?.user?.userId === peer2Auth.json.user.userId,
      `join1=${Boolean(join1.ok)} join2=${Boolean(join2.ok)} peerJoinedReceived=${Boolean(peerJoined)}`,
    );

    // Also verify wrong-room rejected on join event itself
    const wrongRoomJoinClient = await connectSocket(PRIMARY_URL, {
      token: wrongRoomAuth.json.token,
    });
    if (wrongRoomJoinClient.socket) openSockets.push(wrongRoomJoinClient.socket);
    const wrongJoinAck = await emitWithAck(wrongRoomJoinClient.socket, 'join', {
      roomId: 'room-smoke',
    });
    record(
      'Join event with wrong-room token returns wrong-room',
      wrongJoinAck.error === 'wrong-room',
      `error=${wrongJoinAck.error}`,
    );

    // 9. Real mediasoup SFU signaling round-trip
    const sendTransportRes = await emitWithAck(c1.socket, 'transport-create', { direction: 'send' });
    const sendTransport = sendTransportRes.transport;
    record(
      'transport-create (send) returns real WebRtcTransport params',
      sendTransportRes.ok === true &&
        Boolean(
          sendTransport?.id &&
            sendTransport?.iceParameters &&
            Array.isArray(sendTransport?.iceCandidates) &&
            sendTransport?.iceCandidates.length > 0 &&
            sendTransport?.dtlsParameters,
        ),
      `id=${sendTransport?.id ?? 'none'} candidates=${sendTransport?.iceCandidates?.length ?? 0}`,
    );

    const connectSendRes = await emitWithAck(c1.socket, 'connect-transport', {
      transportId: sendTransport.id,
      dtlsParameters: FAKE_DTLS_PARAMETERS,
    });
    record(
      'connect-transport (send) returns ok',
      connectSendRes.ok === true,
      `ok=${Boolean(connectSendRes.ok)}`,
    );

    const newProducerPromise = new Promise((resolve) => {
      const t = setTimeout(() => resolve(null), 3000);
      c2.socket.once('new-producer', (evt) => {
        clearTimeout(t);
        resolve(evt);
      });
    });

    const produceRes = await emitWithAck(c1.socket, 'produce', {
      transportId: sendTransport.id,
      kind: 'video',
      rtpParameters: buildVp8SimulcastRtpParameters(),
    });
    const newProducerEvt = await newProducerPromise;
    record(
      'produce creates video producer and broadcasts new-producer to peer 2',
      produceRes.ok === true &&
        typeof produceRes.producerId === 'string' &&
        newProducerEvt?.producerId === produceRes.producerId &&
        newProducerEvt?.userId === peer1Auth.json.user.userId,
      `producerId=${produceRes.producerId ?? 'none'} broadcastReceived=${Boolean(newProducerEvt)}`,
    );

    const recvTransportRes = await emitWithAck(c2.socket, 'transport-create', { direction: 'recv' });
    const recvTransport = recvTransportRes.transport;
    const connectRecvRes = await emitWithAck(c2.socket, 'connect-transport', {
      transportId: recvTransport.id,
      dtlsParameters: FAKE_DTLS_PARAMETERS,
    });
    const consumeRes = await emitWithAck(c2.socket, 'consume', {
      transportId: recvTransport.id,
      producerId: produceRes.producerId,
      rtpCapabilities: join2.rtpCapabilities,
    });
    const consumerId = consumeRes.consumer?.consumerId;
    const resumeRes = await emitWithAck(c2.socket, 'resume', { consumerId });
    const layerRes = await emitWithAck(c2.socket, 'set-preferred-layers', {
      consumerId,
      spatialLayer: 0,
    });
    record(
      'Peer 2 consume, resume, and set-preferred-layers succeed',
      recvTransportRes.ok === true &&
        connectRecvRes.ok === true &&
        consumeRes.ok === true &&
        Boolean(consumerId) &&
        resumeRes.ok === true &&
        layerRes.ok === true,
      `consumerId=${consumerId ?? 'none'} resume=${Boolean(resumeRes.ok)} layers=${Boolean(layerRes.ok)}`,
    );

    // 10. 11th join to full room -> room-full
    for (let i = 3; i <= 10; i++) {
      const auth = await issueToken(PRIMARY_URL, {
        displayName: `Peer${i}`,
        roomId: 'room-smoke',
      });
      const conn = await connectSocket(PRIMARY_URL, { token: auth.json.token });
      if (!conn.connected) {
        record(`Filler peer ${i} connected`, false, conn.error);
        return;
      }
      openSockets.push(conn.socket);
      const res = await emitWithAck(conn.socket, 'join', { roomId: 'room-smoke' });
      if (!res.ok) {
        record(`Filler peer ${i} joined`, false, res.error);
        return;
      }
    }

    const peer11Auth = await issueToken(PRIMARY_URL, {
      displayName: 'Peer11',
      roomId: 'room-smoke',
    });
    const c11 = await connectSocket(PRIMARY_URL, { token: peer11Auth.json.token });
    if (c11.socket) openSockets.push(c11.socket);
    const join11 = await emitWithAck(c11.socket, 'join', { roomId: 'room-smoke' });
    record(
      '11th join to full room returns room-full',
      join11.error === 'room-full',
      `error=${join11.error}`,
    );

    // 11. Peer-left and producer-closed on disconnect
    const peerLeftPromise = new Promise((resolve) => {
      const t = setTimeout(() => resolve(null), 3000);
      c2.socket.once('peer-left', (evt) => {
        clearTimeout(t);
        resolve(evt);
      });
    });
    const producerClosedPromise = new Promise((resolve) => {
      const t = setTimeout(() => resolve(null), 3000);
      c2.socket.once('producer-closed', (evt) => {
        clearTimeout(t);
        resolve(evt);
      });
    });
    c1.socket.disconnect();
    const [peerLeft, producerClosed] = await Promise.all([peerLeftPromise, producerClosedPromise]);
    record(
      'Peer 1 disconnect emits peer-left and producer-closed to remaining peers',
      peerLeft?.userId === peer1Auth.json.user.userId &&
        producerClosed?.producerId === produceRes.producerId,
      `peerLeft=${Boolean(peerLeft)} producerClosed=${Boolean(producerClosed)}`,
    );

    // Confirm signaling logs include mediasoup worker pid on startup
    const primaryLogsNow = primary.getLogs();
    record(
      'Signaling process logs mediasoup worker pid on startup',
      /"workerPid":\d+/.test(primaryLogsNow),
      'workerPid present=' + /"workerPid":\d+/.test(primaryLogsNow),
    );

    // Allow final logs to flush.
    await new Promise((r) => setTimeout(r, 200));

    // 12. Ensure server logs leaked zero secrets.
    assertNoSecrets(primary.getLogs(), 'primary server logs');
    assertNoSecrets(failure.getLogs(), 'failure-mode server logs');
  } finally {
    for (const sock of openSockets) {
      try {
        sock.disconnect();
      } catch {
        // Ignore cleanup errors.
      }
    }
    await primary.stop();
    await failure.stop();
  }

  const failed = results.filter((r) => !r.passed);
  console.log(`\nSmoke test summary: ${results.length - failed.length}/${results.length} passed.`);
  if (failed.length > 0) {
    process.exit(1);
  }
}

run().catch((err) => {
  console.error(`Smoke test error: ${err instanceof Error ? err.name : 'unknown'}`);
  process.exit(1);
});
