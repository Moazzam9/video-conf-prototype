# Architecture Decision Memo: Video Conferencing Topology

**Status:** Accepted  
**Date:** 2026-12-26  
**Decision:** SFU with simulcast + selective forwarding (mediasoup)

---

## 1. Context

The existing prototype is a naive full-mesh WebRTC peer-to-peer design where every participant sends media directly to every other participant. That works for small demos, but **v1 must support 10 participants in a room with a clear architectural path to 50+ participants** without a rewrite.

## 2. Assumptions

- **Base video stream:** 720p30 ≈ **2.0 Mbps** per stream (VP8/H.264).
- **Audio:** ≈ **50 kbps** per stream (Opus); omitted from the tables below for readability (adds ~0.45 Mbps/client at N=10 and ~2.45 Mbps/client at N=50 unmixed).
- **Simulcast layers:**
  - Low: **180p @ 0.15 Mbps** (`scaleResolutionDownBy: 4`, `maxBitrate: 150000`)
  - Mid: **360p @ 0.6 Mbps** (`scaleResolutionDownBy: 2`, `maxBitrate: 600000`)
  - High: **720p @ 2.0 Mbps** (`scaleResolutionDownBy: 1`, `maxBitrate: 2000000`)
  - Total simulcast upload per publishing client: `0.15 + 0.6 + 2.0 = 2.75 Mbps`.
- **Selective forwarding profile (tables below):** each client receives **1 active speaker at 720p** plus the remaining **`N − 2` participants as 180p thumbnails**. (The 360p mid layer is used for medium/pinned tiles in smaller grids; off-screen gallery pagination reduces download and egress further.)
- **Clients:** majority desktop on broadband connections.
- **Server network:** **1 Gbps NIC** unless otherwise noted.
- **Security:** **no end-to-end encryption (E2EE) requirement in v1** (hop-by-hop DTLS-SRTP is acceptable).

## 3. Bandwidth Math

All figures are video-only, assuming every participant publishes and receives simultaneously. Formulas are shown inline and independently verified by [verify-bandwidth-math.mjs](../scripts/verify-bandwidth-math.mjs).

### Room size N = 10

| Topology | Client upload | Client download | Server media egress |
| --- | --- | --- | --- |
| Mesh | `(10 − 1) × 2.0 = 18.0 Mbps` | `(10 − 1) × 2.0 = 18.0 Mbps` | `0 Mbps` (P2P media; signaling/TURN excluded) |
| SFU naive | `1 × 2.0 = 2.0 Mbps` | `(10 − 1) × 2.0 = 18.0 Mbps` | `10 × 9 × 2.0 = 180 Mbps` |
| SFU simulcast + selective forwarding | `0.15 + 0.6 + 2.0 = 2.75 Mbps` | `1 × 2.0 + 8 × 0.15 = 3.2 Mbps` | `10 × 3.2 = 32 Mbps` |
| MCU | `1 × 2.0 = 2.0 Mbps` | `1 × 2.0 = 2.0 Mbps` | `10 × 2.0 = 20 Mbps` |

### Room size N = 50

| Topology | Client upload | Client download | Server media egress |
| --- | --- | --- | --- |
| Mesh | `(50 − 1) × 2.0 = 98.0 Mbps` | `(50 − 1) × 2.0 = 98.0 Mbps` | `0 Mbps` (P2P media; signaling/TURN excluded) |
| SFU naive | `1 × 2.0 = 2.0 Mbps` | `(50 − 1) × 2.0 = 98.0 Mbps` | `50 × 49 × 2.0 = 4,900 Mbps (4.9 Gbps)` |
| SFU simulcast + selective forwarding | `0.15 + 0.6 + 2.0 = 2.75 Mbps` | `1 × 2.0 + 48 × 0.15 = 9.2 Mbps` | `50 × 9.2 = 460 Mbps` |
| MCU | `1 × 2.0 = 2.0 Mbps` | `1 × 2.0 = 2.0 Mbps` | `50 × 2.0 = 100 Mbps` |

