# video-conf-prototype

## What it is

A browser-based video conferencing prototype built around a **mediasoup Selective Forwarding Unit (SFU)** with 3-layer video simulcast (180p / 360p / 720p) and server-driven bandwidth adaptation. It separates signaling (Fastify + Socket.IO with JWT auth and server-side TURN credential proxying) from media forwarding, and ships a React 19 + Vite client with live bitrate, layer, RTT, and jitter-buffer instrumentation. Designed to support 10 participants per room with a clear architectural path to 50+.

## Architecture

```text
+-----------------------------------+       +----------------------------------------+
|          Browser Client           |       |           Signaling & SFU Host         |
|         (@video-conf/web)         |       |  (@video-conf/signaling + @video-conf/sfu)
|                                   |       |                                        |
|  React 19 + Vite + mediasoup-cli  |       |  SIGNALING PLANE (Control)             |
|  - JoinForm (JWT + ICE policy)    |  WSS  |  - Fastify: /health, /ready,           |
|  - VideoGrid + media toggles      |<----->|    /auth/token, /turn-credentials      |
|  - StatsPanel (2s getStats)       | HTTPS |  - Socket.IO: JWT handshake, room map, |
|  - AdaptationBadge + low-bw btn   |       |    SFU event relay, adaptation events  |
+-----------------+-----------------+       +--------------------+-------------------+
                  |                                              |
                  |  ICE / DTLS / SRTP (UDP/TCP)                 |  In-process SfuBridge
                  |  3 simulcast layers:                         v
                  |  180p@150k / 360p@600k / 720p@2M   +-----------------------------+
                  +----------------------------------->|  MEDIA PLANE (mediasoup)    |
                                                       |  - Single worker process    |
                                                       |  - One Router per room      |
                                                       |  - Send/Recv WebRtcTransport|
                                                       |  - BWE loop (2s) + hysteresis
                                                       +--------------+--------------+
                                                                      |
                                             (server-side proxy only) v
                                                       +-----------------------------+
                                                       |  Metered TURN REST API      |
                                                       |  TURN_API_KEY stays on host |
                                                       +-----------------------------+
```

- **Signaling plane (`@video-conf/signaling`):** Handles JWT issuance/verification, room membership (`ROOM_MAX_PARTICIPANTS = 10`), Socket.IO signaling relay, and server-side Metered TURN credential proxying (`GET /turn-credentials`).
- **Media plane (`@video-conf/sfu`):** Runs `mediasoup` in-process behind `SfuBridge`, forwarding encrypted RTP packets per room with 3 simulcast layers and a 2-second BWE-driven adaptation loop (`D-012`, `D-014`).

## Prerequisites

- **Node.js `20+`** (developed and verified on `v20.19.5`; production path is Node 22 LTS + `mediasoup` 3.40+, see `D-011`)
- **npm `10+`** (npm workspaces)
- **Git**
- **A Metered TURN account** (optional for localhost direct calls, required for `iceTransportPolicy: 'relay'` and restrictive NATs)

