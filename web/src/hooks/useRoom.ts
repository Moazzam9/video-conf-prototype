import { useCallback, useEffect, useRef, useState } from 'react';
import type { Device, types as mediasoupTypes } from 'mediasoup-client';
import type { AuthTokenResponse, JoinResponse, NewProducerEvent, User } from '@video-conf/shared';
import { requestLocalMedia, stopStream } from '../lib/media';
import { API_URL, createSignalingSocket, emitWithAck, type SignalingSocket } from '../lib/socket';
import {
  consumeProducer,
  createDevice,
  createRecvTransport,
  createSendTransport,
  produceTrack,
} from '../lib/webrtc';

export type RoomStatus = 'idle' | 'joining' | 'in-call' | 'error';

export interface RemoteTile {
  userId: string;
  displayName: string;
  videoTrack: MediaStreamTrack | null;
  audioTrack: MediaStreamTrack | null;
  videoProducerId: string | null;
  audioProducerId: string | null;
  connectionState: 'connecting' | 'connected';
}

export interface RoomState {
  status: RoomStatus;
  localUser: User | null;
  localVideoTrack: MediaStreamTrack | null;
  isMuted: boolean;
  isCameraOff: boolean;
  isReceiveOnly: boolean;
  permissionNotice: string | null;
  error: string | null;
  remoteTiles: RemoteTile[];
  joinRoom: (input: { displayName: string; roomId: string }) => Promise<void>;
  leaveRoom: () => Promise<void>;
  toggleMute: () => void;
  toggleCamera: () => void;
  clearError: () => void;
}

function waitForSocketConnect(socket: SignalingSocket): Promise<void> {
  return new Promise((resolve, reject) => {
    const onConnect = () => {
      cleanup();
      resolve();
    };
    const onError = (err: Error) => {
      cleanup();
      reject(new Error(err.message || 'Socket connection failed'));
    };
    const cleanup = () => {
      socket.off('connect', onConnect);
      socket.off('connect_error', onError);
    };

    socket.once('connect', onConnect);
    socket.once('connect_error', onError);
    socket.connect();
  });
}

