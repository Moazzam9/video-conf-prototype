# Failure & Scale Review

## Q1. What happens when a participant's downlink drops from 3 Mbps to 300 kbps mid-call?

`AdaptationController` ([adaptation.ts](../sfu/src/adaptation.ts)) runs a per-peer `setInterval` loop every `2000 ms` (`BWE_SAMPLE_INTERVAL_MS` in [constants.ts](../shared/src/constants.ts)). On each tick, it skips paused or manually overridden video consumers and calls `sampleConsumerBwe()`. Because `consumer.getStats()` in `mediasoup@3.19.3` did not expose `availableIncomingBitrate` or `availableOutgoingBitrate`, the controller falls back to `transport.getStats()` → `availableOutgoingBitrate` on the receiving `WebRtcTransport` (`D-014`).

At `300 kbps` (below `BWE_THRESHOLDS_BPS.MID = 600_000`), `computeDesiredLayer(300_000)` returns `0`. Because downward transitions have no delay, the server immediately calls `consumer.setPreferredLayers({ spatialLayer: 0, temporalLayer: undefined })` (180p), logs `[adaptation] consumer=<id> layer <from>→0 reason=bwe 300 kbps < 600 kbps`, and emits an `adaptation` event to that peer's socket ([socket.ts](../signaling/src/socket.ts)). Switching *up* requires BWE to stay above the next threshold (`600 kbps` for 360p, `2.0 Mbps` for 720p) for **two consecutive 2-second ticks** (`UPGRADE_CONFIRM_TICKS = 2`).

On the client ([useRoom.ts](../web/src/hooks/useRoom.ts)), receiving `adaptation` logs `[client][adaptation] layer changed <from> → <to> reason=<reason>` and flashes `AdaptationBadge` ([AdaptationBadge.tsx](../web/src/components/AdaptationBadge.tsx)) for `3 s`. `StatsPanel` ([StatsPanel.tsx](../web/src/components/StatsPanel.tsx)) updates every `2 s` with layer, resolution, bitrate, BWE, packet loss %, jitter buffer delay, and RTT.

**Verified vs. not verified:**
- **Verified automatically (T9 soak):** During the 5-minute 3-peer run (`soak-room-t9`, `0` errors, RTT `1–10 ms`), BWE drove live transitions between `high (720p)` (`960x540` / `1280x720`, `bwe 4447–5400 kbps`) and `medium (360p)` (`480x270`, `bwe 1729–1939 kbps`).
- **Verified by unit test:** `verify-hysteresis.mjs` validated threshold boundaries, immediate downgrade (`2→0`), no upgrade after 1 tick, no upward thrash under oscillation, and upgrade after 2 consecutive ticks.
- **Verified via manual toggle:** Clicking **Simulate low bandwidth** triggers `set-preferred-layers { spatialLayer: 0 }`, drops tiles to `320x180`, and flashes the badge/logs; **Restore auto quality** calls `set-auto-layers`.
- **NOT verified:** Real OS-level `300 kbps` shaping (`tc netem` / `clumsy` / Network Link Conditioner) was deferred because `clumsy` is not installed locally. The manual toggle and hysteresis test exercise the same layer-switching pipeline, but OS-level shaping is still needed to confirm `transport.availableOutgoingBitrate` drops cleanly under packet loss/rate caps.

## Q2. How would you extend this design for 100 concurrent rooms × 10 participants (1,000 total)?

The first bottleneck depends on which layer hits its ceiling first:
- **Signaling (fix first):** A single Node process with in-memory `RoomRegistry` (`Map<roomId, Set<socketId>>` in [rooms.ts](../signaling/src/rooms.ts)) is a single point of failure and cannot scale horizontally. Fix this first because it is cheap, unlocks zero-downtime deploys, and mitigates `D-017` — today, a signaling restart forces every client to click **Leave** and rejoin manually because room state and transports vanish. Mitigate with horizontal signaling replicas behind a load balancer, `@socket.io/redis-adapter`, sticky sessions, Redis-backed room metadata, and either graceful drain or automatic client rejoin + renegotiation on reconnect.
- **Media plane (next bottleneck):** One in-process `mediasoup` worker ([worker.ts](../sfu/src/worker.ts)) cannot handle 1,000 users. Naive full-HD egress would be `1000 × 9 × 2.0 Mbps = 18 Gbps`; with our simulcast + selective-forwarding profile (`32 Mbps` egress per 10-person room in [ARCHITECTURE_MEMO.md](./ARCHITECTURE_MEMO.md)), aggregate egress is **`3.2 Gbps`**. Split `@video-conf/sfu` out behind `SfuBridge` (`D-012`), run one worker per CPU core across regional media nodes, place rooms via consistent hashing, autoscale worker pools, and add `pipeToRouter` cascading only if a single room spans nodes.
- **TURN plane:** Relay load scales with symmetric-NAT failure rate. Mitigate with a horizontally scaled `coturn` cluster (or Metered quotas), per-user rate limits, and `turns:` over TLS.

## Q3. One security vulnerability avoided, and one not yet avoided

- **Avoided — static long-term TURN credentials in the client bundle:**
  *Attack vector:* An attacker inspecting the public JS bundle extracts static TURN credentials and relays arbitrary traffic through your account (credential abuse / TURN billing amplification).
  *How avoided:* `TURN_API_KEY` stays strictly in server-side `.env`. Authenticated clients fetch normalized credentials via `GET /turn-credentials` ([turn.ts](../signaling/src/turn.ts)), which proxies Metered's REST API server-side (`D-009`). Stage 7 checks returned `WEB_DIST_KEYNAME_MATCHES=0`, `WEB_SRC_KEYNAME_MATCHES=0`, and `WEB_DIST_VALUE_MATCHES=0` for `TURN_API_KEY`, `TURN_REST_URL`, `JWT_SECRET`, and `TURN_CREDENTIAL`.

- **Not avoided yet — SFU terminates DTLS-SRTP (no E2EE):**
  *Attack vector:* A compromised host, malicious insider, or breached SFU server can inspect decrypted audio/video for every active room.
  *Mitigation & trade-off:* Client-side E2EE via WebRTC Encoded Transform / Insertable Streams (`SFrame`) with out-of-band key exchange (e.g., MLS). It eliminates server-side transcoding/recording/MCU options and adds significant key-distribution complexity; encrypting full RTP payloads also breaks SFU simulcast switching unless frame-level headers stay readable (otherwise clients fall back to mesh-like upload costs or tighter room caps).
