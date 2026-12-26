import type { types } from 'mediasoup';
import { MEDIA_CODECS } from './config.js';
import { getWorker, type SfuLogger } from './worker.js';

const routersByRoom = new Map<string, types.Router>();

export async function createRouterForRoom(
  roomId: string,
  worker: types.Worker = getWorker(),
  logger?: SfuLogger,
): Promise<types.Router> {
  const existing = routersByRoom.get(roomId);
  if (existing && !existing.closed) {
    return existing;
  }

  const router = await worker.createRouter({ mediaCodecs: MEDIA_CODECS });
  routersByRoom.set(roomId, router);

  router.on('workerclose', () => {
    routersByRoom.delete(roomId);
  });

  logger?.info(
    {
      roomId,
      routerId: router.id,
      codecs: router.rtpCapabilities.codecs?.map((c) => c.mimeType) ?? [],
    },
    'mediasoup router created for room',
  );
  return router;
}

export function getRouterForRoom(roomId: string): types.Router | undefined {
  const router = routersByRoom.get(roomId);
  if (router && router.closed) {
    routersByRoom.delete(roomId);
    return undefined;
  }
  return router;
}

export function getRouterRtpCapabilities(roomId: string): types.RtpCapabilities | undefined {
  const router = getRouterForRoom(roomId);
  return router?.rtpCapabilities;
}

export function closeRouterForRoom(roomId: string, logger?: SfuLogger): boolean {
  const router = routersByRoom.get(roomId);
  if (!router) return false;
  routersByRoom.delete(roomId);
  if (!router.closed) {
    router.close();
    logger?.info({ roomId, routerId: router.id }, 'mediasoup router closed for room');
  }
  return true;
}

export function clearAllRouters(logger?: SfuLogger): void {
  for (const roomId of Array.from(routersByRoom.keys())) {
    closeRouterForRoom(roomId, logger);
  }
}
