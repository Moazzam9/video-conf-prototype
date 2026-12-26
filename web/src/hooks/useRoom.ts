import { useCallback, useEffect, useRef, useState } from 'react';
import type { Device, types as mediasoupTypes } from 'mediasoup-client';
import {
  BWE_SAMPLE_INTERVAL_MS,
  type AdaptationEvent,
  type AuthTokenResponse,
  type JoinResponse,
  type NewProducerEvent,
  type TurnCredentials,
  type User,
} from '@video-conf/shared';
import type { AdaptationNotice } from '../components/AdaptationBadge';
import type { LayerLabel, PeerStats } from '../components/StatsPanel';
import { requestLocalMedia, stopStream } from '../lib/media';
import { API_URL, createSignalingSocket, emitWithAck, type SignalingSocket } from '../lib/socket';
import { collectLatencyStats } from '../lib/stats';
import {
  consumeProducer,
  createDevice,
  createRecvTransport,
  createSendTransport,
  produceTrack,
  setAutoLayersMode,
  setConsumerPreferredLayers,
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
  isLowBandwidthSimulated: boolean;
  isReconnecting: boolean;
  reconnectNotice: string | null;
  iceTransportPolicy: RTCIceTransportPolicy;
  permissionNotice: string | null;
  error: string | null;
  remoteTiles: RemoteTile[];
  peerStats: Record<string, PeerStats>;
  latestAdaptation: AdaptationNotice | null;
  joinRoom: (input: {
    displayName: string;
    roomId: string;
    iceTransportPolicy?: RTCIceTransportPolicy;
  }) => Promise<void>;
  leaveRoom: () => Promise<void>;
  toggleMute: () => void;
  toggleCamera: () => void;
  toggleLowBandwidth: () => Promise<void>;
  clearError: () => void;
}

interface PreviousSample {
  bytesReceived: number;
  packetsReceived: number;
  packetsLost: number;
  timestampMs: number;
}

function layerIndexToUiLabel(layer: number): LayerLabel {
  if (layer <= 0) return 'low';
  if (layer === 1) return 'medium';
  return 'high';
}

function layerIndexToResLabel(layer: number): string {
  if (layer <= 0) return '180p';
  if (layer === 1) return '360p';
  return '720p';
}