> **Key nuance:** **SFU naive does NOT reduce client download compared to Mesh.** In both Mesh and SFU naive, a receiving client still pulls all `N − 1` full-resolution streams (`18.0 Mbps` at N=10, `98.0 Mbps` at N=50). Introducing a naive SFU only fixes **client upload** (`18 → 2.0 Mbps` at N=10; `98 → 2.0 Mbps` at N=50). **The download win (and the 90.6% server egress reduction at N=50) comes entirely from simulcast + selective forwarding** — trading a modest `+37.5%` upload overhead (`2.0 → 2.75 Mbps`) to drop download from `18.0 → 3.2 Mbps` (`−82.2%`) at N=10 and from `98.0 → 9.2 Mbps` (`−90.6%`) at N=50.

*Gallery pagination note:* If a 50-person UI renders only 1 active speaker plus 12 visible tiles (pausing off-screen consumers), client download drops to `1 × 2.0 + 12 × 0.15 = 3.8 Mbps` and server egress drops to `50 × 3.8 = 190 Mbps`.

## 4. Scalability Bottleneck (10 → 50)

| Topology | First bottleneck at N = 50 | Justification | Secondary bottlenecks |
| --- | --- | --- | --- |
| **Mesh** | **Client uplink (~98 Mbps)** | Typical residential broadband uplink (10–40 Mbps) saturates well before N=10 (`18 Mbps`), and fails outright by N=50 (`98 Mbps`). | Client downlink (~98 Mbps), client CPU/encoder heat from 49× DTLS/ICE/encode pipelines, TURN relay cost under symmetric NAT. |
| **SFU naive** | **Client downlink (~98 Mbps) AND server egress (~4.9 Gbps)** | A 1 Gbps server NIC saturates around N≈23 (`23 × 22 × 2 ≈ 1,012 Mbps`), and client downlinks saturate near 98 Mbps with 49 simultaneous 720p decoders. | Client CPU/GPU decoding 49 HD streams, memory/socket buffers on the SFU. |
| **SFU simulcast + selective forwarding** | **Server egress (~460 Mbps)** | Fits within a single 1 Gbps NIC at N=50 (with headroom for ingress `50 × 2.75 = 137.5 Mbps` and audio), but egress grows linearly/quadratically without pagination and drives scaling to multi-worker/cascaded SFUs past ~80–100 viewers. | Single-worker CPU for RTP/RTCP forwarding & congestion control, client downlink (`9.2 Mbps` unpaginated), UDP port range exhaustion. |
| **MCU** | **Server CPU** | Decoding 50 incoming 720p streams and compositing/re-encoding output (up to 50 distinct mixes if excluding self-view) requires heavy CPU/GPU transcoding farms — orders of magnitude costlier per room than packet forwarding. | Transcoding latency, per-room hosting cost, loss of client-side layout flexibility, inability to do true E2EE. |

## 5. Recommendation

**Adopt an SFU with simulcast + selective forwarding.**

Why this is the right architecture for v1 and beyond:

1. **Upload reduction:** Every client uploads one simulcast bundle (`2.75 Mbps`) regardless of room size, eliminating the `O(N)` uplink wall of Mesh.
2. **Download reduction via simulcast:** Clients pull only the resolution each tile needs (`3.2 Mbps` at N=10, `9.2 Mbps` at N=50 unpaginated) instead of `N − 1` full HD streams.
3. **Clear path to 50+:** A single room fits comfortably on a 1 Gbps NIC at N=50 (`460 Mbps` egress, `137.5 Mbps` ingress), and gallery pagination pushes headroom even further before multi-router/cascaded SFU scaling is needed.
4. **Server-side control:** Centralizes bandwidth adaptation, active-speaker prioritization, preferred-layer selection, and pause/resume of off-screen consumers.
5. **SFU-topology privacy:** Peers connect only to the SFU rather than exchanging peer-to-peer IP addresses directly with every other participant in the room.
6. **Operational scaling:** Forwarding encrypted RTP packets uses far less CPU and memory than MCU transcoding, keeping compute cost and latency low while preserving room-level horizontal sharding.

### Assumptions That Would Change This Recommendation

