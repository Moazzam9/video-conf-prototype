# Decisions Log

Record architectural, library, and trade-off decisions here. Every entry includes: **Date**, **Decision**, **Rationale**, **What would change it**, and **Fallback**.

---

## D-001: Topology — SFU over Mesh

- **Date:** 2026-12-26
- **Decision:** Use a Selective Forwarding Unit (SFU) with simulcast and selective forwarding instead of full-mesh P2P.
- **Rationale:** Mesh fails client uplink by N=10 (`18.0 Mbps`) and collapses at N=50 (`98.0 Mbps`). An SFU caps client upload at one simulcast bundle (`2.75 Mbps`), lowers client download to `3.2 Mbps` at N=10 / `9.2 Mbps` at N=50 via selective forwarding, and keeps server media egress at `460 Mbps` at N=50 (within a 1 Gbps NIC) without MCU transcoding costs. Full math is in [ARCHITECTURE_MEMO.md](./ARCHITECTURE_MEMO.md).
- **What would change it:** Rooms strictly capped at ≤ 4 participants with zero server budget (mesh), all-mobile data-capped audience (MCU or tighter simulcast caps), or a mandatory zero-ops constraint.
- **Fallback:** Full-mesh P2P for ≤ 4 participants, or a managed SFU free tier.

## D-002: SFU Library — mediasoup

- **Date:** 2026-12-26
- **Decision:** Use `mediasoup` (single worker, one router per room, separate send/receive `WebRtcTransport`s) as the SFU media plane.
- **Rationale:** Node.js/TypeScript native integration, mature `mediasoup-client` SDK, explicit control over simulcast encodings, `preferredLayers`, pause/resume, and transport stats — ideal for a prototype that demonstrates WebRTC mechanics without hiding them behind a black-box platform.
- **What would change it:** Need for turnkey horizontal clustering, built-in ingress/egress/recording, Go-native ops team, or Windows-native local dev friction if C++ worker builds block setup.
- **Fallback:** Self-hosted LiveKit (single binary, built-in signaling and SDKs).

## D-003: Signaling Stack — Fastify + Socket.IO

- **Date:** 2026-12-26
- **Decision:** Implement the signaling/control plane with Fastify (HTTP REST for health and `/turn-credentials`) and Socket.IO (bidirectional room/WebRTC signaling), keeping room state in memory and protocol types in `@video-conf/shared`.
- **Rationale:** Fastify gives fast, schema-friendly HTTP endpoints and clean structured logging hooks; Socket.IO provides reliable reconnection, room primitives, typed events, and straightforward JWT handshake auth. Keeping signaling separate from the SFU simplifies reasoning and testing.
- **What would change it:** Multi-node signaling horizontal scale (requiring a Redis adapter/state store) or strict requirement for raw standards-based WebSocket with zero Socket.IO framing overhead.
- **Fallback:** Fastify with `@fastify/websocket` and a minimal JSON-RPC envelope (plus Redis pub/sub for multi-node).

## D-004: Simulcast Layers — 180p / 360p / 720p

- **Date:** 2026-12-26
- **Decision:** Publish three video simulcast encodings per camera producer:
  - Low: 180p @ **0.15 Mbps** (`scaleResolutionDownBy: 4`, `maxBitrate: 150000`)
  - Mid: 360p @ **0.6 Mbps** (`scaleResolutionDownBy: 2`, `maxBitrate: 600000`)
  - High: 720p @ **2.0 Mbps** (`scaleResolutionDownBy: 1`, `maxBitrate: 2000000`)
- **Rationale:** Provides a crisp step ladder spanning small gallery thumbnails (180p), medium grid/pinned tiles (360p), and active-speaker/fullscreen view (720p) for only `+0.75 Mbps` (`+37.5%`) upload overhead over a single 720p stream (`2.75 Mbps` total). Keeps N=50 unpaginated egress at `460 Mbps`.
- **What would change it:** Predominantly mobile/low-uplink users (cap top layer at 360p/480p or use 2 layers), 1080p screen-share/conference requirements, or switching to AV1/VP9 SVC.
- **Fallback:** Two-layer simulcast (180p @ 0.15 Mbps + 540p/720p @ 1.2–1.5 Mbps) or single-layer VP9/AV1 SVC where client/browser support is universal.

## D-005: ICE Transport Policy Default — `all`

