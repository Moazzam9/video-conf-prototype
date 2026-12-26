/**
 * Standalone server-level SFU smoke test (no browser required).
 * Starts a real mediasoup worker, creates a router, verifies VP8 and opus,
 * creates WebRtcTransports, tests connect, simulcast video produce (3 encodings),
 * consume, resume, setPreferredLayers, getStats, and verifies room cleanup
 * while the worker stays alive for the next room.
 *
 * Usage: npm run smoke -w @video-conf/sfu
 * (Requires `npm run build` first.)
 */

import {
  SIMULCAST_ENCODINGS,
  SfuRoomStore,
  closeWorker,
  connectTransport,
  consume,
  createWebRtcTransport,
  getConsumerStats,
  getWorker,
  initWorker,
  loadMediasoupConfig,
  produce,
  setPreferredLayers,
} from '../dist/index.js';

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
      { rid: 'r0', ssrc: 111111, scaleResolutionDownBy: 4, maxBitrate: 150_000 },
      { rid: 'r1', ssrc: 222222, scaleResolutionDownBy: 2, maxBitrate: 600_000 },
      { rid: 'r2', ssrc: 333333, scaleResolutionDownBy: 1, maxBitrate: 2_000_000 },
    ],
    rtcp: { cname: 'smoke-video', reducedSize: true },
  };
}

let failures = 0;
function check(name, ok, detail = '') {
  if (!ok) failures++;
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${name}${detail ? ` — ${detail}` : ''}`);
}

async function run() {
  const config = loadMediasoupConfig({ minPort: 40000, maxPort: 40100, logLevel: 'warn' });
  const store = new SfuRoomStore();

  try {
    // 1. Start worker and verify pid
    const worker = await initWorker(config);
    const workerPid = worker.pid;
    check('Worker starts cleanly with valid pid', typeof workerPid === 'number' && workerPid > 0, `pid=${workerPid}`);

    // 2. Create router for test room and verify VP8 + opus
    const { room, peer: peer1 } = await store.addPeer('room-sfu-smoke', 'sock-1', 'sock-1', 'user-1');
    const codecs = (room.router.rtpCapabilities.codecs ?? []).map((c) => c.mimeType);
    const hasVp8 = codecs.includes('video/VP8');
    const hasOpus = codecs.includes('audio/opus');
    check(
      'Router created with VP8 and opus codecs',
      hasVp8 && hasOpus,
      `codecs=[${codecs.join(', ')}]`,
    );

    // 3. Create WebRtcTransport for peer 1
    const sendCreated = await createWebRtcTransport(room.router, { direction: 'send' }, config);
    peer1.transports.set(sendCreated.transport.id, sendCreated.transport);
    const tParams = sendCreated.params;
    check(
      'WebRtcTransport returns id, iceParameters, iceCandidates, dtlsParameters',
      Boolean(
        tParams.id &&
          tParams.iceParameters &&
          Array.isArray(tParams.iceCandidates) &&
          tParams.iceCandidates.length > 0 &&
          tParams.dtlsParameters,
      ),
      `id=${tParams.id} candidates=${tParams.iceCandidates.length}`,
    );

    // 4. Connect transport
    await connectTransport(sendCreated.transport, FAKE_DTLS_PARAMETERS);
    check('connectTransport completes DTLS parameter setup', true);

    // 5. Produce video with 3 simulcast encodings
    const { producer } = await produce(
      sendCreated.transport,
      'video',
      buildVp8SimulcastRtpParameters(),
    );
    peer1.producers.set(producer.id, producer);
    const encodings = producer.rtpParameters.encodings ?? [];
    const encodingsMatch =
      encodings.length === 3 &&
      encodings.every(
        (enc, idx) =>
          enc.scaleResolutionDownBy === SIMULCAST_ENCODINGS[idx].scaleResolutionDownBy &&
          enc.maxBitrate === SIMULCAST_ENCODINGS[idx].maxBitrate,
      );
    check(
      'Video producer has 3 simulcast encodings (4/2/1, 150k/600k/2000k)',
      producer.type === 'simulcast' && encodingsMatch,
      `producerId=${producer.id} type=${producer.type} encodings=${JSON.stringify(
        encodings.map((e) => ({
          rid: e.rid,
          scaleResolutionDownBy: e.scaleResolutionDownBy,
          maxBitrate: e.maxBitrate,
        })),
      )}`,
    );

    // 6. Second peer consumes, resumes, sets preferred layers, gets stats
    const { peer: peer2 } = await store.addPeer('room-sfu-smoke', 'sock-2', 'sock-2', 'user-2');
    const recvCreated = await createWebRtcTransport(room.router, { direction: 'recv' }, config);
    peer2.transports.set(recvCreated.transport.id, recvCreated.transport);
    await connectTransport(recvCreated.transport, FAKE_DTLS_PARAMETERS);

    const { consumer, params: cParams } = await consume(
      room.router,
      recvCreated.transport,
      producer.id,
      room.router.rtpCapabilities,
    );
    peer2.consumers.set(consumer.id, consumer);
    check(
      'Consumer created for second peer',
      Boolean(cParams.id && cParams.producerId === producer.id && cParams.kind === 'video' && cParams.rtpParameters),
      `consumerId=${cParams.id} type=${consumer.type} paused=${consumer.paused}`,
    );

    await consumer.resume();
    check('Consumer resumes without error', consumer.paused === false, `paused=${consumer.paused}`);

    await setPreferredLayers(consumer, 0);
    check('setPreferredLayers(0) succeeds', true);

    const stats = await getConsumerStats(consumer);
    check('getConsumerStats returns array', Array.isArray(stats), `entries=${stats.length}`);

    // 7. Cleanup verification: remove both peers -> router closed, worker stays alive
    const closedFromPeer1 = store.removePeer('room-sfu-smoke', 'sock-1');
    check(
      'Peer 1 cleanup closes producer',
      closedFromPeer1.includes(producer.id) && producer.closed && sendCreated.transport.closed,
      `closedProducers=[${closedFromPeer1.join(', ')}]`,
    );

    store.removePeer('room-sfu-smoke', 'sock-2');
    check(
      'After both peers disconnect, router and transports are closed',
      room.router.closed && recvCreated.transport.closed && consumer.closed && store.getActiveRoomCount() === 0,
      `routerClosed=${room.router.closed} activeRooms=${store.getActiveRoomCount()}`,
    );

    const sameWorker = getWorker();
    check(
      'Worker stays alive after room cleanup',
      !sameWorker.closed && sameWorker.pid === workerPid,
      `pid=${sameWorker.pid}`,
    );

    // Confirm a new room can be created on the surviving worker
    const { room: room2 } = await store.addPeer('room-sfu-smoke-2', 'sock-3', 'sock-3', 'user-3');
    check('New room router created on surviving worker', !room2.router.closed, `routerId=${room2.router.id}`);
    store.removePeer('room-sfu-smoke-2', 'sock-3');
  } finally {
    store.clearAll();
    await closeWorker();
  }

  console.log(`\nSFU smoke test finished with ${failures} failure(s).`);
  if (failures > 0) process.exit(1);
}

run().catch((err) => {
  console.error('SFU smoke test error:', err);
  process.exit(1);
});
