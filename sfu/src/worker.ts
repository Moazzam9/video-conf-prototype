import crypto from 'node:crypto';
import * as mediasoup from 'mediasoup';
import type { types } from 'mediasoup';
import { loadMediasoupConfig, type MediasoupConfig } from './config.js';

export interface SfuLogger {
  info(obj: Record<string, unknown>, msg: string): void;
  warn(obj: Record<string, unknown>, msg: string): void;
  error(obj: Record<string, unknown>, msg: string): void;
}

const defaultLogger: SfuLogger = {
  info(obj, msg) {
    console.log(JSON.stringify({ level: 'info', msg, ...obj }));
  },
  warn(obj, msg) {
    console.warn(JSON.stringify({ level: 'warn', msg, ...obj }));
  },
  error(obj, msg) {
    console.error(JSON.stringify({ level: 'error', msg, ...obj }));
  },
};

let activeWorker: types.Worker | null = null;
let initPromise: Promise<types.Worker> | null = null;

export async function initWorker(
  configOverrides: Partial<MediasoupConfig> = {},
  logger: SfuLogger = defaultLogger,
  onDied?: (error: Error, correlationId: string) => void,
): Promise<types.Worker> {
  if (activeWorker && !activeWorker.closed) {
    return activeWorker;
  }

  if (initPromise) {
    return initPromise;
  }

  const config = loadMediasoupConfig(configOverrides);
  const correlationId = crypto.randomUUID();

  initPromise = (async () => {
    const worker = await mediasoup.createWorker({
      logLevel: config.logLevel,
      logTags: ['info', 'ice', 'dtls', 'rtp', 'srtp', 'rtcp', 'bwe', 'simulcast'],
      rtcMinPort: config.minPort,
      rtcMaxPort: config.maxPort,
    });

    worker.on('died', (error) => {
      const diedCid = crypto.randomUUID();
      logger.error(
        {
          correlationId: diedCid,
          workerPid: worker.pid,
          errorName: error instanceof Error ? error.name : 'unknown',
        },
        'mediasoup worker died unexpectedly',
      );
      if (activeWorker === worker) {
        activeWorker = null;
      }
      onDied?.(error, diedCid);
    });

    activeWorker = worker;
    logger.info(
      {
        correlationId,
        workerPid: worker.pid,
        minPort: config.minPort,
        maxPort: config.maxPort,
        logLevel: config.logLevel,
      },
      'mediasoup worker started',
    );
    return worker;
  })();

  try {
    return await initPromise;
  } finally {
    initPromise = null;
  }
}

export function getWorker(): types.Worker {
  if (!activeWorker || activeWorker.closed) {
    throw new Error('mediasoup worker is not initialized');
  }
  return activeWorker;
}

export async function closeWorker(logger: SfuLogger = defaultLogger): Promise<void> {
  if (!activeWorker) return;
  const worker = activeWorker;
  activeWorker = null;
  if (!worker.closed) {
    const pid = worker.pid;
    worker.close();
    logger.info({ workerPid: pid }, 'mediasoup worker closed');
  }
}
