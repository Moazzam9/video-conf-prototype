import type { types } from 'mediasoup';
import type { TransportDirection } from '@video-conf/shared';
import type { MediasoupConfig } from './config.js';
import type { SfuLogger } from './worker.js';

export interface CreatedTransportParams {
  id: string;
  iceParameters: Record<string, unknown>;
  iceCandidates: Record<string, unknown>[];
  dtlsParameters: Record<string, unknown>;
}

export async function createWebRtcTransport(
  router: types.Router,
  options: { direction: TransportDirection },
  config: MediasoupConfig,
  logger?: SfuLogger,
): Promise<{ transport: types.WebRtcTransport; params: CreatedTransportParams }> {
  const portRange: types.TransportPortRange = {
    min: config.minPort,
    max: config.maxPort,
  };

  const listenInfos: types.TransportListenInfo[] = [];

  if (config.enableUdp) {
    listenInfos.push({
      protocol: 'udp',
      ip: config.listenIp,
      announcedAddress: config.announcedIp,
      portRange,
    });
  }

  listenInfos.push({
    protocol: 'tcp',
    ip: config.listenIp,
    announcedAddress: config.announcedIp,
    portRange,
  });

  const transport = await router.createWebRtcTransport({
    listenInfos,
    enableUdp: config.enableUdp,
    enableTcp: true,
    preferUdp: config.enableUdp,
    appData: { direction: options.direction },
  });

  transport.on('dtlsstatechange', (dtlsState) => {
    logger?.info(
      { transportId: transport.id, direction: options.direction, dtlsState },
      'transport dtls state changed',
    );
    if (dtlsState === 'closed' && !transport.closed) {
      transport.close();
    }
  });

  logger?.info(
    {
      transportId: transport.id,
      direction: options.direction,
      enableUdp: config.enableUdp,
      enableTcp: true,
      candidateCount: transport.iceCandidates.length,
      protocols: transport.iceCandidates.map((c) => c.protocol),
    },
    'mediasoup WebRtcTransport created',
  );

  return {
    transport,
    params: {
      id: transport.id,
      iceParameters: transport.iceParameters as unknown as Record<string, unknown>,
      iceCandidates: transport.iceCandidates as unknown as Record<string, unknown>[],
      dtlsParameters: transport.dtlsParameters as unknown as Record<string, unknown>,
    },
  };
}

export async function connectTransport(
  transport: types.WebRtcTransport,
  dtlsParameters: types.DtlsParameters,
  logger?: SfuLogger,
): Promise<void> {
  await transport.connect({ dtlsParameters });
  logger?.info({ transportId: transport.id }, 'mediasoup WebRtcTransport connected');
}
