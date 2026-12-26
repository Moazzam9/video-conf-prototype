import type { types } from 'mediasoup';
import type {
  ConnectTransportRequest,
  ConnectTransportResponse,
  ConsumeRequest,
  ConsumeResponse,
  ProduceRequest,
  ProduceResponse,
  ResumeRequest,
  ResumeResponse,
  SetAutoLayersRequest,
  SetAutoLayersResponse,
  SetPreferredLayersRequest,
  SetPreferredLayersResponse,
  TransportCreateRequest,
  TransportCreateResponse,
} from '@video-conf/shared';
import {
  AdaptationController,
  UPGRADE_CONFIRM_TICKS,
  computeDesiredLayer,
  layerIndexToLabel,
  sampleConsumerBwe,
  type AdaptationCallbackEvent,
  type BweSample,
  type BweSource,
} from './adaptation.js';
import {
  MEDIA_CODECS,
  SIMULCAST_ENCODINGS,
  VIDEO_CODEC_OPTIONS,
  loadMediasoupConfig,
  type MediasoupConfig,
  type SimulcastEncoding,
} from './config.js';
import {
  consume,
  getConsumerStats,
  setPreferredLayers,
  type CreatedConsumerParams,
} from './consumer.js';
import { produce } from './producer.js';
import { SfuRoomStore, type ProducerSummary } from './room.js';
import {
  clearAllRouters,
  closeRouterForRoom,
  createRouterForRoom,
  getRouterForRoom,
  getRouterRtpCapabilities as getCachedRouterRtpCapabilities,
} from './router.js';
import {
  connectTransport,
  createWebRtcTransport,
  type CreatedTransportParams,
} from './transport.js';
import { closeWorker, getWorker, initWorker, type SfuLogger } from './worker.js';

export {
  MEDIA_CODECS,
  SIMULCAST_ENCODINGS,
  VIDEO_CODEC_OPTIONS,
  loadMediasoupConfig,
  initWorker,
  getWorker,
  closeWorker,
  createRouterForRoom,
  getRouterForRoom,
  closeRouterForRoom,
  createWebRtcTransport,
  connectTransport,
  produce,
  consume,
  setPreferredLayers,
  getConsumerStats,
  SfuRoomStore,
  AdaptationController,
  UPGRADE_CONFIRM_TICKS,
  computeDesiredLayer,
  layerIndexToLabel,
  sampleConsumerBwe,
};
export type {
  MediasoupConfig,
  SimulcastEncoding,
  SfuLogger,
  ProducerSummary,
  CreatedTransportParams,
  CreatedConsumerParams,
  AdaptationCallbackEvent,
  BweSample,
  BweSource,
};

export interface SfuPeerContext {
  roomId: string;
  socketId: string;
  userId: string;
}

export interface SfuBridge {
  createTransport(
    ctx: SfuPeerContext,
    req: TransportCreateRequest,
  ): Promise<TransportCreateResponse>;
  connectTransport(
    ctx: SfuPeerContext,
    req: ConnectTransportRequest,
  ): Promise<ConnectTransportResponse>;
  produce(ctx: SfuPeerContext, req: ProduceRequest): Promise<ProduceResponse>;
  consume(ctx: SfuPeerContext, req: ConsumeRequest): Promise<ConsumeResponse>;
  resume(ctx: SfuPeerContext, req: ResumeRequest): Promise<ResumeResponse>;
  setPreferredLayers(
    ctx: SfuPeerContext,
    req: SetPreferredLayersRequest,
  ): Promise<SetPreferredLayersResponse>;
  setAutoLayers(ctx: SfuPeerContext, req: SetAutoLayersRequest): Promise<SetAutoLayersResponse>;
  setAdaptationListener?(listener: (event: AdaptationCallbackEvent) => void): void;
  closePeer(ctx: SfuPeerContext): Promise<string[]>;
  getRouterRtpCapabilities?(roomId: string): Promise<types.RtpCapabilities>;
  listProducers?(roomId: string, excludeSocketId?: string): ProducerSummary[];
  init?(): Promise<void>;
  close?(): Promise<void>;
  checkReady?(): Promise<{ ok: boolean; workerPid?: number; reason?: string }>;
  getWorkerPid?(): number;
  getRoomCount?(): number;
}

export interface MediasoupSfu extends SfuBridge {
  init(): Promise<void>;
  close(): Promise<void>;
  checkReady(): Promise<{ ok: boolean; workerPid?: number; reason?: string }>;
  getWorkerPid(): number;
  getRouterRtpCapabilities(roomId: string): Promise<types.RtpCapabilities>;
  listProducers(roomId: string, excludeSocketId?: string): ProducerSummary[];
  getConsumerStats(consumerId: string): Promise<types.ConsumerStat[] | null>;
  getRoomCount(): number;
  getCachedRouterRtpCapabilities(roomId: string): types.RtpCapabilities | undefined;
}

export interface CreateMediasoupSfuOptions {
  config?: Partial<MediasoupConfig>;
  logger?: SfuLogger;
  onWorkerDied?: (error: Error, correlationId: string) => void;
  onAdaptation?: (event: AdaptationCallbackEvent) => void;
  adaptationIntervalMs?: number;
}

