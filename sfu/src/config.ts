import type { types } from 'mediasoup';

export interface MediasoupConfig {
  minPort: number;
  maxPort: number;
  logLevel: types.WorkerLogLevel;
  listenIp: string;
  announcedIp: string | undefined;
  enableUdp: boolean;
}

export interface SimulcastEncoding {
  rid?: string;
  ssrc?: number;
  rtx?: { ssrc: number };
  scaleResolutionDownBy: number;
  maxBitrate: number;
}

export const SIMULCAST_ENCODINGS: readonly SimulcastEncoding[] = [
  { scaleResolutionDownBy: 4, maxBitrate: 150_000 }, // 180p @ 0.15 Mbps
  { scaleResolutionDownBy: 2, maxBitrate: 600_000 }, // 360p @ 0.6 Mbps
  { scaleResolutionDownBy: 1, maxBitrate: 2_000_000 }, // 720p @ 2.0 Mbps
] as const;

export const VIDEO_CODEC_OPTIONS = {
  videoGoogleStartBitrate: 1000,
} as const;

export const MEDIA_CODECS: types.RtpCodecCapability[] = [
  {
    kind: 'audio',
    mimeType: 'audio/opus',
    clockRate: 48000,
    channels: 2,
    preferredPayloadType: 111,
    parameters: {
      minptime: 10,
      useinbandfec: 1,
      'x-google-start-bitrate': 64,
    },
  },
  {
    kind: 'video',
    mimeType: 'video/VP8',
    clockRate: 90000,
    preferredPayloadType: 96,
    parameters: {
      'x-google-start-bitrate': 1000,
    },
  },
  {
    kind: 'video',
    mimeType: 'video/VP9',
    clockRate: 90000,
    preferredPayloadType: 98,
    parameters: {
      'profile-id': 2,
      'x-google-start-bitrate': 1000,
    },
  },
  {
    kind: 'video',
    mimeType: 'video/H264',
    clockRate: 90000,
    preferredPayloadType: 102,
    parameters: {
      'packetization-mode': 1,
      'profile-level-id': '4d0032',
      'level-asymmetry-allowed': 1,
      'x-google-start-bitrate': 1000,
    },
  },
];

const VALID_LOG_LEVELS = new Set<types.WorkerLogLevel>(['debug', 'warn', 'error', 'none']);

function parsePort(raw: string | undefined, fallback: number, name: string): number {
  if (!raw || raw.trim() === '') return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < 1 || parsed > 65535) {
    throw new Error(`Invalid port configuration for ${name}`);
  }
  return parsed;
}

function parseBoolean(raw: string | undefined, fallback: boolean): boolean {
  if (!raw || raw.trim() === '') return fallback;
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'true' || normalized === '1') return true;
  if (normalized === 'false' || normalized === '0') return false;
  return fallback;
}

function parseLogLevel(raw: string | undefined): types.WorkerLogLevel {
  const normalized = raw?.trim().toLowerCase() as types.WorkerLogLevel | undefined;
  if (normalized && VALID_LOG_LEVELS.has(normalized)) {
    return normalized;
  }
  return 'warn';
}

export function loadMediasoupConfig(
  overrides: Partial<MediasoupConfig> = {},
): MediasoupConfig {
  const minPort = overrides.minPort ?? parsePort(process.env.MEDIASOUP_MIN_PORT, 40000, 'MEDIASOUP_MIN_PORT');
  const maxPort = overrides.maxPort ?? parsePort(process.env.MEDIASOUP_MAX_PORT, 40100, 'MEDIASOUP_MAX_PORT');
  if (minPort > maxPort) {
    throw new Error('MEDIASOUP_MIN_PORT must be <= MEDIASOUP_MAX_PORT');
  }

  const rawAnnounced = overrides.announcedIp ?? process.env.MEDIASOUP_ANNOUNCED_IP?.trim();

  return {
    minPort,
    maxPort,
    logLevel: overrides.logLevel ?? parseLogLevel(process.env.MEDIASOUP_LOG_LEVEL),
    listenIp: overrides.listenIp ?? (process.env.MEDIASOUP_LISTEN_IP?.trim() || '0.0.0.0'),
    announcedIp: rawAnnounced && rawAnnounced.length > 0 ? rawAnnounced : undefined,
    enableUdp: overrides.enableUdp ?? parseBoolean(process.env.MEDIASOUP_ENABLE_UDP, true),
  };
}
