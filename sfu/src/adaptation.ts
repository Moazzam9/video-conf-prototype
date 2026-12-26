import type { types } from 'mediasoup';
import {
  BWE_SAMPLE_INTERVAL_MS,
  BWE_THRESHOLDS_BPS,
  SPATIAL_LAYER_LABELS,
  type AdaptationEvent,
  type SimulcastLayer,
} from '@video-conf/shared';
import type { SfuLogger } from './worker.js';

export const UPGRADE_CONFIRM_TICKS = 2;

export type BweSource =
  | 'consumer.availableIncomingBitrate'
  | 'consumer.availableOutgoingBitrate'
  | 'transport.availableOutgoingBitrate'
  | 'transport.availableIncomingBitrate'
  | 'none';

export interface BweSample {
  bweBps: number | null;
  source: BweSource;
  consumerBitrateBps: number | null;
}

export interface AdaptationCallbackEvent {
  roomId: string;
  socketId: string;
  userId: string;
  payload: AdaptationEvent;
}

export function layerIndexToLabel(layer: number): SimulcastLayer {
  if (layer <= 0) return SPATIAL_LAYER_LABELS[0];
  if (layer === 1) return SPATIAL_LAYER_LABELS[1];
  return SPATIAL_LAYER_LABELS[2];
}

export function computeDesiredLayer(bweBps: number): number {
  if (bweBps < BWE_THRESHOLDS_BPS.MID) return 0;
  if (bweBps < BWE_THRESHOLDS_BPS.HIGH) return 1;
  return 2;
}

function thresholdForLayer(layer: number): number {
  if (layer <= 0) return 0;
  if (layer === 1) return BWE_THRESHOLDS_BPS.MID;
  return BWE_THRESHOLDS_BPS.HIGH;
}

function formatKbps(bps: number): string {
  return `${Math.round(bps / 1000)} kbps`;
}

function readNumericField(obj: Record<string, unknown>, key: string): number | null {
  const val = obj[key];
  return typeof val === 'number' && Number.isFinite(val) && val > 0 ? val : null;
}

/**
 * Attempts to read downlink bandwidth estimate from consumer.getStats() first,
 * then falls back to transport.getStats() (where mediasoup exposes TWCC/REMB
 * availableOutgoingBitrate on the receiving WebRtcTransport).
 */
export async function sampleConsumerBwe(
  consumer: types.Consumer,
  transport: types.WebRtcTransport | undefined,
): Promise<BweSample> {
  let consumerBitrateBps: number | null = null;

  try {
    const consumerStats = await consumer.getStats();
    for (const raw of consumerStats) {
      const entry = raw as unknown as Record<string, unknown>;
      const availIn = readNumericField(entry, 'availableIncomingBitrate');
      if (availIn !== null) {
        return { bweBps: availIn, source: 'consumer.availableIncomingBitrate', consumerBitrateBps };
      }
      const availOut = readNumericField(entry, 'availableOutgoingBitrate');
      if (availOut !== null) {
        return { bweBps: availOut, source: 'consumer.availableOutgoingBitrate', consumerBitrateBps };
      }
      if (entry.type === 'outbound-rtp') {
        const br = readNumericField(entry, 'bitrate');
        if (br !== null) consumerBitrateBps = br;
      }
    }
  } catch {
    // Consumer may have closed concurrently; fall through to transport check or skip.
  }

  if (transport && !transport.closed) {
    try {
      const transportStats = await transport.getStats();
      for (const raw of transportStats) {
        const entry = raw as unknown as Record<string, unknown>;
        const availOut = readNumericField(entry, 'availableOutgoingBitrate');
        if (availOut !== null) {
          return {
            bweBps: availOut,
            source: 'transport.availableOutgoingBitrate',
            consumerBitrateBps,
          };
        }
        const availIn = readNumericField(entry, 'availableIncomingBitrate');
        if (availIn !== null) {
          return {
            bweBps: availIn,
            source: 'transport.availableIncomingBitrate',
            consumerBitrateBps,
          };
        }
      }
    } catch {
      // Transport may have closed concurrently.
    }
  }

  return { bweBps: null, source: 'none', consumerBitrateBps };
}