export function useRoom(): RoomState {
  const [status, setStatus] = useState<RoomStatus>('idle');
  const [localUser, setLocalUser] = useState<User | null>(null);
  const [localVideoTrack, setLocalVideoTrack] = useState<MediaStreamTrack | null>(null);
  const [isMuted, setIsMuted] = useState(false);
  const [isCameraOff, setIsCameraOff] = useState(false);
  const [isReceiveOnly, setIsReceiveOnly] = useState(false);
  const [permissionNotice, setPermissionNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [remoteTiles, setRemoteTiles] = useState<RemoteTile[]>([]);

  const socketRef = useRef<SignalingSocket | null>(null);
  const deviceRef = useRef<Device | null>(null);
  const sendTransportRef = useRef<mediasoupTypes.Transport | null>(null);
  const recvTransportRef = useRef<mediasoupTypes.Transport | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const localVideoTrackRef = useRef<MediaStreamTrack | null>(null);
  const localAudioTrackRef = useRef<MediaStreamTrack | null>(null);
  const producersRef = useRef<Map<string, mediasoupTypes.Producer>>(new Map());
  const consumersRef = useRef<Map<string, { consumer: mediasoupTypes.Consumer; userId: string }>>(
    new Map(),
  );
  const peerNamesRef = useRef<Map<string, string>>(new Map());
  const sessionIdRef = useRef(0);

  const cleanupResources = useCallback((emitLeave: boolean) => {
    const socket = socketRef.current;
    socketRef.current = null;

    if (socket) {
      socket.removeAllListeners();
      if (emitLeave && socket.connected) {
        socket.emit('leave', {}, () => {
          socket.disconnect();
        });
      } else {
        socket.disconnect();
      }
    }

    for (const entry of consumersRef.current.values()) {
      entry.consumer.close();
    }
    consumersRef.current.clear();

    for (const producer of producersRef.current.values()) {
      producer.close();
    }
    producersRef.current.clear();

    sendTransportRef.current?.close();
    sendTransportRef.current = null;

    recvTransportRef.current?.close();
    recvTransportRef.current = null;

    deviceRef.current = null;

    stopStream(localStreamRef.current);
    localStreamRef.current = null;
    localVideoTrackRef.current = null;
    localAudioTrackRef.current = null;
    peerNamesRef.current.clear();

    setLocalVideoTrack(null);
    setRemoteTiles([]);
    setIsMuted(false);
    setIsCameraOff(false);
    setIsReceiveOnly(false);
  }, []);

  const ensureRemoteTile = useCallback((userId: string, displayName?: string) => {
    const resolvedName = displayName || peerNamesRef.current.get(userId) || 'Participant';
    if (displayName) {
      peerNamesRef.current.set(userId, displayName);
    }

    setRemoteTiles((prev) => {
      const existing = prev.find((t) => t.userId === userId);
      if (existing) {
        if (displayName && existing.displayName !== displayName) {
          return prev.map((t) => (t.userId === userId ? { ...t, displayName } : t));
        }
        return prev;
      }
      return [
        ...prev,
        {
          userId,
          displayName: resolvedName,
          videoTrack: null,
          audioTrack: null,
          videoProducerId: null,
          audioProducerId: null,
          connectionState: 'connecting',
        },
      ];
    });
  }, []);

  const consumeRemote = useCallback(
    async (evt: NewProducerEvent, sessionId: number) => {
      if (sessionId !== sessionIdRef.current) return;
      const device = deviceRef.current;
      const recvTransport = recvTransportRef.current;
      const socket = socketRef.current;
      if (!device || !recvTransport || !socket) return;

      // Skip duplicates for the same producerId.
      for (const entry of consumersRef.current.values()) {
        if (entry.consumer.producerId === evt.producerId) return;
      }

      ensureRemoteTile(evt.userId);

      try {
        const consumer = await consumeProducer(device, recvTransport, socket, evt.producerId);
        if (sessionId !== sessionIdRef.current) {
          consumer.close();
          return;
        }

        consumersRef.current.set(consumer.id, { consumer, userId: evt.userId });

        setRemoteTiles((prev) => {
          const exists = prev.some((t) => t.userId === evt.userId);
          const base = exists
            ? prev
            : [
                ...prev,
                {
                  userId: evt.userId,
                  displayName: peerNamesRef.current.get(evt.userId) || 'Participant',
                  videoTrack: null,
                  audioTrack: null,
                  videoProducerId: null,
                  audioProducerId: null,
                  connectionState: 'connected' as const,
                },
              ];

          return base.map((tile) => {
            if (tile.userId !== evt.userId) return tile;
            if (evt.kind === 'video') {
              return {
                ...tile,
                videoTrack: consumer.track,
                videoProducerId: evt.producerId,
                connectionState: 'connected',
              };
            }
            return {
              ...tile,
              audioTrack: consumer.track,
              audioProducerId: evt.producerId,
              connectionState: 'connected',
            };
          });
        });
      } catch (err) {
        if (sessionId !== sessionIdRef.current) return;
        const msg = err instanceof Error ? err.message : 'Failed to consume remote stream';
        setError(`Remote media error: ${msg}`);
      }
    },
    [ensureRemoteTile],
  );

  const removeRemoteProducer = useCallback((producerId: string) => {
    for (const [consumerId, entry] of consumersRef.current.entries()) {
      if (entry.consumer.producerId === producerId) {
        entry.consumer.close();
        consumersRef.current.delete(consumerId);
      }
    }

    setRemoteTiles((prev) =>
      prev.map((tile) => {
        if (tile.videoProducerId === producerId) {
          return { ...tile, videoTrack: null, videoProducerId: null };
        }
        if (tile.audioProducerId === producerId) {
          return { ...tile, audioTrack: null, audioProducerId: null };
        }
        return tile;
      }),
    );
  }, []);

  const removeRemotePeer = useCallback((userId: string) => {
    for (const [consumerId, entry] of consumersRef.current.entries()) {
      if (entry.userId === userId) {
        entry.consumer.close();
        consumersRef.current.delete(consumerId);
      }
    }
    peerNamesRef.current.delete(userId);
    setRemoteTiles((prev) => prev.filter((t) => t.userId !== userId));
  }, []);

  const joinRoom = useCallback(
    async ({ displayName, roomId }: { displayName: string; roomId: string }) => {
      const sessionId = ++sessionIdRef.current;
      cleanupResources(false);
      setError(null);
      setPermissionNotice(null);
      setStatus('joining');

      try {
        // 1. Obtain JWT from signaling server
        const tokenRes = await fetch(`${API_URL}/auth/token`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ displayName, roomId }),
        });

        const tokenBody = (await tokenRes.json()) as AuthTokenResponse & { error?: string };
        if (!tokenRes.ok || !tokenBody.token) {
          throw new Error(tokenBody.error || `Failed to obtain token (HTTP ${tokenRes.status})`);
        }

        if (sessionId !== sessionIdRef.current) return;
        setLocalUser(tokenBody.user);

        // 2. Connect Socket.IO with JWT
        const socket = createSignalingSocket(tokenBody.token, roomId);
        socketRef.current = socket;

        socket.on('error', (evt) => {
          setError(`${evt.error}: ${evt.message}`);
        });

        socket.on('peer-joined', ({ user }) => {
          ensureRemoteTile(user.userId, user.displayName);
        });

        socket.on('peer-left', ({ userId }) => {
          removeRemotePeer(userId);
        });

        socket.on('new-producer', (evt) => {
          void consumeRemote(evt, sessionId);
        });

        socket.on('producer-closed', ({ producerId }) => {
          removeRemoteProducer(producerId);
        });

        await waitForSocketConnect(socket);
        if (sessionId !== sessionIdRef.current) {
          socket.disconnect();
          return;
        }

        // 3. Join room and read router rtpCapabilities from the join ack
        const joinRes = await emitWithAck<JoinResponse>(socket, 'join', { roomId });
        if ('error' in joinRes) {
          throw new Error(joinRes.message || joinRes.error);
        }
        if (!joinRes.rtpCapabilities) {
          throw new Error('Server did not return router RTP capabilities on join');
        }

        for (const peer of joinRes.peers) {
          ensureRemoteTile(peer.userId, peer.displayName);
        }

        // 4. Load mediasoup Device from join ack capabilities
        const device = await createDevice(joinRes.rtpCapabilities);
        if (sessionId !== sessionIdRef.current) return;
        deviceRef.current = device;

        // 5. Create send & recv transports
        const [sendTransport, recvTransport] = await Promise.all([
          createSendTransport(device, socket),
          createRecvTransport(device, socket),
        ]);
        if (sessionId !== sessionIdRef.current) {
          sendTransport.close();
          recvTransport.close();
          return;
        }
        sendTransportRef.current = sendTransport;
        recvTransportRef.current = recvTransport;

        // 6. Request local camera + mic (gracefully continue receive-only if denied)
        const media = await requestLocalMedia();
        if (sessionId !== sessionIdRef.current) {
          if (media.ok) stopStream(media.stream);
          return;
        }

        if (!media.ok) {
          setIsReceiveOnly(true);
          setIsCameraOff(true);
          setIsMuted(true);
          setPermissionNotice(media.message);
        } else {
          localStreamRef.current = media.stream;
          localVideoTrackRef.current = media.videoTrack;
          localAudioTrackRef.current = media.audioTrack;
          setLocalVideoTrack(media.videoTrack);

          if (media.videoTrack) {
            const videoProducer = await produceTrack(sendTransport, media.videoTrack);
            producersRef.current.set(videoProducer.id, videoProducer);
          } else {
            setIsCameraOff(true);
          }

          if (media.audioTrack) {
            const audioProducer = await produceTrack(sendTransport, media.audioTrack);
            producersRef.current.set(audioProducer.id, audioProducer);
          } else {
            setIsMuted(true);
          }
        }

        // 7. Consume producers already active in the room
        const existingProducers = joinRes.existingProducers ?? [];
        for (const prod of existingProducers) {
          await consumeRemote(prod, sessionId);
        }

        setStatus('in-call');
      } catch (err) {
        if (sessionId !== sessionIdRef.current) return;
        cleanupResources(false);
        const msg = err instanceof Error ? err.message : 'Unable to join room';
        setError(msg);
        setStatus('error');
      }
    },
    [cleanupResources, consumeRemote, ensureRemoteTile, removeRemotePeer, removeRemoteProducer],
  );

  const leaveRoom = useCallback(async () => {
    sessionIdRef.current += 1;
    cleanupResources(true);
    setLocalUser(null);
    setPermissionNotice(null);
    setError(null);
    setStatus('idle');
  }, [cleanupResources]);

  const toggleMute = useCallback(() => {
    const audioTrack = localAudioTrackRef.current;
    if (!audioTrack) return;
    const nextMuted = audioTrack.enabled;
    audioTrack.enabled = !nextMuted;
    setIsMuted(nextMuted);
  }, []);

  const toggleCamera = useCallback(() => {
    const videoTrack = localVideoTrackRef.current;
    if (!videoTrack) return;
    const nextOff = videoTrack.enabled;
    videoTrack.enabled = !nextOff;
    setIsCameraOff(nextOff);
  }, []);

  const clearError = useCallback(() => {
    setError(null);
    if (status === 'error') {
      setStatus('idle');
    }
  }, [status]);

  useEffect(() => {
    return () => {
      sessionIdRef.current += 1;
      cleanupResources(true);
    };
  }, [cleanupResources]);

  return {
    status,
    localUser,
    localVideoTrack,
    isMuted,
    isCameraOff,
    isReceiveOnly,
    permissionNotice,
    error,
    remoteTiles,
    joinRoom,
    leaveRoom,
    toggleMute,
    toggleCamera,
    clearError,
  };
}
