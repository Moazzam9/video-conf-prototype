import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { TURN_TTL_SECONDS as DEFAULT_TURN_TTL_SECONDS } from '@video-conf/shared';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRootEnv = path.resolve(__dirname, '../../.env');

let envLoaded = false;

export function loadEnvFile(): void {
  if (envLoaded) return;
  envLoaded = true;
  if (fs.existsSync(repoRootEnv)) {
    dotenv.config({ path: repoRootEnv, override: false });
  } else {
    dotenv.config({ override: false });
  }
}

export interface SignalingConfig {
  nodeEnv: string;
  port: number;
  host: string;
  corsOrigin: string;
  jwtSecret: string;
  jwtTtlSeconds: number;
  turnRestUrl: string;
  turnApiKey: string;
  turnTtlSeconds: number;
}

function parsePositiveInt(raw: string | undefined, fallback: number, name: string): number {
  if (!raw || raw.trim() === '') return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`Invalid numeric configuration for ${name}`);
  }
  return parsed;
}

export function loadConfig(overrides: Partial<SignalingConfig> = {}): SignalingConfig {
  loadEnvFile();

  const jwtSecret = overrides.jwtSecret ?? process.env.JWT_SECRET ?? '';
  if (!jwtSecret || jwtSecret.length < 16) {
    throw new Error('JWT_SECRET must be set (minimum 16 characters)');
  }

  return {
    nodeEnv: overrides.nodeEnv ?? process.env.NODE_ENV ?? 'development',
    port: overrides.port ?? parsePositiveInt(process.env.PORT, 3001, 'PORT'),
    host: overrides.host ?? '0.0.0.0',
    corsOrigin: overrides.corsOrigin ?? process.env.CORS_ORIGIN ?? 'http://localhost:5173',
    jwtSecret,
    jwtTtlSeconds:
      overrides.jwtTtlSeconds ??
      parsePositiveInt(process.env.JWT_TTL_SECONDS, 900, 'JWT_TTL_SECONDS'),
    turnRestUrl: (overrides.turnRestUrl ?? process.env.TURN_REST_URL ?? '').trim(),
    turnApiKey: (overrides.turnApiKey ?? process.env.TURN_API_KEY ?? '').trim(),
    turnTtlSeconds:
      overrides.turnTtlSeconds ??
      (process.env.TURN_TTL_SECONDS_OVERRIDE &&
      process.env.TURN_TTL_SECONDS_OVERRIDE.trim() !== ''
        ? parsePositiveInt(
            process.env.TURN_TTL_SECONDS_OVERRIDE,
            DEFAULT_TURN_TTL_SECONDS,
            'TURN_TTL_SECONDS_OVERRIDE',
          )
        : parsePositiveInt(
            process.env.TURN_TTL_SECONDS,
            DEFAULT_TURN_TTL_SECONDS,
            'TURN_TTL_SECONDS',
          )),
  };
}
