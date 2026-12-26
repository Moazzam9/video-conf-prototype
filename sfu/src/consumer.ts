import type { types } from 'mediasoup';
import type { SfuLogger } from './worker.js';

export interface CreatedConsumerParams {
  id: string;
  producerId: string;
  kind: types.MediaKind;
  rtpParameters: Record<string, unknown>;
  producerPaused: boolean;
}

export async function consume(
  router: types.Router,
  transport: types.WebRtcTransport,
  producerId: string,
  rtpCapabilities: types.RtpCapabilities,
  logger?: SfuLogger,
): Promise<{ consumer: types.Consumer; params: CreatedConsumerParams }> {
  if (!router.canConsume({ producerId, rtpCapabilities })) {
    throw new Error('cannot-consume');
  }

  const consumer = await transport.consume({
    producerId,
    rtpCapabilities,
    paused: true,
  });

  logger?.info(
    {
      consumerId: consumer.id,
      producerId: consumer.producerId,
      kind: consumer.kind,
      paused: consumer.paused,
      type: consumer.type,
    },
    'mediasoup consumer created',
  );

  return {
    consumer,
    params: {
      id: consumer.id,
      producerId: consumer.producerId,
      kind: consumer.kind,
      rtpParameters: consumer.rtpParameters as unknown as Record<string, unknown>,
      producerPaused: consumer.producerPaused,
    },
  };
}

export async function setPreferredLayers(
  consumer: types.Consumer,
  spatialLayer: number,
  temporalLayer?: number,
  logger?: SfuLogger,
): Promise<void> {
  await consumer.setPreferredLayers({
    spatialLayer,
    ...(temporalLayer !== undefined ? { temporalLayer } : {}),
  });
  logger?.info(
    { consumerId: consumer.id, spatialLayer, temporalLayer },
    'consumer preferred layers updated',
  );
}

export async function getConsumerStats(
  consumer: types.Consumer,
): Promise<types.ConsumerStat[]> {
  return consumer.getStats();
}