## Run locally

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
   Replace `JWT_SECRET` with a random 32+ character string (for example: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`). For TURN relay mode, set `TURN_REST_URL` (without `?apiKey=`) and `TURN_API_KEY` from your Metered dashboard. Leave both as placeholders if only testing direct localhost calls.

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
   Confirm `http://localhost:3001/health` returns `{"status":"ok"}`.

5. **Open 3 tabs at `http://localhost:5173` (use fake devices to avoid camera contention):**
   ```powershell
   # Windows PowerShell
   & "C:\Program Files\Google\Chrome\Application\chrome.exe" `
     --use-fake-device-for-media-stream `
     --use-fake-ui-for-media-stream `
     --user-data-dir="$env:TEMP\chrome-vc-test" `
     http://localhost:5173
   ```
   *(See [docs/DEMO.md](./docs/DEMO.md) for macOS/Linux commands, full demo steps, and troubleshooting.)*

## Security

- **JWT authentication:** HS256 JWTs issued via `POST /auth/token`, verified on the Socket.IO handshake and re-verified on `join` with distinct error codes (`unauthorized`, `invalid-token`, `token-expired`, `wrong-room`).
- **No static TURN secrets in the client:** `TURN_API_KEY` lives only in server-side `.env`. Clients request credentials through authenticated `GET /turn-credentials` (`Cache-Control: no-store`, TTL `600 s`), verified by zero-match scans on `web/src` and `web/dist`.
- **ICE transport policy toggle:** Defaults to `all` (lowest latency; exposes host/srflx to the SFU, not to peers) and supports `relay` (forces TURN, hides client IPs from the SFU too).

See [docs/SECURITY.md](./docs/SECURITY.md) for the full security baseline, production HMAC pattern, and threat trade-offs.

## Known limitations

- **Deployment:** this prototype is designed for a standard Linux VPS with a public IPv4 and open UDP ports 40000–40100. Most free-tier PaaS platforms do not expose the UDP ports required for WebRTC media, so a generic VPS is the supported deployment target. The working prototype is demonstrated locally and in the walkthrough video.
- **Option A room-cap testing:** 10 simultaneous media streams were not stress-tested on a single machine; the room cap was verified with 10 non-media sockets, and multi-peer media was verified with 4–5 tabs. A real 10-media-stream test would need distributed clients or a load-testing setup.
- **Manual rejoin after signaling restart (`D-017`):** When signaling restarts, the client shows a reconnect banner and prompts the user to click **Leave** and rejoin because room state and transports are in memory.
- **No OS-level packet shaping run automatically:** Real-impairment commands (`tc netem`, `clumsy`, Network Link Conditioner) are documented in [docs/TESTING.md](./docs/TESTING.md); verification used the manual toggle, hysteresis unit tests, and automatic BWE adaptation observed during the 5-minute soak.
- **No E2EE yet:** DTLS-SRTP terminates at the SFU; end-to-end encryption via Insertable Streams / `SFrame` is out of scope for v1.
- **Node 20 pin (`D-011`):** Pinned to `mediasoup@3.19.3` / `mediasoup-client@3.18.7` on Node `v20.19.5`; production should run Node 22 LTS + `mediasoup` 3.40+.

See [docs/FAILURE_SCALE_REVIEW.md](./docs/FAILURE_SCALE_REVIEW.md) for the full failure, scale, and security review.

## Docs index

- [docs/ARCHITECTURE_MEMO.md](./docs/ARCHITECTURE_MEMO.md) — Topology decision memo, N=10/N=50 bandwidth math, bottlenecks, and recommendation
- [docs/DECISIONS.md](./docs/DECISIONS.md) — Architectural, library, security, and bug-fix decisions log (`D-001`–`D-018+`)
- [docs/CLARIFYING_QUESTIONS.md](./docs/CLARIFYING_QUESTIONS.md) — Stakeholder scope and evaluation questions
- [docs/SECURITY.md](./docs/SECURITY.md) — JWT auth, server-side TURN proxy, ICE policy trade-offs, and production hardening
- [docs/TESTING.md](./docs/TESTING.md) — Test matrix (`T1`–`T9`), real-impairment instructions, Playwright E2E, and fresh-clone timing
- [docs/WALKTHROUGH.md](./docs/WALKTHROUGH.md) — 15-minute recorded walkthrough script and latency metric definitions
- [docs/FAILURE_SCALE_REVIEW.md](./docs/FAILURE_SCALE_REVIEW.md) — Half-page review of downlink drop, 100-room scaling, and security gaps
- [docs/DEMO.md](./docs/DEMO.md) — Step-by-step live demo script and troubleshooting guide
- [docs/DEPLOYMENT.md](./docs/DEPLOYMENT.md) — Generic Linux VPS deployment guide, env vars, UDP/IP requirements, and PaaS limitations
