import { ROOM_MAX_PARTICIPANTS, type User } from '@video-conf/shared';

export class RoomRegistry {
  private readonly rooms = new Map<string, Set<string>>();
  private readonly peers = new Map<string, User>();

  enforceMaxParticipants(
    roomId: string,
    socketId: string,
    maxParticipants: number = ROOM_MAX_PARTICIPANTS,
  ): { ok: true } | { ok: false; code: 'room-full' } {
    const members = this.rooms.get(roomId);
    if (!members) return { ok: true };
    if (members.has(socketId)) return { ok: true };
    if (members.size >= maxParticipants) {
      return { ok: false, code: 'room-full' };
    }
    return { ok: true };
  }

  joinRoom(
    roomId: string,
    socketId: string,
    user: User,
  ): { ok: true; existingPeers: User[] } | { ok: false; code: 'room-full' } {
    const capacity = this.enforceMaxParticipants(roomId, socketId);
    if (!capacity.ok) return capacity;

    const existingPeers = this.listPeers(roomId, socketId);
    let members = this.rooms.get(roomId);
    if (!members) {
      members = new Set<string>();
      this.rooms.set(roomId, members);
    }

    members.add(socketId);
    this.peers.set(socketId, user);
    return { ok: true, existingPeers };
  }

  leaveRoom(roomId: string, socketId: string): User | undefined {
    const members = this.rooms.get(roomId);
    if (members) {
      members.delete(socketId);
      if (members.size === 0) {
        this.rooms.delete(roomId);
      }
    }
    const user = this.peers.get(socketId);
    this.peers.delete(socketId);
    return user;
  }

  listPeers(roomId: string, excludeSocketId?: string): User[] {
    const members = this.rooms.get(roomId);
    if (!members) return [];
    const result: User[] = [];
    for (const memberSocketId of members) {
      if (memberSocketId === excludeSocketId) continue;
      const peer = this.peers.get(memberSocketId);
      if (peer) result.push(peer);
    }
    return result;
  }

  getRoomSize(roomId: string): number {
    return this.rooms.get(roomId)?.size ?? 0;
  }
}
