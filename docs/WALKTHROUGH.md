# 15-Minute Walkthrough Script

Read-aloud (or paraphraseable) script for recording a walkthrough of `video-conf-prototype`.

## Timing Table

| Time | Segment | What to say (summary) | What to show |
| --- | --- | --- | --- |
| 0:00–1:30 | Problem + recommendation | Mesh breaks at 10 participants; SFU recommended | [ARCHITECTURE_MEMO.md](./ARCHITECTURE_MEMO.md) bandwidth table |
| 1:30–3:00 | Bandwidth math | Mesh vs SFU naive vs SFU simulcast | Memo tables (`N=10` and `N=50`) |
| 3:00–5:00 | Architecture | Signaling plane vs media plane | [README.md](../README.md) diagram |
| 5:00–7:30 | Live demo | 3 tabs join, video, simulcast layers | Running app + server logs |
| 7:30–9:30 | Trigger adaptation | Manual toggle; layer drops; badge | App + `StatsPanel` + `AdaptationBadge` |
| 9:30–11:00 | Latency panel | `jitterBufferDelay` + RTT; why they matter | `StatsPanel` tooltips & caption |
| 11:00–12:30 | Security | JWT flow, TURN creds endpoint, ICE toggle | Code / `curl` / grep evidence |
| 12:30–14:00 | Failure and scale review | Downlink drop, 100 rooms, E2EE gap | [FAILURE_SCALE_REVIEW.md](./FAILURE_SCALE_REVIEW.md) |
| 14:00–15:00 | Known gaps + next steps | Deliberately omitted items; Node 22 + mediasoup 3.40 path | [DECISIONS.md](./DECISIONS.md) |

---

## Segment-by-Segment Script

### 0:00–1:30 — Problem + Recommendation
*Show: [ARCHITECTURE_MEMO.md](./ARCHITECTURE_MEMO.md) Context & Recommendation sections.*

> "We started with a naive full-mesh WebRTC prototype and a requirement to support 10 participants in a room today with a clean path to 50 or more. Full mesh breaks down fast because every client has to encode and upload a separate stream to every peer. My recommendation is unambiguous: **an SFU with simulcast and selective forwarding**, implemented here with `mediasoup`. That caps every client's upload at one simulcast bundle while giving the server full control over which resolution each viewer receives."

### 1:30–3:00 — Bandwidth Math
*Show: `N=10` and `N=50` tables in [ARCHITECTURE_MEMO.md](./ARCHITECTURE_MEMO.md).*

> "Let's look at the numbers assuming 720p30 is 2 Mbps and audio is omitted for clarity. At 10 participants, mesh pushes 18 Mbps up and 18 Mbps down per client — already over typical residential uplink. A naive SFU fixes upload down to 2 Mbps, **but notice the key nuance: a naive SFU does not reduce client download at all compared to mesh.** You still pull nine full 720p streams — 18 Mbps at 10 users, and 98 Mbps at 50 users, plus 4.9 Gbps of server egress.
>
> The download and egress win comes entirely from **simulcast plus selective forwarding**. By publishing three layers — 180p at 150 kbps, 360p at 600 kbps, and 720p at 2 Mbps — upload rises modestly to 2.75 Mbps, while a viewer receiving one active speaker in 720p and the rest as 180p thumbnails drops from 18 Mbps down to 3.2 Mbps at 10 users, and from 98 Mbps down to 9.2 Mbps at 50 users. Server egress at 50 users drops by 90.6 percent, from 4.9 Gbps down to 460 Mbps, fitting comfortably on a single 1-gigabit NIC."

### 3:00–5:00 — Architecture
*Show: ASCII diagram in [README.md](../README.md).*

> "The monorepo splits cleanly into four TypeScript strict workspaces: `shared` for typed protocol contracts, `signaling` for Fastify and Socket.IO, `sfu` for `mediasoup`, and `web` for the React 19 + Vite client.
>
> On the left is the **signaling plane**: Fastify serves health endpoints, `POST /auth/token`, and authenticated `GET /turn-credentials`; Socket.IO authenticates the handshake with JWT, tracks room membership in memory with a hard cap of 10, and relays media signaling events. On the right is the **media plane**: `mediasoup` runs in-process behind an `SfuBridge` interface (`D-012`), which keeps local dev and single-service deployment simple while preserving a clean seam if we split the SFU out later. We use one worker, one router per room, and separate send and receive `WebRtcTransport`s per peer."