function layerFromHeight(height: number): { layer: LayerLabel; resolutionLabel: string } {
  if (height <= 0) return { layer: 'unknown', resolutionLabel: '—' };
  if (height <= 240) return { layer: 'low', resolutionLabel: '180p' };
  if (height <= 480) return { layer: 'medium', resolutionLabel: '360p' };
  return { layer: 'high', resolutionLabel: '720p' };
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
  const [isLowBandwidthSimulated, setIsLowBandwidthSimulated] = useState(false);
  const [isReconnecting, setIsReconnecting] = useState(false);
  const [reconnectNotice, setReconnectNotice] = useState<string | null>(null);
  const [iceTransportPolicy, setIceTransportPolicy] = useState<RTCIceTransportPolicy>('all');
  const [permissionNotice, setPermissionNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [remoteTiles, setRemoteTiles] = useState<RemoteTile[]>([]);
  const [peerStats, setPeerStats] = useState<Record<string, PeerStats>>({});
  const [latestAdaptation, setLatestAdaptation] = useState<AdaptationNotice | null>(null);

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
  const prevSamplesRef = useRef<Map<string, PreviousSample>>(new Map());
  const consumerLayerRef = useRef<Map<string, number>>(new Map());
  const consumerBweRef = useRef<Map<string, number>>(new Map());
  const adaptationTimerRef = useRef<number | null>(null);
  const adaptationSeqRef = useRef(0);
  const sessionIdRef = useRef(0);

  const clearAdaptationNoticeTimer = useCallback(() => {
    if (adaptationTimerRef.current !== null) {
      window.clearTimeout(adaptationTimerRef.current);
      adaptationTimerRef.current = null;
    }
  }, []);

  const cleanupResources = useCallback(
    (emitLeave: boolean) => {
      clearAdaptationNoticeTimer();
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
      prevSamplesRef.current.clear();
      consumerLayerRef.current.clear();
      consumerBweRef.current.clear();

      setLocalVideoTrack(null);
      setRemoteTiles([]);
      setPeerStats({});
      setLatestAdaptation(null);
      setIsMuted(false);
      setIsCameraOff(false);
      setIsReceiveOnly(false);
      setIsLowBandwidthSimulated(false);
      setIsReconnecting(false);
      setReconnectNotice(null);
    },
    [clearAdaptationNoticeTimer],
  );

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

  const handleAdaptationEvent = useCallback(
    (evt: AdaptationEvent) => {
      const fromLabel = layerIndexToResLabel(evt.fromLayer);
      const toLabel = layerIndexToResLabel(evt.toLayer);
      consumerLayerRef.current.set(evt.consumerId, evt.toLayer);
      if (typeof evt.bweBps === 'number' && Number.isFinite(evt.bweBps)) {
        consumerBweRef.current.set(evt.consumerId, evt.bweBps);
      }

      console.info(
        `[client][adaptation] layer changed ${fromLabel} → ${toLabel} reason=${evt.reason}`,
      );

      clearAdaptationNoticeTimer();
      const seq = ++adaptationSeqRef.current;
      setLatestAdaptation({ id: seq, fromLabel, toLabel, reason: evt.reason });
      adaptationTimerRef.current = window.setTimeout(() => {
        setLatestAdaptation((curr) => (curr?.id === seq ? null : curr));
        adaptationTimerRef.current = null;
      }, 3000);
    },
    [clearAdaptationNoticeTimer],
  );

  const consumeRemote = useCallback(
    async (evt: NewProducerEvent, sessionId: number) => {
      if (sessionId !== sessionIdRef.current) return;
      const device = deviceRef.current;
      const recvTransport = recvTransportRef.current;
      const socket = socketRef.current;
      if (!device || !recvTransport || !socket) return;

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
        prevSamplesRef.current.delete(consumerId);
        consumerLayerRef.current.delete(consumerId);
        consumerBweRef.current.delete(consumerId);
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
        prevSamplesRef.current.delete(consumerId);
        consumerLayerRef.current.delete(consumerId);
        consumerBweRef.current.delete(consumerId);
      }
    }
    peerNamesRef.current.delete(userId);
    setRemoteTiles((prev) => prev.filter((t) => t.userId !== userId));
    setPeerStats((prev) => {
      const next = { ...prev };
      delete next[userId];
      return next;
    });
  }, []);

  // Poll WebRTC stats every 2 seconds for all active remote video consumers.
  useEffect(() => {
    if (status !== 'in-call') return;

    let cancelled = false;

    const pollStats = async () => {
      const recvTransport = recvTransportRef.current;
      let rttMs: number | null = null;
      let transportBweBps: number | null = null;

      if (recvTransport && !recvTransport.closed) {
        try {
          const transportReport = await recvTransport.getStats();
          transportReport.forEach((raw) => {
            const stat = raw as Record<string, unknown>;
            if (stat.type === 'candidate-pair') {
              const nominated = stat.nominated === true;
              const selected = stat.selected === true;
              const state = stat.state;
              if (nominated || selected || state === 'succeeded') {
                if (typeof stat.currentRoundTripTime === 'number') {
                  rttMs = stat.currentRoundTripTime * 1000;
                }
                if (
                  typeof stat.availableIncomingBitrate === 'number' &&
                  stat.availableIncomingBitrate > 0
                ) {
                  transportBweBps = stat.availableIncomingBitrate;
                }
              }
            }
          });
        } catch {
          // Transport may have closed mid-poll.
        }
      }

      const nextStats: Record<string, PeerStats> = {};

      for (const [consumerId, entry] of consumersRef.current.entries()) {
        if (entry.consumer.closed || entry.consumer.kind !== 'video') continue;

        try {
          const [report, latency] = await Promise.all([
            entry.consumer.getStats(),
            collectLatencyStats(entry.consumer, recvTransport),
          ]);
          let bytesReceived = 0;
          let packetsReceived = 0;
          let packetsLost = 0;
          let frameWidth = 0;
          let frameHeight = 0;
          let timestampMs = Date.now();
          let foundInbound = false;

          report.forEach((raw) => {
            const stat = raw as Record<string, unknown>;
            if (stat.type === 'inbound-rtp' && stat.kind === 'video') {
              foundInbound = true;
              if (typeof stat.bytesReceived === 'number') bytesReceived = stat.bytesReceived;
              if (typeof stat.packetsReceived === 'number') packetsReceived = stat.packetsReceived;
              if (typeof stat.packetsLost === 'number') packetsLost = Math.max(0, stat.packetsLost);
              if (typeof stat.frameWidth === 'number') frameWidth = stat.frameWidth;
              if (typeof stat.frameHeight === 'number') frameHeight = stat.frameHeight;
              if (typeof stat.timestamp === 'number') timestampMs = stat.timestamp;
            }
          });

          if (!foundInbound) continue;

          const prev = prevSamplesRef.current.get(consumerId);
          let bitrateKbps: number | null = null;
          let packetLossPct: number | null = null;

          if (prev && timestampMs > prev.timestampMs) {
            const dtSec = (timestampMs - prev.timestampMs) / 1000;
            const dBytes = Math.max(0, bytesReceived - prev.bytesReceived);
            bitrateKbps = Math.round((dBytes * 8) / dtSec / 1000);

            const dRecv = Math.max(0, packetsReceived - prev.packetsReceived);
            const dLost = Math.max(0, packetsLost - prev.packetsLost);
            const dTotal = dRecv + dLost;
            packetLossPct = dTotal > 0 ? (dLost / dTotal) * 100 : 0;
          } else {
            const total = packetsReceived + packetsLost;
            packetLossPct = total > 0 ? (packetsLost / total) * 100 : 0;
          }

          prevSamplesRef.current.set(consumerId, {
            bytesReceived,
            packetsReceived,
            packetsLost,
            timestampMs,
          });

          const trackSettings = entry.consumer.track.getSettings();
          const width = frameWidth || trackSettings.width || 0;
          const height = frameHeight || trackSettings.height || 0;
          const resolution = width > 0 && height > 0 ? `${width}x${height}` : '—';

          const serverLayer = consumerLayerRef.current.get(consumerId);
          const inferred = layerFromHeight(height);
          const layer: LayerLabel =
            serverLayer !== undefined ? layerIndexToUiLabel(serverLayer) : inferred.layer;
          const resolutionLabel =
            serverLayer !== undefined ? layerIndexToResLabel(serverLayer) : inferred.resolutionLabel;

          const serverBwe = consumerBweRef.current.get(consumerId);
          const bweBps = serverBwe ?? latency.availableIncomingBitrate ?? transportBweBps;
          const bweKbps = bweBps !== null ? Math.round(bweBps / 1000) : null;

          nextStats[entry.userId] = {
            userId: entry.userId,
            displayName: peerNamesRef.current.get(entry.userId) || 'Participant',
            layer,
            resolutionLabel,
            resolution,
            bitrateKbps,
            bweKbps,
            packetLossPct,
            rttMs: latency.rttMs ?? rttMs,
            jitterBufferDelayMs: latency.jitterBufferDelayMs,
            framesPerSecond: latency.framesPerSecond,
            framesDropped: latency.framesDropped,
            hasSample: true,
          };
        } catch {
          // Ignore transient closed consumer errors.
        }
      }

      if (!cancelled) {
        setPeerStats(nextStats);
      }
    };

    void pollStats();
    const timer = window.setInterval(() => {
      void pollStats();
    }, BWE_SAMPLE_INTERVAL_MS);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [status]);

  const joinRoom = useCallback(
    async ({
      displayName,
      roomId,
      iceTransportPolicy: selectedPolicy = 'all',
    }: {
      displayName: string;
      roomId: string;
      iceTransportPolicy?: RTCIceTransportPolicy;
    }) => {
      const sessionId = ++sessionIdRef.current;
      cleanupResources(false);
      setError(null);
      setPermissionNotice(null);
      setIceTransportPolicy(selectedPolicy);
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

        // 1b. Fetch server-issued TURN credentials via authenticated GET /turn-credentials
        // when relay policy is requested. Never fall back silently if relay was requested.
        let iceServers: RTCIceServer[] | undefined;
        if (selectedPolicy === 'relay') {
          const turnRes = await fetch(`${API_URL}/turn-credentials`, {
            headers: { Authorization: `Bearer ${tokenBody.token}` },
          });
          if (!turnRes.ok) {
            throw new Error(
              `TURN credentials unavailable (HTTP ${turnRes.status}). Relay-only mode requires a reachable TURN server.`,
            );
          }
          const turnData = (await turnRes.json()) as TurnCredentials;
          iceServers = [
            {
              urls: turnData.urls,
              username: turnData.username,
              credential: turnData.credential,
            },
          ];
        }

        if (sessionId !== sessionIdRef.current) return;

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

        socket.on('adaptation', (evt) => {
          handleAdaptationEvent(evt);
        });

        socket.on('disconnect', (reason) => {
          if (sessionId !== sessionIdRef.current) return;
          if (reason === 'io client disconnect') return;
          setIsReconnecting(true);
          setReconnectNotice(
            'Connection to signaling server lost. Reconnecting…',
          );
        });

        socket.io.on('reconnect', () => {
          if (sessionId !== sessionIdRef.current) return;
          setIsReconnecting(false);
          setReconnectNotice(
            'Signaling reconnected, but server room state may have reset. Please click Leave and rejoin to re-establish media.',
          );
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

        // 5. Create send & recv transports with selected ICE transport policy
        const iceConfig = { iceServers, iceTransportPolicy: selectedPolicy };
        const [sendTransport, recvTransport] = await Promise.all([
          createSendTransport(device, socket, iceConfig),
          createRecvTransport(device, socket, iceConfig),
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
    [
      cleanupResources,
      consumeRemote,
      ensureRemoteTile,
      handleAdaptationEvent,
      removeRemotePeer,
      removeRemoteProducer,
    ],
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

  const toggleLowBandwidth = useCallback(async () => {
    const socket = socketRef.current;
    if (!socket || !socket.connected) return;

    const nextSimulated = !isLowBandwidthSimulated;
    try {
      if (nextSimulated) {
        const videoConsumers = Array.from(consumersRef.current.values()).filter(
          (entry) => entry.consumer.kind === 'video' && !entry.consumer.closed,
        );
        await Promise.all(
          videoConsumers.map((entry) => setConsumerPreferredLayers(socket, entry.consumer.id, 0)),
        );
        setIsLowBandwidthSimulated(true);
      } else {
        await setAutoLayersMode(socket);
        setIsLowBandwidthSimulated(false);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to toggle bandwidth simulation';
      setError(msg);
    }
  }, [isLowBandwidthSimulated]);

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
    isLowBandwidthSimulated,
    isReconnecting,
    reconnectNotice,
    iceTransportPolicy,
    permissionNotice,
    error,
    remoteTiles,
    peerStats,
    latestAdaptation,
    joinRoom,
    leaveRoom,
    toggleMute,
    toggleCamera,
    toggleLowBandwidth,
    clearError,
  };
}
