import type { types } from 'mediasoup';
import { closeRouterForRoom, createRouterForRoom } from './router.js';
import type { SfuLogger } from './worker.js';

export interface PeerMediaState {
  peerId: string;
  socketId: string;
  userId: string;
  transports: Map<string, types.WebRtcTransport>;
  producers: Map<string, types.Producer>;
  consumers: Map<string, types.Consumer>;
}

export interface RoomMediaState {
  roomId: string;
  router: types.Router;
  peers: Map<string, PeerMediaState>;
}

export interface ProducerSummary {
  producerId: string;
  peerId: string;
  userId: string;
  kind: types.MediaKind;
}

export class SfuRoomStore {
  private readonly rooms = new Map<string, RoomMediaState>();

  async getOrCreateRoom(roomId: string, logger?: SfuLogger): Promise<RoomMediaState> {
    const existing = this.rooms.get(roomId);
    if (existing && !existing.router.closed) {
      return existing;
    }

    const router = await createRouterForRoom(roomId, undefined, logger);
    const state: RoomMediaState = {
      roomId,
      router,
      peers: new Map<string, PeerMediaState>(),
    };
    this.rooms.set(roomId, state);
    return state;
  }

  getRoom(roomId: string): RoomMediaState | undefined {
    const room = this.rooms.get(roomId);
    if (room && room.router.closed) {
      this.rooms.delete(roomId);
      return undefined;
    }
    return room;
  }

  async addPeer(
    roomId: string,
    peerId: string,
    socketId: string,
    userId: string,
    logger?: SfuLogger,
  ): Promise<{ room: RoomMediaState; peer: PeerMediaState }> {
    const room = await this.getOrCreateRoom(roomId, logger);
    let peer = room.peers.get(peerId);
    if (!peer) {
      peer = {
        peerId,
        socketId,
        userId,
        transports: new Map(),
        producers: new Map(),
        consumers: new Map(),
      };
      room.peers.set(peerId, peer);
    }
    return { room, peer };
  }

  getPeer(roomId: string, peerId: string): PeerMediaState | undefined {
    return this.getRoom(roomId)?.peers.get(peerId);
  }

  removePeer(roomId: string, peerId: string, logger?: SfuLogger): string[] {
    const room = this.rooms.get(roomId);
    if (!room) return [];

    const peer = room.peers.get(peerId);
    const closedProducerIds: string[] = [];

    if (peer) {
      for (const consumer of peer.consumers.values()) {
        if (!consumer.closed) consumer.close();
      }
      peer.consumers.clear();

      for (const producer of peer.producers.values()) {
        closedProducerIds.push(producer.id);
        if (!producer.closed) producer.close();
      }
      peer.producers.clear();

      for (const transport of peer.transports.values()) {
        if (!transport.closed) transport.close();
      }
      peer.transports.clear();

      room.peers.delete(peerId);
      logger?.info(
        {
          roomId,
          peerId,
          closedProducers: closedProducerIds.length,
          remainingPeers: room.peers.size,
        },
        'sfu peer resources closed',
      );
    }

    if (room.peers.size === 0) {
      this.rooms.delete(roomId);
      closeRouterForRoom(roomId, logger);
    }

    return closedProducerIds;
  }

  listProducers(roomId: string, excludePeerId?: string): ProducerSummary[] {
    const room = this.getRoom(roomId);
    if (!room) return [];

    const result: ProducerSummary[] = [];
    for (const [peerId, peer] of room.peers.entries()) {
      if (peerId === excludePeerId) continue;
      for (const producer of peer.producers.values()) {
        if (!producer.closed) {
          result.push({
            producerId: producer.id,
            peerId,
            userId: peer.userId,
            kind: producer.kind,
          });
        }
      }
    }
    return result;
  }

  getRoomRtpCapabilities(roomId: string): types.RtpCapabilities | undefined {
    return this.getRoom(roomId)?.router.rtpCapabilities;
  }

  findTransport(roomId: string, peerId: string, transportId: string): types.WebRtcTransport | undefined {
    const transport = this.getPeer(roomId, peerId)?.transports.get(transportId);
    return transport && !transport.closed ? transport : undefined;
  }

  findConsumer(roomId: string, peerId: string, consumerId: string): types.Consumer | undefined {
    const consumer = this.getPeer(roomId, peerId)?.consumers.get(consumerId);
    return consumer && !consumer.closed ? consumer : undefined;
  }

  findConsumerGlobal(consumerId: string): types.Consumer | undefined {
    for (const room of this.rooms.values()) {
      for (const peer of room.peers.values()) {
        const consumer = peer.consumers.get(consumerId);
        if (consumer && !consumer.closed) return consumer;
      }
    }
    return undefined;
  }

  getActiveRoomCount(): number {
    return this.rooms.size;
  }

  clearAll(logger?: SfuLogger): void {
    for (const [roomId, room] of Array.from(this.rooms.entries())) {
      for (const peerId of Array.from(room.peers.keys())) {
        this.removePeer(roomId, peerId, logger);
      }
      if (this.rooms.has(roomId)) {
        this.rooms.delete(roomId);
        closeRouterForRoom(roomId, logger);
      }
    }
  }
}