### 5:00–7:30 — Live Demo
*Show: Three Chrome tabs joined to `demo-room`, Terminal 1 signaling logs.*

> "Here are three Chrome tabs launched with fake media devices joining the same room. Each tab requests a JWT from `POST /auth/token`, connects over Socket.IO, receives the router's `rtpCapabilities` and any `existingProducers` directly in the join ack, and builds its `mediasoup-client` device and send/receive transports.
>
> In the server logs, you can see each video producer is created as `type: "simulcast"` with three encodings: `scaleResolutionDownBy` 4, 2, and 1, capped at 150, 600, and 2,000 kbps. Let me toggle mute and camera-off — you immediately see the badges on the local tile. If I leave in one tab, its tile disappears from the other two in under two seconds; rejoining restores all three streams in under five seconds."

### 7:30–9:30 — Trigger Adaptation
*Show: Running app, `StatsPanel`, `AdaptationBadge`, browser console, server logs.*

> "In `sfu/src/adaptation.ts`, a per-peer loop samples downlink bandwidth every 2 seconds. One real finding during implementation: `consumer.getStats()` in `mediasoup@3.19.3` didn't expose `availableIncomingBitrate`, so we fall back to `transport.getStats()` `availableOutgoingBitrate` on the receiving transport — that's recorded in `D-014`.
>
> Downward switches happen immediately when BWE crosses below 2 Mbps or 600 kbps; upward switches require two consecutive 2-second ticks above the next threshold to prevent thrashing. For a deterministic demo, I'll click **Simulate low bandwidth** in the footer. That emits `set-preferred-layers` with `spatialLayer: 0` and disables auto mode for this peer. You see the `AdaptationBadge` flash for 3 seconds with the transition and reason, `StatsPanel` drops to `low (180p)`, and both server and browser logs print the adaptation reason. Clicking **Restore auto quality** emits `set-auto-layers` and hands control back to the BWE loop."

### 9:30–11:00 — Latency Panel
*Show: `StatsPanel` headers, tooltips, and caption line.*

> "Below the video grid, `StatsPanel` polls `getStats()` every 2 seconds using a pure, null-safe parser in `web/src/lib/stats.ts`. Alongside layer, resolution, bitrate, BWE, and packet loss, we display two latency proxies: **Jitter buffer delay** — calculated as `jitterBufferDelay / jitterBufferEmittedCount` from the inbound video RTP stream — and **RTT**, taken from the nominated ICE candidate pair.
>
> Jitter buffer delay measures how long frames wait to smooth out packet arrival variance; it literally trades latency for smooth playback. RTT drives interactivity and turn-taking. On localhost you'll see RTT around 1 to 10 ms and jitter buffer well under 100 ms. Remember these are proxies, not true glass-to-glass capture-to-render latency, which would require embedding synchronized timestamps into the media frames."

### 11:00–12:30 — Security
*Show: `JoinForm` ICE dropdown, `signaling/src/turn.ts`, Stage 7 grep output.*

> "Three security basics are enforced. First, signaling authentication: every Socket.IO handshake and `join` event verifies the JWT and rejects missing, invalid, expired, and wrong-room tokens with four distinct error codes — `unauthorized`, `invalid-token`, `token-expired`, and `wrong-room`.
>
> Second, TURN credentials: `TURN_API_KEY` stays strictly in server-side `.env`. Clients call authenticated `GET /turn-credentials`, and the backend proxies Metered's REST API, returning normalized ICE credentials with `Cache-Control: no-store`. Our grep checks on both `web/src` and `web/dist` returned zero matches for any secret name or value. In production, we'd upgrade this to per-user HMAC credentials with `coturn` `use-auth-secret` style expiry.
>
> Third, the ICE transport policy toggle defaults to `all` for lowest latency — noting that in an SFU, peers expose host/srflx IPs only to the SFU, not to each other. Switching to `relay` fetches TURN credentials first and forces `iceTransportPolicy: 'relay'` on both `RTCPeerConnection`s, failing loudly rather than silently downgrading privacy."