interface ConsumerAdaptationState {
  consumer: types.Consumer;
  transport: types.WebRtcTransport | undefined;
  roomId: string;
  socketId: string;
  userId: string;
  currentLayer: number;
  autoEnabled: boolean;
  upgradeTarget: number | null;
  upgradeTicks: number;
  lastLoggedSource: BweSource | null;
  lastSampleLogAt: number;
}

interface PeerLoopState {
  timer: NodeJS.Timeout;
  consumers: Map<string, ConsumerAdaptationState>;
  sampling: boolean;
}

export class AdaptationController {
  private readonly peers = new Map<string, PeerLoopState>();
  private listener: ((event: AdaptationCallbackEvent) => void) | null = null;

  constructor(
    private readonly logger?: SfuLogger,
    private readonly intervalMs: number = BWE_SAMPLE_INTERVAL_MS,
  ) {}

  setListener(listener: (event: AdaptationCallbackEvent) => void): void {
    this.listener = listener;
  }

  registerConsumer(params: {
    roomId: string;
    socketId: string;
    userId: string;
    consumer: types.Consumer;
    transport: types.WebRtcTransport | undefined;
  }): void {
    if (params.consumer.kind !== 'video') return;

    let peerState = this.peers.get(params.socketId);
    if (!peerState) {
      const timer = setInterval(() => {
        void this.samplePeer(params.socketId);
      }, this.intervalMs);
      timer.unref?.();
      peerState = {
        timer,
        consumers: new Map(),
        sampling: false,
      };
      this.peers.set(params.socketId, peerState);
    }

    const initialLayer = params.consumer.preferredLayers?.spatialLayer ?? 2;
    peerState.consumers.set(params.consumer.id, {
      consumer: params.consumer,
      transport: params.transport,
      roomId: params.roomId,
      socketId: params.socketId,
      userId: params.userId,
      currentLayer: initialLayer,
      autoEnabled: true,
      upgradeTarget: null,
      upgradeTicks: 0,
      lastLoggedSource: null,
      lastSampleLogAt: 0,
    });
  }

  unregisterConsumer(socketId: string, consumerId: string): void {
    const peerState = this.peers.get(socketId);
    if (!peerState) return;
    peerState.consumers.delete(consumerId);
    if (peerState.consumers.size === 0) {
      this.removePeer(socketId);
    }
  }

  removePeer(socketId: string): void {
    const peerState = this.peers.get(socketId);
    if (!peerState) return;
    clearInterval(peerState.timer);
    peerState.consumers.clear();
    this.peers.delete(socketId);
  }

  clearAll(): void {
    for (const socketId of Array.from(this.peers.keys())) {
      this.removePeer(socketId);
    }
  }

  async setManualLayer(
    socketId: string,
    consumerId: string,
    spatialLayer: number,
    temporalLayer?: number,
  ): Promise<void> {
    const state = this.peers.get(socketId)?.consumers.get(consumerId);
    const clampedLayer = Math.max(0, Math.min(2, Math.round(spatialLayer)));

    if (!state) return;

    const fromLayer = state.currentLayer;
    state.autoEnabled = false;
    state.upgradeTarget = null;
    state.upgradeTicks = 0;

    if (!state.consumer.closed) {
      await state.consumer.setPreferredLayers({
        spatialLayer: clampedLayer,
        temporalLayer,
      });
    }

    state.currentLayer = clampedLayer;
    const reason = `manual override (spatialLayer=${clampedLayer})`;
    this.emitTransition(state, fromLayer, clampedLayer, undefined, reason);
  }

  setAutoMode(socketId: string, consumerId?: string): number {
    const peerState = this.peers.get(socketId);
    if (!peerState) return 0;

    let updated = 0;
    for (const [id, state] of peerState.consumers.entries()) {
      if (consumerId && id !== consumerId) continue;
      state.autoEnabled = true;
      state.upgradeTarget = null;
      state.upgradeTicks = 0;
      updated += 1;
      this.logger?.info(
        { consumerId: id, socketId, currentLayer: state.currentLayer },
        `[adaptation] consumer=${id} auto mode re-enabled (from layer ${state.currentLayer})`,
      );
    }
    return updated;
  }

