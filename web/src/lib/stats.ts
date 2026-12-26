export interface LatencyStats {
  jitterBufferDelayMs: number | null;
  rttMs: number | null;
  framesPerSecond: number | null;
  framesDropped: number | null;
  availableIncomingBitrate: number | null;
}

export interface StatsSource {
  getStats(): Promise<RTCStatsReport | Iterable<unknown>>;
}

export const EMPTY_LATENCY_STATS: LatencyStats = {
  jitterBufferDelayMs: null,
  rttMs: null,
  framesPerSecond: null,
  framesDropped: null,
  availableIncomingBitrate: null,
};

function finiteNonNegative(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

function toStatArray(report: RTCStatsReport | Iterable<unknown> | null | undefined): Record<string, unknown>[] {
  if (!report) return [];
  const items: Record<string, unknown>[] = [];
  if (typeof (report as RTCStatsReport).forEach === 'function') {
    (report as RTCStatsReport).forEach((entry) => {
      if (entry && typeof entry === 'object') {
        items.push(entry as Record<string, unknown>);
      }
    });
    return items;
  }
  for (const entry of report as Iterable<unknown>) {
    if (entry && typeof entry === 'object') {
      items.push(entry as Record<string, unknown>);
    }
  }
  return items;
}

/**
 * Pure parser over WebRTC getStats() entries.
 * - jitterBufferDelayMs: (jitterBufferDelay / jitterBufferEmittedCount) * 1000
 *   from the inbound-rtp video stat (kind === 'video').
 * - rttMs: currentRoundTripTime * 1000 from the candidate-pair stat where
 *   nominated === true.
 * - Missing/unsupported fields safely yield null without throwing.
 */
export function parseLatencyStats(
  report: RTCStatsReport | Iterable<unknown> | null | undefined,
): LatencyStats {
  const entries = toStatArray(report);

  let jitterBufferDelayMs: number | null = null;
  let rttMs: number | null = null;
  let framesPerSecond: number | null = null;
  let framesDropped: number | null = null;
  let availableIncomingBitrate: number | null = null;

  for (const stat of entries) {
    const type = stat.type;

    if (type === 'inbound-rtp' && (stat.kind === 'video' || stat.mediaType === 'video')) {
      const jbDelaySec = finiteNonNegative(stat.jitterBufferDelay);
      const jbEmitted = finiteNonNegative(stat.jitterBufferEmittedCount);
      if (jbDelaySec !== null && jbEmitted !== null && jbEmitted > 0) {
        jitterBufferDelayMs = (jbDelaySec / jbEmitted) * 1000;
      }

      const fps = finiteNonNegative(stat.framesPerSecond);
      if (fps !== null) {
        framesPerSecond = fps;
      }

      const dropped = finiteNonNegative(stat.framesDropped);
      if (dropped !== null) {
        framesDropped = dropped;
      }
    }

    if (type === 'candidate-pair' && stat.nominated === true) {
      const rttSec = finiteNonNegative(stat.currentRoundTripTime);
      if (rttSec !== null) {
        rttMs = rttSec * 1000;
      }

      const availIn = finiteNonNegative(stat.availableIncomingBitrate);
      if (availIn !== null) {
        availableIncomingBitrate = availIn;
      }
    }
  }

  return {
    jitterBufferDelayMs,
    rttMs,
    framesPerSecond,
    framesDropped,
    availableIncomingBitrate,
  };
}

/**
 * Collects latency proxy stats from an RTCPeerConnection, RTCRtpReceiver, or
 * mediasoup-client Consumer. Optional transport fallback supplies the nominated
 * candidate-pair when the receiver report omits transport-level stats.
 */
export async function collectLatencyStats(
  pcOrReceiver: StatsSource | null | undefined,
  transportFallback?: StatsSource | null,
): Promise<LatencyStats> {
  if (!pcOrReceiver || typeof pcOrReceiver.getStats !== 'function') {
    return { ...EMPTY_LATENCY_STATS };
  }

  let primary: LatencyStats = { ...EMPTY_LATENCY_STATS };
  try {
    const report = await pcOrReceiver.getStats();
    primary = parseLatencyStats(report);
  } catch {
    return { ...EMPTY_LATENCY_STATS };
  }

  if (
    (primary.rttMs === null || primary.availableIncomingBitrate === null) &&
    transportFallback &&
    typeof transportFallback.getStats === 'function'
  ) {
    try {
      const transportReport = await transportFallback.getStats();
      const secondary = parseLatencyStats(transportReport);
      return {
        jitterBufferDelayMs: primary.jitterBufferDelayMs ?? secondary.jitterBufferDelayMs,
        rttMs: primary.rttMs ?? secondary.rttMs,
        framesPerSecond: primary.framesPerSecond ?? secondary.framesPerSecond,
        framesDropped: primary.framesDropped ?? secondary.framesDropped,
        availableIncomingBitrate:
          primary.availableIncomingBitrate ?? secondary.availableIncomingBitrate,
      };
    } catch {
      // Return primary metrics if transport closed transiently.
    }
  }

  return primary;
}
