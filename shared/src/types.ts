export type UserRole = 'host' | 'participant';

export interface User {
  userId: string;
  displayName: string;
  roomId: string;
  role: UserRole;
}

export interface AuthTokenPayload extends User {
  exp: number;
}

export interface AuthTokenRequest {
  displayName: string;
  roomId: string;
  role?: UserRole;
}

export interface AuthTokenResponse {
  token: string;
  user: User;
}

export interface TurnCredentials {
  urls: string[];
  username: string;
  credential: string;
  ttl: number;
}

export type AuthErrorCode = 'unauthorized' | 'token-expired' | 'invalid-token' | 'wrong-room';

export type SignalingErrorCode =
  | AuthErrorCode
  | 'room-full'
  | 'sfu-not-ready'
  | 'invalid-request'
  | 'turn-unavailable'
  | 'internal-error';

export interface ApiErrorResponse {
  error: string;
  code: SignalingErrorCode;
}

export interface ErrorAck {
  error: SignalingErrorCode;
  message?: string;
}

export type OkAck<T extends object = object> = { ok: true } & T;
export type AckResult<T extends object = object> = OkAck<T> | ErrorAck;

export type MediaKind = 'audio' | 'video';
export type TransportDirection = 'send' | 'recv';
export type SimulcastLayer = 'low' | 'mid' | 'high';

// --- Request & response payloads for Socket.IO events ---

export interface JoinRequest {
  roomId: string;
}
export type JoinResponse = AckResult<{
  peers: User[];
  rtpCapabilities?: Record<string, unknown>;
  existingProducers?: NewProducerEvent[];
}>;

export interface LeaveRequest {
  roomId?: string;
}
export type LeaveResponse = AckResult;

export interface TransportCreateRequest {
  direction: TransportDirection;
}
export interface TransportCreateData {
  id: string;
  iceParameters: Record<string, unknown>;
  iceCandidates: Record<string, unknown>[];
  dtlsParameters: Record<string, unknown>;
}
export type TransportCreateResponse = AckResult<{ transport: TransportCreateData }>;

export interface ConnectTransportRequest {
  transportId: string;
  dtlsParameters: Record<string, unknown>;
}
export type ConnectTransportResponse = AckResult;

export interface ProduceRequest {
  transportId: string;
  kind: MediaKind;
  rtpParameters: Record<string, unknown>;
  appData?: Record<string, unknown>;
}
export type ProduceResponse = AckResult<{ producerId: string }>;

export interface ConsumeRequest {
  transportId: string;
  producerId: string;
  rtpCapabilities: Record<string, unknown>;
}
export interface ConsumeData {
  consumerId: string;
  producerId: string;
  kind: MediaKind;
  rtpParameters: Record<string, unknown>;
  producerPaused: boolean;
}
export type ConsumeResponse = AckResult<{ consumer: ConsumeData }>;

export interface ResumeRequest {
  consumerId: string;
}
export type ResumeResponse = AckResult;

export interface SetPreferredLayersRequest {
  consumerId: string;
  spatialLayer: number;
  temporalLayer?: number;
}
export type SetPreferredLayersResponse = AckResult;

export interface SetAutoLayersRequest {
  consumerId?: string;
}
export type SetAutoLayersResponse = AckResult;

export interface PeerJoinedEvent {
  user: User;
}

export interface PeerLeftEvent {
  userId: string;
  roomId: string;
}

export interface NewProducerEvent {
  producerId: string;
  userId: string;
  kind: MediaKind;
}

export interface ProducerClosedEvent {
  producerId: string;
  userId: string;
}

export interface ConsumerClosedEvent {
  consumerId: string;
}

export interface AdaptationEvent {
  consumerId: string;
  producerId: string;
  spatialLayer: SimulcastLayer;
  fromLayer: number;
  toLayer: number;
  bweBps?: number;
  reason: string;
}

export interface SignalingErrorEvent {
  error: SignalingErrorCode;
  message: string;
}

export interface ClientToServerEvents {
  join: (req: JoinRequest, ack: (res: JoinResponse) => void) => void;
  leave: (req: LeaveRequest, ack: (res: LeaveResponse) => void) => void;
  'transport-create': (
    req: TransportCreateRequest,
    ack: (res: TransportCreateResponse) => void,
  ) => void;
  'connect-transport': (
    req: ConnectTransportRequest,
    ack: (res: ConnectTransportResponse) => void,
  ) => void;
  produce: (req: ProduceRequest, ack: (res: ProduceResponse) => void) => void;
  consume: (req: ConsumeRequest, ack: (res: ConsumeResponse) => void) => void;
  resume: (req: ResumeRequest, ack: (res: ResumeResponse) => void) => void;
  'set-preferred-layers': (
    req: SetPreferredLayersRequest,
    ack: (res: SetPreferredLayersResponse) => void,
  ) => void;
  'set-auto-layers': (
    req: SetAutoLayersRequest,
    ack: (res: SetAutoLayersResponse) => void,
  ) => void;
}

export interface ServerToClientEvents {
  'peer-joined': (event: PeerJoinedEvent) => void;
  'peer-left': (event: PeerLeftEvent) => void;
  'new-producer': (event: NewProducerEvent) => void;
  'producer-closed': (event: ProducerClosedEvent) => void;
  'consumer-closed': (event: ConsumerClosedEvent) => void;
  adaptation: (event: AdaptationEvent) => void;
  error: (event: SignalingErrorEvent) => void;
}
