import crypto from 'node:crypto';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import cors from '@fastify/cors';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyError, type FastifyInstance } from 'fastify';
import { createMediasoupSfu, type SfuBridge } from '@video-conf/sfu';
import type { ApiErrorResponse } from '@video-conf/shared';
import { registerAuthRoutes } from './auth.js';
import { loadConfig, type SignalingConfig } from './env.js';
import { attachSocketServer, type AttachedSocketServer } from './socket.js';
import { registerTurnRoutes } from './turn.js';

export interface SignalingServerInstance {
  app: FastifyInstance;
  socket: AttachedSocketServer;
  config: SignalingConfig;
  sfu: SfuBridge;
}

const CORRELATION_HEADER = 'x-correlation-id';

export async function buildServer(
  configOverrides: Partial<SignalingConfig> = {},
  sfuOverride?: SfuBridge,
): Promise<SignalingServerInstance> {
  const config = loadConfig(configOverrides);

  const app = Fastify({
    bodyLimit: 64 * 1024,
    genReqId(request) {
      const header = request.headers[CORRELATION_HEADER];
      if (typeof header === 'string' && header.trim() !== '') {
        return header.trim().slice(0, 128);
      }
      return crypto.randomUUID();
    },
    logger: {
      level: config.nodeEnv === 'production' ? 'info' : 'debug',
      redact: [
        'req.headers.authorization',
        'req.headers.cookie',
        '*.apiKey',
        '*.TURN_API_KEY',
        '*.TURN_REST_URL',
        '*.JWT_SECRET',
        '*.credential',
        '*.token',
      ],
    },
  });

  const sfu = sfuOverride ?? createMediasoupSfu({ logger: app.log });
  if (sfu.init) {
    await sfu.init();
  }

  app.addHook('onSend', async (request, reply, payload) => {
    reply.header(CORRELATION_HEADER, request.id);
    return payload;
  });

  app.addHook('onClose', async () => {
    if (sfu.close) {
      await sfu.close();
    }
  });

  await app.register(cors, {
    origin: config.corsOrigin,
    credentials: true,
  });

  app.setErrorHandler((err: FastifyError, request, reply) => {
    const statusCode =
      typeof err.statusCode === 'number' && err.statusCode >= 400 && err.statusCode < 600
        ? err.statusCode
        : 500;

    if (statusCode >= 500) {
      request.log.error({ errName: err.name, statusCode }, 'unhandled server error');
      const body: ApiErrorResponse = {
        error: 'Internal server error',
        code: 'internal-error',
      };
      return reply.status(statusCode).send(body);
    }

    const body: ApiErrorResponse = {
      error: err.message || 'Invalid request',
      code: 'invalid-request',
    };
    return reply.status(statusCode).send(body);
  });

  app.get('/health', async () => ({ status: 'ok' }));
  app.get('/ready', async (_request, reply) => {
    if (sfu.checkReady) {
      const readiness = await sfu.checkReady();
      if (!readiness.ok) {
        return reply.status(503).send({
          status: 'not-ready',
          reason: readiness.reason ?? 'sfu-unavailable',
        });
      }
      return reply.status(200).send({
        status: 'ok',
        workerPid: readiness.workerPid,
      });
    }
    return reply.status(200).send({ status: 'ok' });
  });

  registerAuthRoutes(app, config);
  registerTurnRoutes(app, config);

  // Option A single-service hosting: serve built React client (web/dist) at /.
  const webDistDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../web/dist');
  if (fs.existsSync(path.join(webDistDir, 'index.html'))) {
    await app.register(fastifyStatic, {
      root: webDistDir,
      prefix: '/',
      wildcard: false,
    });

    app.setNotFoundHandler((request, reply) => {
      const urlPath = request.url.split('?')[0] ?? '/';
      const isApiOrSocket =
        urlPath === '/health' ||
        urlPath === '/ready' ||
        urlPath === '/turn-credentials' ||
        urlPath.startsWith('/auth/') ||
        urlPath.startsWith('/socket.io');

      if (request.method === 'GET' && !isApiOrSocket) {
        return reply.type('text/html').sendFile('index.html');
      }

      const body: ApiErrorResponse = {
        error: 'Not found',
        code: 'invalid-request',
      };
      return reply.status(404).send(body);
    });

    app.log.info({ webDistDir }, 'serving static web client from web/dist');
  } else {
    app.log.warn({ webDistDir }, 'web/dist/index.html not found; static client serving disabled');
  }

  const socket = attachSocketServer(app, config, sfu);

  return { app, socket, config, sfu };
}

async function start(): Promise<void> {
  const { app, socket, config, sfu } = await buildServer();

  const shutdown = async (signal: string): Promise<void> => {
    app.log.info({ signal }, 'shutting down signaling server');
    socket.io.close();
    await app.close();
    process.exit(0);
  };

  process.once('SIGINT', () => void shutdown('SIGINT'));
  process.once('SIGTERM', () => void shutdown('SIGTERM'));

  await app.listen({ port: config.port, host: config.host });
  app.log.info(
    {
      port: config.port,
      corsOrigin: config.corsOrigin,
      nodeEnv: config.nodeEnv,
      workerPid: sfu.getWorkerPid?.(),
    },
    'signaling server listening',
  );
}

const currentFile = path.resolve(fileURLToPath(import.meta.url));
const entryFile = process.argv[1] ? path.resolve(process.argv[1]) : '';

if (currentFile === entryFile) {
  start().catch((err: unknown) => {
    // Log error name only to avoid printing any accidental env details.
    console.error(
      `Failed to start signaling server: ${err instanceof Error ? err.name : 'unknown'}`,
    );
    process.exit(1);
  });
}