  private async samplePeer(socketId: string): Promise<void> {
    const peerState = this.peers.get(socketId);
    if (!peerState || peerState.sampling) return;
    peerState.sampling = true;

    try {
      for (const [consumerId, state] of Array.from(peerState.consumers.entries())) {
        if (state.consumer.closed) {
          peerState.consumers.delete(consumerId);
          continue;
        }
        // Skip paused consumers and consumers under manual override.
        if (state.consumer.paused || !state.autoEnabled) continue;

        const sample = await sampleConsumerBwe(state.consumer, state.transport);
        const now = Date.now();
        if (
          sample.source !== state.lastLoggedSource ||
          now - state.lastSampleLogAt >= 10_000
        ) {
          state.lastLoggedSource = sample.source;
          state.lastSampleLogAt = now;
          this.logger?.info(
            {
              consumerId,
              socketId,
              bweSource: sample.source,
              bweBps: sample.bweBps,
              consumerBitrateBps: sample.consumerBitrateBps,
              currentLayer: state.currentLayer,
              consumerCurrentLayers: state.consumer.currentLayers ?? null,
            },
            `[adaptation] sample consumer=${consumerId} source=${sample.source} bwe=${sample.bweBps !== null ? formatKbps(sample.bweBps) : 'none'}`,
          );
        }

        if (sample.bweBps === null) continue;

        const desired = computeDesiredLayer(sample.bweBps);
        const current = state.currentLayer;

        if (desired < current) {
          // Switch down immediately on crossing a threshold downward.
          state.upgradeTarget = null;
          state.upgradeTicks = 0;
          const threshold = thresholdForLayer(current);
          const reason = `bwe ${formatKbps(sample.bweBps)} < ${formatKbps(threshold)}`;
          await this.applyLayerChange(state, current, desired, sample.bweBps, reason);
        } else if (desired > current) {
          // Switch up only after staying above the target threshold for 2 consecutive ticks.
          if (state.upgradeTarget === desired) {
            state.upgradeTicks += 1;
          } else {
            state.upgradeTarget = desired;
            state.upgradeTicks = 1;
          }

          if (state.upgradeTicks >= UPGRADE_CONFIRM_TICKS) {
            state.upgradeTarget = null;
            state.upgradeTicks = 0;
            const threshold = thresholdForLayer(desired);
            const reason = `bwe ${formatKbps(sample.bweBps)} >= ${formatKbps(threshold)}`;
            await this.applyLayerChange(state, current, desired, sample.bweBps, reason);
          }
        } else {
          state.upgradeTarget = null;
          state.upgradeTicks = 0;
        }
      }
    } catch (err) {
      this.logger?.warn(
        { socketId, errName: err instanceof Error ? err.name : 'unknown' },
        '[adaptation] sampling loop error',
      );
    } finally {
      peerState.sampling = false;
    }
  }

  private async applyLayerChange(
    state: ConsumerAdaptationState,
    fromLayer: number,
    toLayer: number,
    bweBps: number,
    reason: string,
  ): Promise<void> {
    if (state.consumer.closed) return;
    await state.consumer.setPreferredLayers({
      spatialLayer: toLayer,
      temporalLayer: undefined,
    });
    state.currentLayer = toLayer;
    this.emitTransition(state, fromLayer, toLayer, bweBps, reason);
  }

  private emitTransition(
    state: ConsumerAdaptationState,
    fromLayer: number,
    toLayer: number,
    bweBps: number | undefined,
    reason: string,
  ): void {
    const payload: AdaptationEvent = {
      consumerId: state.consumer.id,
      producerId: state.consumer.producerId,
      spatialLayer: layerIndexToLabel(toLayer),
      fromLayer,
      toLayer,
      ...(bweBps !== undefined ? { bweBps } : {}),
      reason,
    };

    this.logger?.info(
      {
        consumerId: payload.consumerId,
        producerId: payload.producerId,
        fromLayer,
        toLayer,
        bweBps,
        reason,
      },
      `[adaptation] consumer=${payload.consumerId} layer ${fromLayer}→${toLayer} reason=${reason}`,
    );

    this.listener?.({
      roomId: state.roomId,
      socketId: state.socketId,
      userId: state.userId,
      payload,
    });
  }
}