- **Date:** 2026-12-26
- **Decision:** Default client `iceTransportPolicy` to `all` (host + server-reflexive + relay candidates), with an explicit UI toggle to switch to `relay` (TURN-only).
- **Rationale:** Using `all` allows direct UDP paths to the SFU when permitted, minimizing latency and TURN relay bandwidth charges. **Privacy trade-off:** `all` lets ICE probe direct host/srflx candidates (revealing the client's public IP to the SFU, and local host IPs/mDNS candidates inside browser gathering). Exposing the `relay` toggle demonstrates TURN-only routing and lets privacy-sensitive or restrictive-NAT sessions avoid direct IP exposure to the media host.
- **What would change it:** Strict compliance/privacy policy forbidding direct IP exposure to media servers, or enterprise networks where non-TURN UDP always fails.
- **Fallback:** Default `iceTransportPolicy` to `relay` globally (requires sufficient TURN capacity/budget).

## D-006: TURN Credential Mode — HMAC Preferred, Static Server-Side Acceptable

- **Date:** 2026-12-26
- **Decision:** Fetch TURN credentials exclusively via authenticated `GET /turn-credentials` (server-side only, TTL **600 s**). Prefer **HMAC/REST ephemeral credentials** (`TURN_API_KEY`, e.g., Metered), while supporting pre-provisioned static credentials (`TURN_USERNAME` / `TURN_CREDENTIAL`) strictly on the server as a secondary mode. Never embed TURN secrets in the client bundle.
- **Rationale:** Ephemeral time-limited credentials prevent replay/abuse if a client token leaks and rotate automatically every 10 minutes. Server-side-only static mode exists purely as a pragmatic fallback for local/staging providers that do not expose an HMAC API.
- **What would change it:** Zero external TURN provider budget (requiring self-hosted `coturn` with `use-auth-secret` REST HMAC) or strict enterprise requirement for shorter TTLs (e.g., 60–120 s).
- **Fallback:** Self-hosted `coturn` configured with shared HMAC secret and the same `/turn-credentials` contract.

## D-007: Deliberately Out of Scope for v1

- **Date:** 2026-12-26
- **Decision:** Deliberately exclude **E2EE**, **100-room horizontal scale/clustering**, **recording**, and **full authentication UI/account persistence** from the prototype.
- **Rationale:** Each item adds substantial orthogonal complexity without changing the core architectural proof (SFU + simulcast + selective forwarding + clean signaling/media separation + secure TURN/JWT flow). Keeping scope tight maximizes reliability and verification depth within prototype time constraints.
- **What would change it:** Explicit requirement from stakeholders for HIPAA/zero-knowledge E2EE, multi-region load testing, compliance recording, or production user onboarding.
- **Fallback:** Document clean extension points: WebRTC Encoded Transform/SFrame for E2EE, mediasoup `pipeToRouter` + Redis signaling for multi-room clustering, plain-RTP/FFmpeg egress worker for recording, and OIDC/OAuth2 issuing the same JWT claims for auth.

## D-008: TypeScript Strict Monorepo & Shared Contract Package

- **Date:** 2026-12-26
- **Decision:** Use npm workspaces with four packages (`@video-conf/shared`, `@video-conf/signaling`, `@video-conf/sfu`, `@video-conf/web`), strict TypeScript (`strict`, `noUncheckedIndexedAccess`), ESLint + Prettier, and shared signaling/media types centralized in `shared`.
- **Rationale:** Prevents protocol drift between signaling server, SFU wrapper, and browser client while avoiding heavy monorepo tooling (Turborepo/Nx) unnecessary at four packages.
- **What would change it:** Workspace count growing past ~10 packages or slow CI rebuilds requiring task caching.
- **Fallback:** Add Turborepo/Nx task orchestration without changing package boundaries.

## D-009: TURN Credential Issuance — Metered REST API Proxied Server-Side

- **Date:** 2026-12-26
- **Decision:** Metered REST API proxied server-side. Metered domain: `meetsignal.metered.live`. `TURN_API_KEY` is stored only in server-side `.env` and never enters the client bundle. On each authenticated `GET /turn-credentials` request, the server calls Metered's REST endpoint (`${TURN_REST_URL}?apiKey=${TURN_API_KEY}` — do not include `?apiKey=` inside `TURN_REST_URL`), receives the ICE server array, and returns `{ urls, username, credential, ttl }` to the authenticated client. The client bundle contains zero credentials — no API key, no static username/password.
- **Rationale:** Proxying Metered's REST API through the backend prevents exposing `TURN_API_KEY` in React/Vite client bundles while keeping TURN credential fetching authenticated behind the server's JWT check.
- **What would change it:** Moving to production requiring true short-lived per-user HMAC credentials, rotating away from Metered, or adopting self-hosted `coturn`.
- **Fallback:** Metered's REST response provides app-level ICE credentials; for true short-lived per-user credentials in production, use the HMAC TURN REST API pattern (`coturn` `use-auth-secret` style: `username = <expiry>:<userId>`, `credential = base64(HMAC-SHA1(shared secret, username))`) or Metered's HMAC/time-limited option, with the shared secret held server-side. Also rotate the Metered secret/API key periodically and never ship it to a browser.

## D-010: React ESLint Version Setting (Resolved)

- **Date:** 2026-12-26
- **Decision:** Resolved in Stage 4 — React 19 is now installed in `@video-conf/web`, so `settings.react.version` in `eslint.config.js` was switched from static `'19'` to `'detect'`.
- **Rationale:** Lets `eslint-plugin-react` automatically track the installed React version without warnings or drift.
- **What would change it:** None expected unless a future ESLint plugin changes version detection behavior.
- **Fallback:** Pin `settings.react.version` to the exact installed major version string (e.g., `'19'`).

## D-011: mediasoup Version Pin — `mediasoup@3.19.3` & `mediasoup-client@3.18.7` on Node `v20.19.5`

- **Date:** 2026-12-26
- **Decision:** Pin `mediasoup@3.19.3` (exact) in `@video-conf/sfu` and `mediasoup-client@3.18.7` (exact) in `@video-conf/web` while developing on Node `v20.19.5`.
- **Rationale:** Latest `mediasoup` `3.40.0` and `mediasoup-client` `3.29.2` require Node `>=22.12`. `3.19.3` / `3.18.7` are the latest official releases supporting Node `>=20` and provide the full required SFU surface (simulcast encodings, `WebRtcTransport`, producers/consumers, `getStats`, `setPreferredLayers`). On Windows x64, `mediasoup@3.19.3` installs cleanly using its prebuilt `mediasoup-worker.exe` binary (5.1 MB) without needing Visual Studio C++ Build Tools (`Python 3.12.10` present; no compiler on `PATH`).
- **What would change it:** Upgrading the runtime/CI environment to Node 22 LTS (recommended for production).
- **Fallback:** **Production note:** Node 20 is approaching/past EOL; for production, upgrade to **Node 22 LTS** and **`mediasoup` 3.40+ / `mediasoup-client` 3.29+**.

## D-012: SFU Deployment Model — In-Process with Signaling

- **Date:** 2026-12-26
- **Decision:** Run the single `mediasoup` worker **in-process** inside the signaling server (`@video-conf/signaling` calls `@video-conf/sfu`'s `createMediasoupSfu()` through the existing `SfuBridge` interface).
- **Rationale:** Simpler local development, single service deployment (e.g., one Linux VM/VPS instance), fewer moving parts, and zero IPC/HTTP serialization overhead between signaling and media control calls. Keeping the `SfuBridge` interface intact preserves clean separation and reversibility.
- **What would change it:** Needing independent horizontal scaling of SFU media nodes vs. signaling servers, multi-worker CPU pinning per core, or deploying signaling behind serverless/edge hosts that cannot expose UDP media ports.
- **Fallback:** Split `@video-conf/sfu` into a standalone process/service behind a lightweight HTTP/gRPC/IPC implementation of the same `SfuBridge` interface.

## D-013: Manual Bandwidth Override & Auto-Resume Signaling (`set-auto-layers`)

- **Date:** 2026-12-26
- **Decision:** Calling `set-preferred-layers` on a video consumer disables automatic BWE-driven adaptation for that consumer and applies the requested spatial layer immediately. A dedicated `set-auto-layers` Socket.IO event (`{ consumerId? }`) re-enables automatic BWE-driven selection (for a single consumer or all video consumers owned by that peer) and resets hysteresis counters.
- **Rationale:** Explicit separation between manual override and auto mode avoids ambiguous boolean flags on `set-preferred-layers`, stays backward-compatible with Stage 3 signaling callers, and lets the UI toggle deterministically between demo low-bandwidth mode and automatic BWE adaptation.
- **What would change it:** Adding per-tile manual layer selectors (where the UI may prefer a unified `set-layer-policy` event carrying `{ consumerId, mode: 'auto' | 'manual', spatialLayer? }`).
- **Fallback:** Add an optional `auto?: boolean` flag on `set-preferred-layers` and remove `set-auto-layers`.

## D-014: Server-Side BWE Source & Hysteresis Policy

- **Date:** 2026-12-26
- **Decision:** Run a per-peer `2000ms` sampling loop in `AdaptationController` (`@video-conf/sfu`) that checks `consumer.getStats()` for `availableIncomingBitrate` / `availableOutgoingBitrate` first, then falls back to `transport.getStats()` (`availableOutgoingBitrate` on the receiving `WebRtcTransport`, which is where `mediasoup@3.19.3` exposes `transport-cc` downlink BWE). Thresholds: `< 600 kbps → layer 0 (180p)`, `< 2.0 Mbps → layer 1 (360p)`, `>= 2.0 Mbps → layer 2 (720p)`. Hysteresis: downgrade immediately; upgrade only after **2 consecutive 2-second ticks** above the next layer's threshold.
- **Rationale:** Immediate downward switching protects video smoothness during congestion spikes, while requiring 2 consecutive high-BWE samples prevents layer thrashing on jittery links. Skipping paused consumers and consumers with no reported BWE prevents spurious downgrades during static scenes or startup.
- **What would change it:** Observing slow ramp-up or false downgrades on real WAN/cellular links, or needing active-speaker–weighted target caps.
- **Fallback:** Switch to event-driven `transport.on('trace', ...)` `bwe` events instead of polling `getStats()`.

## D-015: ICE Transport Policy Enforcement in `mediasoup-client@3.18.7`

- **Date:** 2026-12-26
- **Decision:** Pass `iceServers` and `iceTransportPolicy` (`'all'` default or `'relay'`) directly into `device.createSendTransport()` / `device.createRecvTransport()` via `TransportOptions`. In `'relay'` mode, fetch TURN credentials via authenticated `GET /turn-credentials` first and fail loudly (no silent fallback to `'all'`) if TURN is unavailable.
- **Rationale:** Verified against `node_modules/mediasoup-client/lib/Transport.d.ts` that `3.18.7` natively supports both `iceServers` and `iceTransportPolicy`. Failing loudly preserves the user's privacy expectation when selecting `'relay'`.
- **What would change it:** Strict privacy compliance requiring `'relay'` as the default for all sessions, or deploying the SFU behind a reachable public IP/domain where Metered TURN relay loopback succeeds end-to-end.
- **Fallback:** On local dev with `MEDIASOUP_ANNOUNCED_IP=127.0.0.1`, public TURN cannot reach loopback; test full media relay against a publicly deployed SFU or a local `coturn` instance.

## D-016: Short-TTL Override Env Var (`TURN_TTL_SECONDS_OVERRIDE`)

- **Date:** 2026-12-26
- **Decision:** Support an optional `TURN_TTL_SECONDS_OVERRIDE` env var (empty in `.env.example`) that overrides `TURN_TTL_SECONDS` when set, leaving normal `600s` behavior unchanged.
- **Rationale:** Enables deterministic TTL expiry verification in automated and manual tests without modifying code or `.env` defaults.
- **What would change it:** Moving to per-user HMAC TURN credentials where TTL is embedded directly in the username timestamp (`<expiry>:<userId>`).
- **Fallback:** Pass explicit `turnTtlSeconds` config overrides only in unit/smoke tests.

## D-017: Stage 8 Hardening Fix — Signaling Disconnect/Reconnect Banner

- **Date:** 2026-12-26
- **Decision:** Fixed: silent Socket.IO disconnect/reconnect left the client with no UI feedback and stale room state after a signaling server restart → added `disconnect` and `socket.io.on('reconnect')` handlers in `useRoom.ts` plus a visible status banner in `App.tsx` showing `"Connection to signaling server lost. Reconnecting…"` and prompting Leave + rejoin once reconnected (root cause: `useRoom.ts` configured `reconnection: true` but never subscribed to Socket.IO lifecycle events or alerted the user that in-memory server rooms/transports reset on restart).
- **Rationale:** Honest, reversible recovery UX without adding complex automatic media transport recreation against restarted in-memory server state.
- **What would change it:** Persisting room state or adding automatic full room-rejoin + transport recreation.
- **Fallback:** Require page refresh on signaling loss.

## D-018: Stage 8 Hardening Fix — Missing Favicon 404 Console Error

- **Date:** 2026-12-26
- **Decision:** Fixed: Playwright E2E reported a `404 (Not Found)` browser console error → added an inline SVG data-URI favicon to `web/index.html` (root cause: `index.html` had no favicon link, so browsers requested `/favicon.ico` which Vite answered with `404`).
- **Rationale:** Zero network overhead, zero extra asset files, eliminates spurious 404 console errors across all browsers.
- **What would change it:** Adding branded app icons/PWA manifest.
- **Fallback:** Serve a static `public/favicon.ico`.

## D-019: Local Dev Startup — Explicit Build + Two-Terminal Commands

- **Date:** 2026-12-26
- **Decision:** Document local startup in `README.md` and `docs/DEMO.md` as: build `@video-conf/shared` and `@video-conf/sfu`, then run `@video-conf/signaling` and `@video-conf/web` in two terminals (instead of relying on root `npm run dev`).
- **Rationale:** `npm run dev --workspaces --if-present` executes long-running workspace dev scripts sequentially, so `web` would never start while `signaling` stays running. Explicit two-terminal commands avoid adding an extra process-runner dependency (`concurrently`) and succeeded cleanly in the `146.3 s` fresh-clone test.
- **What would change it:** Wanting a single-command dev experience for contributors.
- **Fallback:** Add `concurrently` (or a small Node launcher script) to root `dev`.

## D-020: Production Serving Architecture — Single-Service `@fastify/static`

- **Date:** 2026-12-26
- **Decision:** Serve the built React client (`web/dist`) directly from `@video-conf/signaling` via `@fastify/static@8.3.0` at `/`, with a SPA fallback to `index.html` for non-API/non-socket `GET` routes. In production builds, empty/unset `VITE_API_URL` resolves to same-origin relative URLs (`''` for `fetch`, `io(options)` for Socket.IO).
- **Rationale:** One URL, same origin (eliminates cross-origin CORS issues in production), a single service to manage and monitor, and simpler rollback. Additionally, `web/vite.config.ts` loads the root `.env` only during `vite dev` (`command === 'serve'`) so local dev `VITE_API_URL=http://localhost:3001` is never accidentally baked into production `web/dist` builds.
- **What would change it:** Wanting CDN edge caching for static assets independently of signaling restarts, or splitting signaling and SFU onto separate hosts.
- **Fallback:** Serve `web/dist` from a separate static host/CDN and configure `CORS_ORIGIN` / `WEB_ORIGIN` on the backend plus `VITE_API_URL` on the client build.

## D-021: Pin Node `20.19.5` for `mediasoup@3.19.3` Compatibility

- **Date:** 2026-12-26
- **Decision:** Pin Node.js to exact `20.19.5` via `.node-version` and root `package.json` `engines.node`.
- **Rationale:** `mediasoup@3.19.3` requires Node 20; pinned for compatibility and to avoid native worker build issues on Node 22+.
- **What would change it:** Upgrading runtime/CI and `mediasoup` together to Node 22 LTS + `mediasoup` 3.40+ (per `D-011`).
- **Fallback:** Build a custom container image with a prebuilt `mediasoup-worker` stage on Node 20/22 LTS.

## D-022: Sequential Heap-Capped Builds for Memory-Limited Environments

- **Date:** 2026-12-26
- **Decision:** For constrained build environments, install with `npm ci --include=dev --no-audit --no-fund` and build workspaces sequentially with `NODE_OPTIONS="--max-old-space-size=2048"` (`shared` → `sfu` → `signaling` → `web`).
- **Rationale:** Keeps peak memory bounded during TypeScript and Vite builds while ensuring dev dependencies (`tsc`, `vite`) are present even when `NODE_ENV=production`.
- **What would change it:** Running builds exclusively on high-memory CI runners where parallel builds are preferred.
- **Fallback:** Standard `npm run build` on machines with ample RAM.

## D-023: Deployment Target — Generic Linux VPS / VM

- **Date:** 2026-12-27
- **Decision:** This prototype targets a standard Linux VPS / VM (public IPv4, root access, open UDP/TCP 40000–40100). Most free-tier PaaS platforms do not expose the UDP port range mediasoup needs for WebRTC media, and some impose build memory limits that prevent installing native media dependencies. Free-tier PaaS deployment is therefore documented as a known limitation rather than a supported target.
- **Rationale:** `mediasoup` requires direct UDP (and optionally TCP) port exposure (`40000–40100`) and a reachable `MEDIASOUP_ANNOUNCED_IP` for reliable low-latency WebRTC media.
- **What would change it:** Adopting a managed SFU service or migrating to a container platform with full UDP port-range exposure.
- **Fallback:** TCP-only transports (`MEDIASOUP_ENABLE_UDP=false`) with TURN relay fallback (`ICE: relay`) for restrictive environments, accepting higher latency and relay cost.
