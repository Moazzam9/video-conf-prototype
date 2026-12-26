export const ROOM_MAX_PARTICIPANTS = 10;
export const TURN_TTL_SECONDS = 600;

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
  ERROR: 'error',
} as const;

export type SocketEventName = (typeof SOCKET_EVENTS)[keyof typeof SOCKET_EVENTS];