export function createMediasoupSfu(options: CreateMediasoupSfuOptions = {}): MediasoupSfu {
  const store = new SfuRoomStore();
  const adaptation = new AdaptationController(options.logger, options.adaptationIntervalMs);
  if (options.onAdaptation) {
    adaptation.setListener(options.onAdaptation);
  }
  let resolvedConfig: MediasoupConfig | null = null;
  let initialized = false;

  const getConfig = (): MediasoupConfig => {
    if (!resolvedConfig) {
      resolvedConfig = loadMediasoupConfig(options.config);
    }
    return resolvedConfig;
  };

  const isReady = (): boolean => initialized;

  return {
    async init() {
      const cfg = getConfig();
      await initWorker(cfg, options.logger, options.onWorkerDied);
      initialized = true;
    },

    async close() {
      initialized = false;
      adaptation.clearAll();
      store.clearAll(options.logger);
      clearAllRouters(options.logger);
      await closeWorker(options.logger);
    },

    setAdaptationListener(listener) {
      adaptation.setListener(listener);
    },

    getWorkerPid() {
      return getWorker().pid;
    },

    async checkReady() {
      if (!initialized) {
        return { ok: false, reason: 'sfu-not-initialized' };
      }
      try {
        const worker = getWorker();
        if (worker.closed) {
          return { ok: false, reason: 'worker-closed' };
        }
        // Probe router creation to verify the worker IPC loop is responsive.
        const probeRouter = await worker.createRouter({ mediaCodecs: MEDIA_CODECS });
        probeRouter.close();
        return { ok: true, workerPid: worker.pid };
      } catch (err) {
        return {
          ok: false,
          reason: err instanceof Error ? err.message : 'worker-unhealthy',
        };
      }
    },

    async getRouterRtpCapabilities(roomId: string) {
      const room = await store.getOrCreateRoom(roomId, options.logger);
      return room.router.rtpCapabilities;
    },

    getCachedRouterRtpCapabilities(roomId: string) {
      return getCachedRouterRtpCapabilities(roomId);
    },

    listProducers(roomId: string, excludeSocketId?: string) {
      return store.listProducers(roomId, excludeSocketId);
    },

    async getConsumerStats(consumerId: string) {
      const consumer = store.findConsumerGlobal(consumerId);
      if (!consumer) return null;
      return getConsumerStats(consumer);
    },

    getRoomCount() {
      return store.getActiveRoomCount();
    },

    async createTransport(ctx, req) {
      if (!isReady()) return { error: 'sfu-not-ready' };
      try {
        const direction = req?.direction === 'recv' ? 'recv' : 'send';
        const { room, peer } = await store.addPeer(
          ctx.roomId,
          ctx.socketId,
          ctx.socketId,
          ctx.userId,
          options.logger,
        );
        const { transport, params } = await createWebRtcTransport(
          room.router,
          { direction },
          getConfig(),
          options.logger,
        );
        peer.transports.set(transport.id, transport);
        return { ok: true as const, transport: params };
      } catch (err) {
        options.logger?.error(
          { roomId: ctx.roomId, userId: ctx.userId, errName: err instanceof Error ? err.name : 'unknown' },
          'createTransport failed',
        );
        return { error: 'internal-error', message: 'Failed to create WebRTC transport' };
      }
    },

    async connectTransport(ctx, req) {
      if (!isReady()) return { error: 'sfu-not-ready' };
      if (!req?.transportId || !req?.dtlsParameters) {
        return { error: 'invalid-request', message: 'transportId and dtlsParameters are required' };
      }
      const transport = store.findTransport(ctx.roomId, ctx.socketId, req.transportId);
      if (!transport) {
        return { error: 'invalid-request', message: 'Transport not found' };
      }
      try {
        await connectTransport(
          transport,
          req.dtlsParameters as unknown as types.DtlsParameters,
          options.logger,
        );
        return { ok: true as const };
      } catch (err) {
        options.logger?.error(
          { roomId: ctx.roomId, userId: ctx.userId, errName: err instanceof Error ? err.name : 'unknown' },
          'connectTransport failed',
        );
        return { error: 'invalid-request', message: 'Failed to connect transport' };
      }
    },

    async produce(ctx, req) {
      if (!isReady()) return { error: 'sfu-not-ready' };
      if (!req?.transportId || !req?.kind || !req?.rtpParameters) {
        return { error: 'invalid-request', message: 'transportId, kind, and rtpParameters are required' };
      }
      const peer = store.getPeer(ctx.roomId, ctx.socketId);
      const transport = peer?.transports.get(req.transportId);
      if (!peer || !transport || transport.closed) {
        return { error: 'invalid-request', message: 'Transport not found' };
      }
      try {
        const { producer, id } = await produce(
          transport,
          req.kind,
          req.rtpParameters as unknown as types.RtpParameters,
          undefined,
          req.appData,
          options.logger,
        );
        peer.producers.set(id, producer);
        producer.on('transportclose', () => {
          peer.producers.delete(id);
        });
        return { ok: true as const, producerId: id };
      } catch (err) {
        options.logger?.error(
          { roomId: ctx.roomId, userId: ctx.userId, errName: err instanceof Error ? err.name : 'unknown' },
          'produce failed',
        );
        return { error: 'invalid-request', message: 'Failed to create producer' };
      }
    },

    async consume(ctx, req) {
      if (!isReady()) return { error: 'sfu-not-ready' };
      if (!req?.transportId || !req?.producerId || !req?.rtpCapabilities) {
        return {
          error: 'invalid-request',
          message: 'transportId, producerId, and rtpCapabilities are required',
        };
      }
      const room = store.getRoom(ctx.roomId);
      const peer = room?.peers.get(ctx.socketId);
      const transport = peer?.transports.get(req.transportId);
      if (!room || !peer || !transport || transport.closed) {
        return { error: 'invalid-request', message: 'Room or transport not found' };
      }
      try {
        const { consumer, params } = await consume(
          room.router,
          transport,
          req.producerId,
          req.rtpCapabilities as unknown as types.RtpCapabilities,
          options.logger,
        );
        peer.consumers.set(consumer.id, consumer);
        adaptation.registerConsumer({
          roomId: ctx.roomId,
          socketId: ctx.socketId,
          userId: ctx.userId,
          consumer,
          transport,
        });
        consumer.on('transportclose', () => {
          adaptation.unregisterConsumer(ctx.socketId, consumer.id);
          peer.consumers.delete(consumer.id);
        });
        consumer.on('producerclose', () => {
          adaptation.unregisterConsumer(ctx.socketId, consumer.id);
          peer.consumers.delete(consumer.id);
        });
        return {
          ok: true as const,
          consumer: {
            consumerId: params.id,
            producerId: params.producerId,
            kind: params.kind,
            rtpParameters: params.rtpParameters,
            producerPaused: params.producerPaused,
          },
        };
      } catch (err) {
        options.logger?.error(
          { roomId: ctx.roomId, userId: ctx.userId, errName: err instanceof Error ? err.name : 'unknown' },
          'consume failed',
        );
        return { error: 'invalid-request', message: 'Failed to create consumer' };
      }
    },

    async resume(ctx, req) {
      if (!isReady()) return { error: 'sfu-not-ready' };
      if (!req?.consumerId) {
        return { error: 'invalid-request', message: 'consumerId is required' };
      }
      const consumer = store.findConsumer(ctx.roomId, ctx.socketId, req.consumerId);
      if (!consumer) {
        return { error: 'invalid-request', message: 'Consumer not found' };
      }
      try {
        await consumer.resume();
        options.logger?.info({ consumerId: consumer.id }, 'mediasoup consumer resumed');
        return { ok: true as const };
      } catch (err) {
        options.logger?.error(
          { roomId: ctx.roomId, userId: ctx.userId, errName: err instanceof Error ? err.name : 'unknown' },
          'resume failed',
        );
        return { error: 'invalid-request', message: 'Failed to resume consumer' };
      }
    },

    async setPreferredLayers(ctx, req) {
      if (!isReady()) return { error: 'sfu-not-ready' };
      if (!req?.consumerId || typeof req.spatialLayer !== 'number') {
        return { error: 'invalid-request', message: 'consumerId and spatialLayer are required' };
      }
      const consumer = store.findConsumer(ctx.roomId, ctx.socketId, req.consumerId);
      if (!consumer) {
        return { error: 'invalid-request', message: 'Consumer not found' };
      }
      try {
        if (consumer.kind === 'video') {
          await adaptation.setManualLayer(
            ctx.socketId,
            consumer.id,
            req.spatialLayer,
            req.temporalLayer,
          );
        } else {
          await setPreferredLayers(consumer, req.spatialLayer, req.temporalLayer, options.logger);
        }
        return { ok: true as const };
      } catch (err) {
        options.logger?.error(
          { roomId: ctx.roomId, userId: ctx.userId, errName: err instanceof Error ? err.name : 'unknown' },
          'setPreferredLayers failed',
        );
        return { error: 'invalid-request', message: 'Failed to set preferred layers' };
      }
    },

    async setAutoLayers(ctx, req) {
      if (!isReady()) return { error: 'sfu-not-ready' };
      adaptation.setAutoMode(ctx.socketId, req?.consumerId);
      return { ok: true as const };
    },

    async closePeer(ctx) {
      adaptation.removePeer(ctx.socketId);
      return store.removePeer(ctx.roomId, ctx.socketId, options.logger);
    },
  };
}

const NOT_READY = { error: 'sfu-not-ready' } as const;

/**
 * Stub SfuBridge kept for unit tests and isolated signaling checks.
 */
export function createSfuStub(): SfuBridge {
  return {
    async createTransport() {
      return NOT_READY;
    },
    async connectTransport() {
      return NOT_READY;
    },
    async produce() {
      return NOT_READY;
    },
    async consume() {
      return NOT_READY;
    },
    async resume() {
      return NOT_READY;
    },
    async setPreferredLayers() {
      return NOT_READY;
    },
    async setAutoLayers() {
      return NOT_READY;
    },
    async closePeer() {
      return [];
    },
  };
}