### 12:30–14:00 — Failure and Scale Review
*Show: [FAILURE_SCALE_REVIEW.md](./FAILURE_SCALE_REVIEW.md).*

> "I kept the failure and scale review tight and honest about what was and wasn't verified. On a 3 Mbps to 300 kbps drop, the adaptation loop drops immediately to 180p — we verified automatic `high ↔ medium` transitions during the 5-minute soak test, hysteresis boundaries via unit test, and the manual toggle, while explicitly noting OS-level `clumsy` / `tc netem` shaping is deferred.
>
> Scaling to 100 rooms of 10 users — 1,000 participants — I'd fix **signaling first**: in-memory room state is a single point of failure, and today a restart forces manual Leave and rejoin (`D-017`). Next is the media plane: 18 Gbps naive egress drops to 3.2 Gbps with simulcast and selective forwarding, handled by splitting `@video-conf/sfu` out behind `SfuBridge`, running one worker per core across regional nodes, and consistent-hash room placement. On security, we avoid static TURN credentials in the client, and we honestly flag that the SFU still terminates DTLS — no E2EE yet."

### 14:00–15:00 — Known Gaps + Next Steps
*Show: [DECISIONS.md](./DECISIONS.md) (`D-007`, `D-011`, `D-017`).*

> "To keep scope disciplined, we deliberately did not build E2EE, 100-room clustering, recording, or a full auth UI. We also verified the 10-participant room cap with 10 non-media sockets alongside a 4-tab media call (Option A) rather than claiming a single-laptop 10-camera stress test.
>
> For production next steps: upgrade from Node 20 and `mediasoup@3.19.3` to **Node 22 LTS and `mediasoup` 3.40+**, swap the open token endpoint for OIDC/OAuth with short-lived rotating tokens, move secrets into a managed vault, add rate limiting and audit logs, and test real packet shaping with `tc netem` or `clumsy`. Thanks for watching!"

---

## Quick Reference: Latency Metrics

The `StatsPanel` polls WebRTC `getStats()` every 2 seconds via [stats.ts](../web/src/lib/stats.ts) and displays two latency proxy metrics per remote peer:

### `jitterBufferDelayMs` (Jitter buffer)

- **Source:** `inbound-rtp` stat where `kind === 'video'` (not a `candidate-pair` field).
- **Formula:** `(jitterBufferDelay / jitterBufferEmittedCount) * 1000` (both cumulative; converted from seconds to milliseconds).
- **What it measures:** The average time decoded video frames sit inside the receiver's jitter buffer before playout. The jitter buffer absorbs packet arrival variance and reordering, **trading added latency for smooth playback**.
- **Why it matters:** High jitter buffer delay causes noticeable lag behind real-time speech/video and, if the buffer must expand rapidly under bursty loss, can produce choppy or garbled playback.
- **Target range:** **`< 100 ms`** under normal network conditions. **`> 150 ms`** indicates network instability, jitter, or packet reordering.

### `rttMs` (RTT)

- **Source:** `candidate-pair` stat where `nominated === true`.
- **Formula:** `currentRoundTripTime * 1000` (converted from seconds to milliseconds).
- **What it measures:** Round-trip network propagation time between the client and the SFU along the active ICE candidate pair — how long a packet takes to travel out and return.
- **Why it matters:** High RTT makes conversational turn-taking feel sluggish, causes users to talk over each other, and degrades feedback loop responsiveness (NACK retransmissions, PLI keyframes, congestion control).
- **Target range:**
  - **`< 150 ms`:** comfortable and natural for interactive calls
  - **`150–300 ms`:** noticeable delay in turn-taking
  - **`> 300 ms`:** feels laggy

### Target One-Way Latency & Proxy Limitations

Overall target **one-way glass-to-glass latency** for interactive video conferencing is **`< 150–200 ms`**.

Both `jitterBufferDelayMs` and `rttMs` are **proxies**, not true end-to-end capture→render latency: they exclude camera capture buffering, encoder/decoder processing time, OS audio/video pipelines, display refresh latency, and the other peer's uplink RTT (since SFU `candidate-pair` RTT only measures one client↔SFU leg). Measuring true end-to-end latency would require embedding a synchronized wall-clock timestamp (or visual barcode/timecode) into the media frame at capture and reading it back at render on the receiver — deliberately out of scope for this prototype.
