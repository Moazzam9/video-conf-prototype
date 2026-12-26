import { Device, types as mediasoupTypes } from 'mediasoup-client';
import type {
  ConnectTransportResponse,
  ConsumeResponse,
  ProduceResponse,
  ResumeResponse,
  SetAutoLayersResponse,
  SetPreferredLayersResponse,
  TransportCreateResponse,
} from '@video-conf/shared';
import { emitWithAck, type SignalingSocket } from './socket';

export const SIMULCAST_ENCODINGS: mediasoupTypes.RtpEncodingParameters[] = [
  { scaleResolutionDownBy: 4, maxBitrate: 150_000 }, // 180p @ 0.15 Mbps
  { scaleResolutionDownBy: 2, maxBitrate: 600_000 }, // 360p @ 0.6 Mbps
  { scaleResolutionDownBy: 1, maxBitrate: 2_000_000 }, // 720p @ 2.0 Mbps
];

export const VIDEO_CODEC_OPTIONS: mediasoupTypes.ProducerCodecOptions = {
  videoGoogleStartBitrate: 1000,
};

export async function createDevice(
  routerRtpCapabilities: Record<string, unknown>,
): Promise<Device> {
  const device = new Device();
  await device.load({
    routerRtpCapabilities: routerRtpCapabilities as unknown as mediasoupTypes.RtpCapabilities,
  });
  return device;
}

export interface IceConfig {
  iceServers?: RTCIceServer[];
  iceTransportPolicy?: RTCIceTransportPolicy;
}

export async function createSendTransport(
  device: Device,
  socket: SignalingSocket,
  iceConfig: IceConfig = {},
): Promise<mediasoupTypes.Transport> {
  const res = await emitWithAck<TransportCreateResponse>(socket, 'transport-create', {
    direction: 'send',
  });
  if ('error' in res) {
    throw new Error(res.message || res.error);
  }

  const transport = device.createSendTransport({
    id: res.transport.id,
    iceParameters: res.transport.iceParameters as unknown as mediasoupTypes.IceParameters,
    iceCandidates: res.transport.iceCandidates as unknown as mediasoupTypes.IceCandidate[],
    dtlsParameters: res.transport.dtlsParameters as unknown as mediasoupTypes.DtlsParameters,
    ...(iceConfig.iceServers ? { iceServers: iceConfig.iceServers } : {}),
    ...(iceConfig.iceTransportPolicy
      ? { iceTransportPolicy: iceConfig.iceTransportPolicy }
      : {}),
  });

  transport.on('connect', ({ dtlsParameters }, callback, errback) => {
    emitWithAck<ConnectTransportResponse>(socket, 'connect-transport', {
      transportId: transport.id,
      dtlsParameters: dtlsParameters as unknown as Record<string, unknown>,
    })
      .then((ack) => {
        if ('error' in ack) {
          errback(new Error(ack.message || ack.error));
        } else {
          callback();
        }
      })
      .catch((err: unknown) => {
        errback(err instanceof Error ? err : new Error('connect-transport failed'));
      });
  });

  transport.on('produce', ({ kind, rtpParameters, appData }, callback, errback) => {
    emitWithAck<ProduceResponse>(socket, 'produce', {
      transportId: transport.id,
      kind,
      rtpParameters: rtpParameters as unknown as Record<string, unknown>,
      appData: appData as Record<string, unknown> | undefined,
    })
      .then((ack) => {
        if ('error' in ack) {
          errback(new Error(ack.message || ack.error));
        } else {
          callback({ id: ack.producerId });
        }
      })
      .catch((err: unknown) => {
        errback(err instanceof Error ? err : new Error('produce failed'));
      });
  });

  return transport;
}

export async function createRecvTransport(
  device: Device,
  socket: SignalingSocket,
  iceConfig: IceConfig = {},
): Promise<mediasoupTypes.Transport> {
  const res = await emitWithAck<TransportCreateResponse>(socket, 'transport-create', {
    direction: 'recv',
  });
  if ('error' in res) {
    throw new Error(res.message || res.error);
  }

  const transport = device.createRecvTransport({
    id: res.transport.id,
    iceParameters: res.transport.iceParameters as unknown as mediasoupTypes.IceParameters,
    iceCandidates: res.transport.iceCandidates as unknown as mediasoupTypes.IceCandidate[],
    dtlsParameters: res.transport.dtlsParameters as unknown as mediasoupTypes.DtlsParameters,
    ...(iceConfig.iceServers ? { iceServers: iceConfig.iceServers } : {}),
    ...(iceConfig.iceTransportPolicy
      ? { iceTransportPolicy: iceConfig.iceTransportPolicy }
      : {}),
  });

  transport.on('connect', ({ dtlsParameters }, callback, errback) => {
    emitWithAck<ConnectTransportResponse>(socket, 'connect-transport', {
      transportId: transport.id,
      dtlsParameters: dtlsParameters as unknown as Record<string, unknown>,
    })
      .then((ack) => {
        if ('error' in ack) {
          errback(new Error(ack.message || ack.error));
        } else {
          callback();
        }
      })
      .catch((err: unknown) => {
        errback(err instanceof Error ? err : new Error('connect-transport failed'));
      });
  });

  return transport;
}

export async function produceTrack(
  sendTransport: mediasoupTypes.Transport,
  track: MediaStreamTrack,
): Promise<mediasoupTypes.Producer> {
  if (track.kind === 'video') {
    return sendTransport.produce({
      track,
      encodings: SIMULCAST_ENCODINGS,
      codecOptions: VIDEO_CODEC_OPTIONS,
    });
  }

  return sendTransport.produce({
    track,
  });
}

export async function consumeProducer(
  device: Device,
  recvTransport: mediasoupTypes.Transport,
  socket: SignalingSocket,
  producerId: string,
): Promise<mediasoupTypes.Consumer> {
  const res = await emitWithAck<ConsumeResponse>(socket, 'consume', {
    transportId: recvTransport.id,
    producerId,
    rtpCapabilities: device.rtpCapabilities as unknown as Record<string, unknown>,
  });
  if ('error' in res) {
    throw new Error(res.message || res.error);
  }

  const consumer = await recvTransport.consume({
    id: res.consumer.consumerId,
    producerId: res.consumer.producerId,
    kind: res.consumer.kind,
    rtpParameters: res.consumer.rtpParameters as unknown as mediasoupTypes.RtpParameters,
  });

  const resumeAck = await emitWithAck<ResumeResponse>(socket, 'resume', {
    consumerId: consumer.id,
  });
  if ('error' in resumeAck) {
    consumer.close();
    throw new Error(resumeAck.message || resumeAck.error);
  }

  return consumer;
}

export async function setConsumerPreferredLayers(
  socket: SignalingSocket,
  consumerId: string,
  spatialLayer: number,
  temporalLayer?: number,
): Promise<void> {
  const ack = await emitWithAck<SetPreferredLayersResponse>(socket, 'set-preferred-layers', {
    consumerId,
    spatialLayer,
    ...(temporalLayer !== undefined ? { temporalLayer } : {}),
  });
  if ('error' in ack) {
    throw new Error(ack.message || ack.error);
  }
}

export async function setAutoLayersMode(
  socket: SignalingSocket,
  consumerId?: string,
): Promise<void> {
  const ack = await emitWithAck<SetAutoLayersResponse>(socket, 'set-auto-layers', {
    ...(consumerId ? { consumerId } : {}),
  });
  if ('error' in ack) {
    throw new Error(ack.message || ack.error);
  }
}