- **Rooms always ≤ 4 participants and zero server budget → Mesh:** Full mesh (`3 × 2.0 = 6 Mbps` up/down) works reliably on broadband with near-zero infrastructure cost (signaling + optional STUN/TURN only).
- **All-mobile, heavily data-capped users → MCU or aggressive simulcast:** Sending `2.75 Mbps` continuously hurts uplink batteries and metered plans; an MCU reduces download to `2.0 Mbps` (or lower at 360p/480p), or aggressive simulcast caps/audio-only fallback lowers upload and download.
- **Hard E2EE requirement → SFU with Insertable Streams / SFrame (with added cost):** Standard DTLS-SRTP terminates at the SFU; true E2EE requires client-side frame encryption (additional key distribution, browser support constraints, no MCU option, reduced server-side visibility into media headers).
- **Zero server budget → Mesh or a managed SFU free tier:** Self-hosting mediasoup requires VM bandwidth/egress spend and public UDP port exposure; if zero ops budget is mandatory, fall back to mesh (small rooms) or a managed provider's free tier.

## 6. Prototype Scope

**In scope (will be built):**
- Single-worker `mediasoup` SFU (one router per room, separate send/receive `WebRtcTransport`s).
- Support for **3+ concurrent peers** in a room with dynamic join/leave.
- **Simulcast (180p / 360p / 720p)** with explicit client-facing **layer selection** (auto + manual override).
- **Visible media stats** (inbound/outbound bitrate, active spatial layer, RTT, packet loss).
- **Signaling separated from media** (Fastify + Socket.IO control plane; mediasoup media plane).
- **JWT auth** on socket handshake and HTTP endpoints (`{ userId, displayName, roomId, role, exp }`).
- **TURN HMAC credentials** served via authenticated `GET /turn-credentials` (600s TTL; no secrets in client bundle).
- **ICE transport policy toggle** (`all` vs `relay`) to test and demonstrate TURN fallback and IP privacy.

**Deliberately NOT built:**
- End-to-end encryption (E2EE / Insertable Streams).
- 100-room / multi-node horizontal clustering & cascading.
- Server-side recording or egress compositing.
- Full user authentication UI, account persistence, or SSO.

## 7. What mediasoup Abstracts (and Why Chosen)

**What mediasoup provides:**
- ICE and DTLS transport management (consent checks, ICE-Lite server handling, candidate nomination).
- RTP/SRTP packet routing between producers and consumers without transcoding.
- Simulcast (and SVC) layer management and consumer preferred-layer switching.
- Congestion control and bandwidth estimation (`transport-cc` BWE).
- Codec capability negotiation (avoiding fragile hand-rolled SDP munging on the server).
- RTCP feedback handling (PLI/FIR keyframes, NACK retransmissions, REMB/TWCC).
- Network candidate and port-range multiplexing per worker.

**What mediasoup does NOT provide:**
- Signaling protocol or transport (WebSocket/Socket.IO message framing).
- Room state, participant lifecycle, or active-speaker UI policy.
- Authentication, authorization, or rate limiting.
- Browser UI components or layout engine.
- Deployment orchestration, TLS termination, or multi-region routing.
- STUN/TURN server hosting or credential minting.

**Why chosen for this prototype:** mediasoup gives fine-grained, low-level SFU control in Node.js/TypeScript with a mature `mediasoup-client` SDK, zero magic hidden behind a SaaS dashboard, and direct observability into transports, producers, consumers, simulcast layers, and `getStats()` metrics — ideal for demonstrating architectural understanding of signaling vs. media separation.

**Production path:** For a small team prioritizing time-to-market, migrate the media plane behind a **managed SFU** (e.g., LiveKit Cloud, Daily, Cloudflare Calls) while keeping the signaling/auth boundaries cleanly separated. If full infrastructure ownership, custom routing, or egress cost optimization is required at scale, evolve into a **multi-worker mediasoup cluster** (one worker per CPU core, room-to-node sharding, `pipeToRouter` cascading across nodes, Redis-backed signaling state, and autoscaled TURN/coturn fleet).
