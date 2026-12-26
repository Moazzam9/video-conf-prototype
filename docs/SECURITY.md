# Security Baseline

This document describes the security controls implemented in the video conferencing prototype and what would be added for production deployment.

---

## 1. Signaling Authentication (JWT)

### Flow

1. Client calls `POST /auth/token` with `{ displayName, roomId, role? }`.
2. Signaling server validates inputs, generates a random `userId` (`crypto.randomUUID()`), signs an HS256 JWT with server-side `JWT_SECRET` (payload: `{ userId, displayName, roomId, role, exp }`, default TTL `900s`), and returns `{ token, user }`.
3. Client connects to Socket.IO with `auth: { token, roomId }`.
4. Socket.IO handshake middleware calls `verifyToken(token, roomId)` before allowing the connection.
5. On the `join` event, the server re-verifies the token against the requested `roomId` so a valid token issued for room A cannot join room B even if `roomId` was omitted during handshake.

### Distinct Rejection Codes

| Condition | Where enforced | Code / `connect_error` |
| --- | --- | --- |
| Missing or blank token | Handshake & `GET /turn-credentials` | `unauthorized` |
| Malformed token or bad signature | Handshake & `GET /turn-credentials` | `invalid-token` |
| Expired token (`exp` in the past) | Handshake & `GET /turn-credentials` | `token-expired` |
| Valid token for a different `roomId` | Handshake (if `auth.roomId` set) & `join` event | `wrong-room` |

`JWT_SECRET` lives solely in server-side `.env` and is redacted in Pino logs.

---

## 2. TURN Credential Issuance (Server-Side Metered REST Proxy)

### Prototype Flow

1. Authenticated client requests `GET /turn-credentials` with `Authorization: Bearer <jwt>`.
2. Server validates the JWT; missing/invalid/expired tokens receive **`401`**.
3. Server calls Metered's REST API **exclusively from the backend**:
   ```text
   GET ${TURN_REST_URL}?apiKey=${TURN_API_KEY}
   ```
   (`TURN_REST_URL` never includes `?apiKey=` in `.env`; a 5-second timeout aborts hung requests.)
4. Server normalizes the ICE server array into `{ urls: string[], username, credential, ttl }` (preferring `turn:` / `turns:` entries), sets `Cache-Control: no-store`, and returns `200`.
5. Network errors, non-200 upstream responses, or invalid shapes return **`503`** with `{ code: 'turn-unavailable' }` without leaking the upstream URL or API key.
6. Each issuance logs a correlation ID plus safe metadata only (`userId`, `ttl`, `urlCount`). `TURN_API_KEY`, `TURN_REST_URL`, and credential values are never logged or returned.

### TTL Handling & Testing Override

- Default TTL is `TURN_TTL_SECONDS=600` (10 minutes).
- Optional `TURN_TTL_SECONDS_OVERRIDE` (empty by default in `.env.example`) overrides the returned `ttl` so short-TTL expiry behavior (e.g., `TURN_TTL_SECONDS_OVERRIDE=5`) can be verified cleanly without editing code.

### Why `TURN_API_KEY` Never Reaches the Client

Placing Metered's API key in React/Vite (`VITE_*`) would embed it permanently in the public JS bundle, letting anyone mint unlimited TURN relay traffic billed to your account. Proxying through `GET /turn-credentials` gates credential issuance behind JWT auth and keeps all upstream secrets strictly server-side.

### Recommended Production Design (HMAC Per-User Credentials)

This prototype uses Metered's REST proxy as a simpler implementation. For **production**, prefer true short-lived **per-user TTL-bound HMAC credentials** (`coturn` `use-auth-secret` style or Metered's HMAC/time-limited option):

```text
expiry     = floor(now / 1000) + ttlSeconds
username   = `${expiry}:${userId}`
credential = base64(HMAC-SHA1(sharedSecret, username))
```

Additionally, for production TURN hardening:
- Rotate the Metered API key / shared secret periodically via the provider dashboard.
- Enforce per-user TURN bandwidth/session quotas and rate limits.
- Prefer **`turns:` over TLS (port 443/5349)** for restrictive corporate firewalls and encrypted signaling/relay metadata.

---

## 3. ICE Transport Policy & Privacy Trade-Off

The JoinForm provides an **ICE transport policy** selector defaulting to `all`:

- **`all` (default):** Allows `host`, server-reflexive (`srflx`), and `relay` candidates for the lowest latency and minimal TURN cost.
- **`relay`:** Forces `iceTransportPolicy: 'relay'` and fetches server-issued TURN credentials via `GET /turn-credentials` before creating transports. If TURN credentials cannot be fetched, join fails loudly instead of silently falling back to `all`.

### Support in `mediasoup-client@3.18.7`

`mediasoup-client@3.18.7` **natively accepts** both `iceServers` and `iceTransportPolicy` directly on `TransportOptions` (`device.createSendTransport` / `device.createRecvTransport`). The browser's underlying `RTCPeerConnection` applies `iceTransportPolicy: 'relay'` directly — preventing local `host` and `srflx` candidate gathering/exposure.

> **Localhost caveat:** When running locally with `MEDIASOUP_ANNOUNCED_IP=127.0.0.1`, a public cloud TURN server (e.g., Metered) cannot route packets back to `127.0.0.1`. `relay` mode therefore gathers only relay candidates (verifying client-side privacy enforcement), while media transport succeeds once the SFU is reachable at a public IP/domain with open UDP/TCP ports.

### Privacy Trade-Off (SFU vs. Mesh vs. Relay)

- **SFU topology advantage:** Unlike full-mesh P2P (where every participant receives every other participant's IP address), clients in an SFU connect **only to the SFU server** — so `host`/`srflx` candidates are exposed to the SFU operator, not to other participants.
- **`relay` mode:** Hides client IPs from the SFU server as well by routing all media through TURN, at the cost of extra latency (relay hop) and egress/relay bandwidth charges.
- **Privacy-sensitive deployments:** Default `iceTransportPolicy` to `relay` globally when hiding client IPs from the media server is mandatory.

---

## 4. What Production Would Add

Beyond this prototype baseline, a production deployment should add:

- **Identity & Auth:** Replace the open `POST /auth/token` endpoint with **OIDC / OAuth2** login, short-lived access tokens (e.g., 5–15 min), and refresh-token rotation with revocation.
- **Secrets management:** Store `JWT_SECRET`, `TURN_API_KEY` / HMAC shared secret, and TLS keys in a managed secret manager (**HashiCorp Vault**, **AWS Secrets Manager**, or platform secret injection) rather than `.env` files on disk.
- **Rate limiting & abuse protection:** Per-IP and per-user limits on `/auth/token`, `/turn-credentials`, and Socket.IO room joins / media requests.
- **Audit logging & SIEM:** Immutable structured audit events (with correlation IDs, user IDs, room IDs, and action outcomes — never secrets or raw credentials).
- **Transport security:** Terminate HTTPS/WSS everywhere with HSTS and strict CORS allow-lists (no wildcards).
- **End-to-End Encryption (E2EE):** WebRTC Encoded Transform / Insertable Streams with **SFrame** and client-side key exchange (e.g., MLS). **Trade-off:** Adds key-distribution complexity, browser compatibility constraints, prevents server-side transcoding/MCU/recording, and requires careful framing so SFU simulcast forwarding headers stay readable without exposing media payloads.
