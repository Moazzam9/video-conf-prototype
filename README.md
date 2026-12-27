# video-conf-prototype

Browser-based video conferencing prototype built on a `mediasoup` Selective Forwarding Unit (SFU) with 3-layer simulcast, server-driven bandwidth adaptation, latency proxy instrumentation, and separated JWT-authenticated signaling.

This prototype evaluates full-mesh P2P against SFU and MCU topologies for a 10-participant room (with a scaling path to 50+) and implements a working proof-of-concept demonstrating why an **SFU with simulcast and selective forwarding** is the right choice. Signaling and media planes are cleanly separated behind a typed contract and a swappable `SfuBridge` interface, and all credentials stay strictly server-side.

## Task Deliverables

| Deliverable | Location |
| --- | --- |
| Architecture Decision Memo | [docs/ARCHITECTURE_MEMO.md](./docs/ARCHITECTURE_MEMO.md) |
| Working prototype | This repository — see [Run locally](#run-locally) |
| Failure & Scale Review | [docs/FAILURE_SCALE_REVIEW.md](./docs/FAILURE_SCALE_REVIEW.md) |

## Table of Contents

- [Task Deliverables](#task-deliverables)
- [What This Prototype Demonstrates](#what-this-prototype-demonstrates)
- [Architecture](#architecture)
- [Tech Stack](#tech-stack)
- [Project Structure](#project-structure)
- [Run Locally](#run-locally)
- [Testing & Verification](#testing--verification)
- [Security Summary](#security-summary)
- [Known Limitations](#known-limitations)
- [Docs Index](#docs-index)
- [Author](#author)

## What This Prototype Demonstrates

### A. Signaling Separation

- **What signaling does (`@video-conf/signaling`):** Issues and verifies HS256 JWTs (`POST /auth/token`), enforces room membership and the 10-participant cap (`ROOM_MAX_PARTICIPANTS = 10`) in memory, proxies TURN credential requests server-side (`GET /turn-credentials`), and relays Socket.IO WebRTC events (`join`, `leave`, `transport-create`, `connect-transport`, `produce`, `consume`, `resume`, `set-preferred-layers`, `set-auto-layers`).
- **What signaling does not do:** It does not route, decode, transcode, or inspect RTP/SRTP media packets, and it does not manage congestion control or simulcast switching.
- **Swappable boundary:** Protocol messages and event maps live in `@video-conf/shared` ([types.ts](./shared/src/types.ts), [constants.ts](./shared/src/constants.ts)). Signaling interacts with the media plane solely through the `SfuBridge` interface ([sfu/src/index.ts](./sfu/src/index.ts)), allowing `@video-conf/sfu` to be replaced with a remote process or managed SFU without rewriting signaling or client event contracts.

### B. Bandwidth Adaptation

Video producers publish **3 simulcast encodings** (VP8/VP9/H264 negotiated by `mediasoup`, `videoGoogleStartBitrate: 1000`):

| Layer | Resolution | `scaleResolutionDownBy` | `maxBitrate` |
| --- | --- | --- | --- |
| `low` (index `0`) | 180p | `4` | `150_000` bps (`0.15 Mbps`) |
| `mid` (index `1`) | 360p | `2` | `600_000` bps (`0.6 Mbps`) |
| `high` (index `2`) | 720p | `1` | `2_000_000` bps (`2.0 Mbps`) |

- **Server-side BWE loop (`AdaptationController` in [sfu/src/adaptation.ts](./sfu/src/adaptation.ts)):** Samples downlink bandwidth every `2000 ms` (`BWE_SAMPLE_INTERVAL_MS`), skipping paused or manually overridden video consumers. Reads `consumer.getStats()` first, falling back to `transport.getStats()` → `availableOutgoingBitrate` on the receiving `WebRtcTransport` (the usable TWCC/REMB source in `mediasoup@3.19.3`; see `D-014`).
- **Thresholds:** `< 600 kbps → layer 0 (180p)`, `< 2.0 Mbps → layer 1 (360p)`, `≥ 2.0 Mbps → layer 2 (720p)`.
- **Hysteresis:** Switches **down immediately** on crossing a threshold downward; switches **up only after 2 consecutive 2-second ticks** above the next threshold (`UPGRADE_CONFIRM_TICKS = 2`).
- **Visible feedback:**
  - `StatsPanel` updates every 2 s per remote peer (layer, resolution, bitrate, BWE, packet loss %, jitter buffer delay, RTT).
  - `AdaptationBadge` flashes for ~3 s on every transition (e.g., `Quality adapted: 720p → 360p (bwe 1388 kbps < 2000 kbps)`).
  - Manual footer toggle (**Simulate low bandwidth** / **Restore auto quality**) emits `set-preferred-layers` (`spatialLayer: 0`) and `set-auto-layers` for deterministic verification.
  - Structured logs print `[adaptation]` on the server and `[client][adaptation]` in the browser console with transition reasons and BWE estimates.

### C. Latency Instrumentation

`web/src/lib/stats.ts` provides a pure, null-safe parser (`parseLatencyStats` / `collectLatencyStats`) polled every 2 s and surfaced in `StatsPanel` with tooltips and a caption line:

| Metric | Source & Formula | What it measures | Target range |
| --- | --- | --- | --- |
| `jitterBufferDelayMs` | `inbound-rtp` (`kind === 'video'`): `(jitterBufferDelay / jitterBufferEmittedCount) * 1000` | Average time frames wait in the receiver smoothing buffer before playout; trades latency for smooth playback | `< 100 ms` normal; `> 150 ms` indicates instability/jitter |
| `rttMs` | Nominated `candidate-pair`: `currentRoundTripTime * 1000` | Round-trip network time on the client ↔ SFU leg; drives interactivity and turn-taking | `< 150 ms` comfortable; `150–300 ms` noticeable; `> 300 ms` laggy |

Overall target one-way latency is `< 150–200 ms`. Both metrics are **proxies** rather than true glass-to-glass capture→display latency (which would require synchronized embedded frame timestamps and is out of scope for this prototype).

### D. Security Baseline

- **Signaling authentication (JWT):** `POST /auth/token` signs HS256 JWTs (`{ userId, displayName, roomId, role, exp }`, default TTL `900 s`). Socket.IO handshake middleware and the `join` handler enforce four distinct rejection codes: `unauthorized`, `invalid-token`, `token-expired`, and `wrong-room`.
- **Server-side TURN credential issuance:** `TURN_API_KEY` stays strictly in server-side `.env`. Authenticated clients request `GET /turn-credentials` (`Authorization: Bearer <jwt>`, `Cache-Control: no-store`, TTL `600 s`), which proxies the Metered REST API server-side and returns normalized `{ urls, username, credential, ttl }` (or `503 turn-unavailable` on upstream failure).
- **ICE transport policy toggle (`all` | `relay`):** `JoinForm` defaults to `all` (lowest latency; in an SFU topology, host/srflx candidates are exposed only to the SFU, not to other peers) and supports `relay` (fetches TURN credentials first and forces `iceTransportPolicy: 'relay'` on both `RTCPeerConnection`s, failing loudly if TURN is unavailable).

## Architecture

```text
+-----------------------------------+       +-------------------------------------------+
|          Browser Client           |       |             Single Node Host              |
|         (@video-conf/web)         |       |  (@video-conf/signaling + @video-conf/sfu)|
|                                   |       |                                           |
|  React 19 + Vite + mediasoup-cli  |       |  SIGNALING PLANE (Control)                |
|  - JoinForm (JWT + ICE policy)    |  WSS  |  - Fastify: /health, /ready, /auth/token, |
|  - VideoGrid + media toggles      |<----->|    /turn-credentials, static web/dist     |
|  - StatsPanel (2s getStats)       | HTTPS |  - Socket.IO: JWT handshake, RoomRegistry,|
|  - AdaptationBadge + low-bw btn   |       |    SFU relay, adaptation events           |
+-----------------+-----------------+       +--------------------+----------------------+
                  |                                              |
                  |  ICE / DTLS / SRTP (UDP/TCP)                 |  In-process SfuBridge
                  |  3 simulcast layers:                         v
                  |  180p@150k / 360p@600k / 720p@2M   +--------------------------------+
                  +----------------------------------->|  MEDIA PLANE (mediasoup)       |
                                                       |  - Single worker process       |
                                                       |  - One Router per room         |
                                                       |  - Send/Recv WebRtcTransport   |
                                                       |  - BWE loop (2s) + hysteresis  |
                                                       +---------------+----------------+
                                                                       |
                                              (server-side proxy only) v
                                                       +--------------------------------+
                                                       |  Metered TURN REST API         |
                                                       |  TURN_API_KEY stays on host    |
                                                       +--------------------------------+
```

- **Signaling plane (`@video-conf/signaling`):** Control plane for JWT auth, room lifecycle, Socket.IO event relay, static client serving (`@fastify/static`), and server-side TURN credential proxying.
- **Media plane (`@video-conf/sfu`):** In-process `mediasoup` SFU forwarding SRTP media packets per room with 3 simulcast layers and BWE-driven preferred-layer adaptation (`D-012`, `D-014`).
- **Key components:** `shared` (protocol types & constants), `signaling/src/auth.ts`, `signaling/src/turn.ts`, `signaling/src/rooms.ts`, `signaling/src/socket.ts`, `sfu/src/worker.ts`, `sfu/src/router.ts`, `sfu/src/room.ts`, `sfu/src/transport.ts`, `sfu/src/producer.ts`, `sfu/src/consumer.ts`, `sfu/src/adaptation.ts`, `web/src/hooks/useRoom.ts`, `web/src/lib/webrtc.ts`, `web/src/lib/stats.ts`.

## Tech Stack

| Layer | Technology |
| --- | --- |
| Frontend | React 19, Vite 6, TypeScript (strict), `mediasoup-client@3.18.7`, `socket.io-client` |
| Signaling | Node.js `20.19.5`, Fastify 5 (`@fastify/cors`, `@fastify/static@8.3.0`), Socket.IO 4, Pino structured logging with `x-correlation-id` |
| Media | `mediasoup@3.19.3` (single worker in-process, one router per room, VP8/VP9/H264/Opus, 3-layer simulcast) |
| State / Data | In-memory `Map` room registry (`RoomRegistry`) and per-room SFU state (`SfuRoomStore`) — no external database |
| Security | HS256 JWT (`jsonwebtoken`), server-side Metered TURN REST proxy, `iceTransportPolicy` (`all` / `relay`), `.env` gitignored |
| Testing | Node unit tests (`tsx`), standalone SFU & signaling smoke scripts, room-cap script, Python Playwright two-context E2E |
| Tooling | npm workspaces monorepo, TypeScript `strict` + `noUncheckedIndexedAccess`, ESLint 9 flat config, Prettier |

## Project Structure

```text
├── docs/
│   ├── ARCHITECTURE_MEMO.md       # Topology decision memo & N=10/N=50 bandwidth math
│   ├── CLARIFYING_QUESTIONS.md    # Initial scope and assumption questions
│   ├── DECISIONS.md               # Architecture, security, and bug-fix log (D-001–D-023)
│   ├── DEMO.md                    # Step-by-step local demo guide & troubleshooting
│   ├── DEPLOYMENT.md              # Generic Linux VPS deployment guide
│   ├── FAILURE_SCALE_REVIEW.md    # Downlink drop, 100-room scaling, security review
│   ├── SECURITY.md                # Auth, TURN proxy, ICE policy, production path
│   └── TESTING.md                 # T1–T9 matrix, impairment commands, fresh-clone timing
├── e2e/
│   ├── two-peers.png              # Two-context E2E screenshot artifact
│   └── two-peers.py               # Python Playwright two-context test
├── scripts/
│   └── verify-bandwidth-math.mjs  # Independent verifier for memo bandwidth tables
├── shared/                        # @video-conf/shared — typed protocol & constants
├── sfu/                           # @video-conf/sfu — mediasoup worker/router/adaptation
│   ├── scripts/smoke-test.mjs
│   └── src/
├── signaling/                     # @video-conf/signaling — Fastify + Socket.IO + auth + TURN
│   ├── scripts/
│   │   ├── room-cap-test.mjs      # Option A 10-socket cap verification
│   │   └── smoke-test.mjs         # 27-check HTTP/TURN/JWT/SFU smoke test
│   └── src/
├── web/                           # @video-conf/web — React 19 + Vite client
│   └── src/
├── .env.example
├── .node-version                  # Pins Node 20.19.5
└── package.json
```

## Run Locally

**Prerequisites:** Node.js `20.19.5` (pinned via `.node-version`), npm `10+`, Git, and optionally a Metered TURN account (needed only for `ICE: relay` or restrictive NATs).

1. **Clone and install dependencies:**
   ```bash
   git clone https://github.com/Moazzam9/video-conf-prototype.git
   cd video-conf-prototype
   npm install
   ```

2. **Create `.env` from `.env.example`:**
   ```bash
   cp .env.example .env
   ```
   Fill in a random `JWT_SECRET` (e.g. `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`). For TURN relay mode, set `TURN_REST_URL` (no `?apiKey=`) and `TURN_API_KEY` from your Metered account. Set `CORS_ORIGIN`, `WEB_ORIGIN`, and `MEDIASOUP_ANNOUNCED_IP` as needed (defaults work for localhost: `http://localhost:5173` and `127.0.0.1`).

3. **Build shared and SFU packages:**
   ```bash
   npm run build -w @video-conf/shared && npm run build -w @video-conf/sfu
   ```

4. **Start signaling + SFU (Terminal 1) and the React client (Terminal 2):**
   ```bash
   # Terminal 1 (http://localhost:3001)
   npm run dev -w @video-conf/signaling

   # Terminal 2 (http://localhost:5173)
   npm run dev -w @video-conf/web
   ```
   Verify `http://localhost:3001/health` returns `{"status":"ok"}`.

5. **Open 3 tabs at `http://localhost:5173` (fake devices avoid camera contention):**
   ```powershell
   # Windows PowerShell (see docs/DEMO.md for macOS/Linux commands)
   & "C:\Program Files\Google\Chrome\Application\chrome.exe" `
     --use-fake-device-for-media-stream `
     --use-fake-ui-for-media-stream `
     --user-data-dir="$env:TEMP\chrome-vc-test" `
     http://localhost:5173
   ```

## Testing & Verification

| Check | Result |
| --- | --- |
| **T1** — Join, leave (`< 2 s`), rejoin (`< 5 s`) | PASS (`1789 ms` leave / `4725 ms` rejoin) |
| **T2** — Permission denied → receive-only | PASS (warning banner + `receive-only` badge + 4 remote videos) |
| **T3** — TURN unavailable | PASS (`503` on `/turn-credentials`; direct local media works) |
| **T4** — Simulated low bandwidth | PASS (manual toggle drops to 180p + badge + logs; OS packet shaping deferred) |
| **T5** — Socket disconnect & reconnect | PASS (`D-017`: reconnect banner prompts Leave + rejoin) |
| **T6** — Invalid JWT (all 4 cases) | PASS (`unauthorized`, `invalid-token`, `token-expired`, `wrong-room`) |
| **T7** — Room cap (Option A) | PASS (10 non-media sockets admitted, 11th rejected `room-full`; 4-tab media call ran alongside) |
| **T8** — Multi-peer media (4 tabs) | PASS (4 playing videos, 3 remote audio tracks, live stats, badge) |
| **T9** — 5-minute 3-peer soak (`300 s`) | PASS (`10/10` healthy checkpoints, auto `high ↔ medium` adaptation, RTT `1–10 ms`, `0` errors) |
| Playwright two-context E2E ([e2e/two-peers.py](./e2e/two-peers.py)) | PASS (2 playing `<video>` elements per context, `0` console errors) |
| Unit tests (`npm run test`) | PASS (`auth.test.ts`, `rooms.test.ts`, `turn.test.ts`, `stats.test.ts`) |
| Signaling smoke test (`npm run smoke -w @video-conf/signaling`) | PASS (`27/27`) |
| Fresh-clone local setup | PASS (`146.3 s` from `git clone` to 3 tabs playing video) |

Full matrix, commands, and real-impairment instructions are in [docs/TESTING.md](./docs/TESTING.md).

## Security Summary

- **HS256 JWT signaling auth:** Issued via `POST /auth/token` and enforced on both Socket.IO handshake and `join` with four distinct error codes (`unauthorized`, `invalid-token`, `token-expired`, `wrong-room`).
- **No static TURN secrets in the client:** `TURN_API_KEY` stays strictly in server-side `.env`; authenticated `GET /turn-credentials` proxies the Metered REST API server-side (`Cache-Control: no-store`).
- **Secret-free client bundle verified:** Scans of `web/src` and `web/dist` returned `0` matches for `TURN_API_KEY`, `TURN_REST_URL`, `JWT_SECRET`, and `TURN_CREDENTIAL`.
- **ICE privacy toggle:** Defaults to `all` (exposes host/srflx only to the SFU, not to peers) and offers `relay` (forces TURN and fails loudly if unavailable).
- **Redacted structured logging:** Pino logs redact auth headers, tokens, keys, and credentials and attach `x-correlation-id`.
- **Git hygiene:** `.env` is gitignored and verified untracked; only `.env.example` with placeholders is committed.

See [docs/SECURITY.md](./docs/SECURITY.md) for the full threat model and recommended production HMAC design.

## Known Limitations

- **Option A room-cap verification:** 10 simultaneous media streams were not stress-tested on a single machine; the room cap was verified with 10 non-media sockets, and multi-peer media was verified with 4–5 tabs. A real 10-media-stream test would need distributed clients or a load-testing setup.
- **OS-level packet shaping deferred:** Real `tc netem` / `clumsy` / Network Link Conditioner runs were not executed automatically; the adaptation pipeline is covered by the manual toggle, hysteresis unit test, and automatic transitions observed during the 5-minute soak.
- **No E2EE:** DTLS-SRTP terminates at the SFU; end-to-end encryption via Insertable Streams / `SFrame` is not implemented in v1.
- **100-room scale not load-tested:** Horizontal signaling, multi-worker media sharding, and cascading are analyzed in [docs/FAILURE_SCALE_REVIEW.md](./docs/FAILURE_SCALE_REVIEW.md).
- **Manual rejoin after signaling restart (`D-017`):** Because room state is in memory, a signaling restart displays a reconnect banner and prompts the user to click **Leave** and rejoin.
- **Node `20.19.5` + `mediasoup@3.19.3` pinned (`D-011`, `D-021`):** The production upgrade path is Node 22 LTS + `mediasoup` 3.40+ / `mediasoup-client` 3.29+.
- **Free-tier PaaS UDP limitation (`D-023`):** Most free-tier PaaS platforms do not expose the UDP port range required for WebRTC media; a standard Linux VPS / VM is the supported deployment target (see [docs/DEPLOYMENT.md](./docs/DEPLOYMENT.md)).

## Docs Index

| Document | Purpose |
| --- | --- |
| [docs/ARCHITECTURE_MEMO.md](./docs/ARCHITECTURE_MEMO.md) | Topology decision memo, `N=10`/`N=50` bandwidth math, bottlenecks, and recommendation |
| [docs/FAILURE_SCALE_REVIEW.md](./docs/FAILURE_SCALE_REVIEW.md) | Analysis of downlink drop, 100-room scaling, and security gaps |
| [docs/SECURITY.md](./docs/SECURITY.md) | Signaling auth, server-side TURN proxy, ICE policy trade-offs, production hardening |
| [docs/TESTING.md](./docs/TESTING.md) | `T1`–`T9` matrix, real-impairment instructions, Playwright E2E, fresh-clone timing |
| [docs/DECISIONS.md](./docs/DECISIONS.md) | Architectural, library, security, and bug-fix decision log (`D-001`–`D-023`) |
| [docs/DEMO.md](./docs/DEMO.md) | Reproducible local 3-tab demo steps and troubleshooting |
| [docs/DEPLOYMENT.md](./docs/DEPLOYMENT.md) | Generic Linux VPS deployment guide and PaaS UDP limitations |
| [docs/CLARIFYING_QUESTIONS.md](./docs/CLARIFYING_QUESTIONS.md) | Initial scope and evaluation questions |

## Author

Moazzam — [github.com/Moazzam9](https://github.com/Moazzam9)
