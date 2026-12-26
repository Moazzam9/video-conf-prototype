import type {
  ConnectTransportRequest,
  ConnectTransportResponse,
  ConsumeRequest,
  ConsumeResponse,
  ProduceRequest,
  ProduceResponse,
  ResumeRequest,
  ResumeResponse,
  SetPreferredLayersRequest,
  SetPreferredLayersResponse,
  TransportCreateRequest,
  TransportCreateResponse,
} from '@video-conf/shared';

export interface SfuPeerContext {
  roomId: string;
  socketId: string;
  userId: string;
}

export interface SfuBridge {
  createTransport(
    ctx: SfuPeerContext,
    req: TransportCreateRequest,
  ): Promise<TransportCreateResponse>;
  connectTransport(
    ctx: SfuPeerContext,
    req: ConnectTransportRequest,
  ): Promise<ConnectTransportResponse>;
  produce(ctx: SfuPeerContext, req: ProduceRequest): Promise<ProduceResponse>;
  consume(ctx: SfuPeerContext, req: ConsumeRequest): Promise<ConsumeResponse>;
  resume(ctx: SfuPeerContext, req: ResumeRequest): Promise<ResumeResponse>;
  setPreferredLayers(
    ctx: SfuPeerContext,
    req: SetPreferredLayersRequest,
  ): Promise<SetPreferredLayersResponse>;
  closePeer(ctx: SfuPeerContext): Promise<void>;
}

const NOT_READY = { error: 'sfu-not-ready' } as const;

/**
 * Stage 2 placeholder SFU bridge. Replaced by the mediasoup implementation in Stage 3.
 */
export function createSfuStub(): SfuBridge {
  return {
    async createTransport() {
      return NOT_READY;
    },
    async connectTransport() {
      return NOT_READY;
    },
    async produce() {
      return NOT_READY;
    },
    async consume() {
      return NOT_READY;
    },
    async resume() {
      return NOT_READY;
    },
    async setPreferredLayers() {
      return NOT_READY;
    },
    async closePeer() {
      // No-op in Stage 2 stub.
    },
  };
}
