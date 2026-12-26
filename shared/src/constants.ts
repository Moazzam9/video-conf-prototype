export const ROOM_MAX_PARTICIPANTS = 10;
export const TURN_TTL_SECONDS = 600;

export const BWE_SAMPLE_INTERVAL_MS = 2000;
export const BWE_THRESHOLDS_BPS = {
  MID: 600_000, // >= 600 kbps -> spatialLayer 1 (360p)
  HIGH: 2_000_000, // >= 2.0 Mbps -> spatialLayer 2 (720p)
} as const;

export const SPATIAL_LAYER_LABELS = {
  0: 'low',
  1: 'mid',
  2: 'high',
} as const;

export const SPATIAL_LAYER_RESOLUTIONS = {
  0: '180p',
  1: '360p',
  2: '720p',
} as const;

export const SOCKET_EVENTS = {
  JOIN: 'join',
  LEAVE: 'leave',
  PEER_JOINED: 'peer-joined',
  PEER_LEFT: 'peer-left',
  TRANSPORT_CREATE: 'transport-create',
  CONNECT_TRANSPORT: 'connect-transport',
  PRODUCE: 'produce',
  CONSUME: 'consume',
  RESUME: 'resume',
  NEW_PRODUCER: 'new-producer',
  PRODUCER_CLOSED: 'producer-closed',
  CONSUMER_CLOSED: 'consumer-closed',
  ADAPTATION: 'adaptation',
  SET_PREFERRED_LAYERS: 'set-preferred-layers',
  SET_AUTO_LAYERS: 'set-auto-layers',
  ERROR: 'error',
} as const;

export type SocketEventName = (typeof SOCKET_EVENTS)[keyof typeof SOCKET_EVENTS];
