# Testing Guide

## Multi-Tab Testing Without Camera Contention

Launch Chrome with synthetic audio/video devices so three or more tabs can join the same room simultaneously without fighting over a physical webcam:

**Windows (PowerShell):**
```powershell
& "C:\Program Files\Google\Chrome\Application\chrome.exe" `
  --use-fake-device-for-media-stream `
  --use-fake-ui-for-media-stream `
  --user-data-dir="$env:TEMP\chrome-vc-test" `
  http://localhost:5173
```

**macOS:**
```bash
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
  --use-fake-device-for-media-stream \
  --use-fake-ui-for-media-stream \
  --user-data-dir=/tmp/chrome-vc-test \
  http://localhost:5173
```

**Linux:**
```bash
google-chrome \
  --use-fake-device-for-media-stream \
  --use-fake-ui-for-media-stream \
  --user-data-dir=/tmp/chrome-vc-test \
  http://localhost:5173
```

To test **permission denied** (receive-only mode), omit `--use-fake-ui-for-media-stream`, click **Block** on the browser camera/mic prompt (or deny access in site settings), and confirm the warning banner appears while remote video tiles still render.

## Verifying TURN Usage

1. In Chrome DevTools → **Network**, confirm the authenticated `GET /turn-credentials` request succeeds (`200`) on join when relay ICE servers are fetched (Stages 7+).
2. Open `chrome://webrtc-internals` (or call `pc.getStats()`), inspect the selected `candidate-pair` report, and verify the local/remote candidate `candidateType` is `'relay'` when testing with `iceTransportPolicy: 'relay'` or behind a symmetric NAT.

## Verifying Simulcast Is Active

1. **Server logs:** When a tab publishes video, `@video-conf/signaling` logs `"mediasoup producer created"` with `type: "simulcast"` and 3 entries in `encodings`:
   - `scaleResolutionDownBy: 4`, `maxBitrate: 150000` (180p)
   - `scaleResolutionDownBy: 2`, `maxBitrate: 600000` (360p)
   - `scaleResolutionDownBy: 1`, `maxBitrate: 2000000` (720p)
2. **Browser stats:** In `chrome://webrtc-internals` (or `sendTransport.getStats()`), inspect the `outbound-rtp` entries for `kind: "video"` — there should be **3 outbound video encoding streams** (one per `rid`: `r0`, `r1`, `r2`) when bandwidth permits.

## Real-Impairment Bandwidth Testing

> **Important:** **Chrome DevTools network throttling does NOT throttle WebRTC UDP media.** DevTools only throttles HTTP/WebSocket traffic inside the browser tab; RTP/SRTP flows over UDP outside that limiter. To test real BWE-driven adaptation, apply OS-level packet shaping or use the in-app **Simulate low bandwidth** button in the call footer.

### Linux (`tc netem`)

Cap egress/loopback (or target NIC, e.g. `eth0`) to ~400 kbps with light delay/loss:

```bash
# Apply impairment (~400 kbps rate limit, 40ms delay, 1% loss) on eth0
sudo tc qdisc add dev eth0 root netem rate 400kbit delay 40ms loss 1%

# Inspect active rules
sudo tc qdisc show dev eth0

# Remove impairment when done
sudo tc qdisc del dev eth0 root
```

For localhost testing on `lo`: replace `eth0` with `lo`.

### Windows (`clumsy`)

Download `clumsy` (https://jagt.github.io/clumsy/) and run it as Administrator:

1. Filter: `udp and (udp.DstPort >= 40000 and udp.DstPort <= 40100 or udp.SrcPort >= 40000 and udp.SrcPort <= 40100)`
2. Enable **Drop** (e.g., `5%–10%`) and/or **Lag** (e.g., `150ms`) or **Throttle** (e.g., `50–100ms`), then click **Start**.
3. Click **Stop** to restore normal traffic.

### macOS (Network Link Conditioner)

1. Install **Additional Tools for Xcode** → open **Network Link Conditioner** in System Settings.
2. Select a constrained profile (e.g., **3G** or a custom profile capped at `400 kbps` downlink) and toggle **On**.
3. Toggle **Off** when done.

### How to Verify With Real Impairment

1. Join the same room in 2–3 tabs and let BWE stabilize for ~10 seconds so remote tiles ramp up.
2. Apply OS-level impairment (or click **Simulate low bandwidth** for a deterministic demo).
3. Observe expected outcomes:
   - Remote video tile resolution drops (e.g., `1280x720` → `640x360` or `320x180`).
   - **AdaptationBadge** flashes at the top of the call view for ~3 seconds showing the transition and reason (e.g., `720p → 180p (bwe 420 kbps)`).
   - **StatsPanel** updates within 2 seconds showing the lower layer, resolution, bitrate, and higher RTT / packet loss %.
   - Server logs print `[adaptation] consumer=<id> layer <from>→<to> reason=...`.
   - Browser console prints `[client][adaptation] layer changed <from> → <to> reason=...`.
4. Remove impairment (or click **Restore auto quality**); once BWE remains above threshold for **2 consecutive 2-second ticks**, the layer upgrades again and the badge flashes the upward transition.

### Expected Localhost / LAN Observation (Post-Stage 5)

In Stage 4, remote tiles were observed at `320x180` because no BWE adaptation loop was running yet and `mediasoup`'s default `initialAvailableOutgoingBitrate` starts at `600 kbps` while simulcast consumers ramp up conservatively. With Stage 5's `2000ms` BWE sampling loop (`transport.availableOutgoingBitrate` fallback) running, healthy localhost/LAN sessions should log the measured BWE estimate and stabilize at a higher layer (up to `1280x720`) once the transport-cc estimate crosses the threshold for 2 consecutive ticks. If a synthetic Chrome tab stays at `320x180` or `640x360`, check the server `[adaptation] sample` log line for the exact `availableOutgoingBitrate` reported on the recv transport (e.g., when fake streams emit low bitrate or idle frames, Chrome/mediasoup keeps BWE below `2.0 Mbps`).

## Stage 8 Verification Matrix (T1–T9)

| ID | Scenario | Command / Method | Result | Notes |
| --- | --- | --- | --- | --- |
| **T1** | 3/4-tab join, leave, rejoin | Headless Chrome CDP (`room-media-4`) | **PASS** | Leave removed Dave's tile in `1789 ms` (`< 2s`); rejoin re-established all 4 playing videos in `4725 ms` (`< 5s`). |
| **T2** | Permission denied (receive-only) | Simulated `NotAllowedError` in 5th tab (`Eve`) | **PASS** | Displayed warning banner (`Camera and microphone permission was denied...`), local `receive-only` badge, and played all 4 remote videos. |
| **T3** | TURN unavailable | `TURN_REST_URL=http://127.0.0.1:1/turn-down` | **PASS** | `GET /turn-credentials` returned `503`, while direct `iceTransportPolicy: 'all'` connections succeeded for all 4 tabs on localhost. **NAT caveat:** On restrictive/symmetric NATs where direct UDP fails, relay is required and calls will fail when TURN is unreachable. |
| **T4** | Simulated low bandwidth | Manual **Simulate low bandwidth** button in footer | **PASS** (real impairment deferred) | Deterministic toggle dropped layer to `low (180p)` and flashed `AdaptationBadge` (`Quality adapted: 360p → 180p (manual override (spatialLayer=0))`). `clumsy` is not installed in this environment, so OS-level packet-shaping verification is deferred; the manual toggle exercises the same layer-switching/badge/logging pipeline. |
| **T5** | Socket disconnect & reconnect | Kill signaling process mid-call, then restart | **PASS** | Fixed in `D-017`. Banner appeared: `"Connection to signaling server lost. Reconnecting…"` (no crash), then updated on reconnect: `"Signaling reconnected, but server room state may have reset. Please click Leave and rejoin to re-establish media."` Rejoining requires manual Leave + rejoin because room state is in memory. |
| **T6** | Invalid JWT (all 4 cases) | `npm run test -w @video-conf/signaling` & `npm run smoke -w @video-conf/signaling` | **PASS** | Distinct codes verified: `unauthorized`, `token-expired`, `wrong-room`, `invalid-token` (malformed + bad signature). Smoke test: **27/27 passed**. |
| **T7** | Room full (Option A) | `npm run room-cap -w @video-conf/signaling` (`signaling/scripts/room-cap-test.mjs`) | **PASS** | 10 concurrent non-media sockets admitted to `room-cap-a`; 11th rejected with `room-full`; closed cleanly with no dangling handles. Secondary test: while all 10 idle sockets stayed joined in `room-cap-a`, a separate 4-tab fake-device call in `room-media-4` flowed audio/video normally. |
| **T8** | Multi-peer media (4 tabs) | Headless Chrome CDP with fake devices (`room-media-4`) | **PASS** | All 4 tabs rendered 4 playing videos (`1280x720` local + 3 remote), Alice had 3 remote audio tracks attached, `StatsPanel` reported live values for all 3 peers (layer, resolution, bitrate, BWE, loss %, jitter buffer, RTT), and `AdaptationBadge` flashed on toggle. |
| **T9** | 5-minute 3-peer soak run | Headless Chrome CDP (`soak-room-t9`, `300s`) | **PASS** | `10/10` 30-second checkpoints healthy (`3` playing videos throughout), `0` console errors, `0` uncaught exceptions, `0` server errors. Remote tiles reached `1280x720` / `960x540` with live auto-adaptation between `high (720p)` and `medium (360p)` (`RTT 1–10 ms`). |

### Option A Room-Cap Limitation

> 10 simultaneous media streams were not stress-tested on a single machine; the room cap was verified with 10 non-media sockets, and multi-peer media was verified with 4–5 tabs. A real 10-media-stream test would need distributed clients or a load-testing setup.

### Playwright Two-Context E2E Test

Run against running signaling (`3001`) and web (`5173`) servers (uses Python Playwright + installed Google Chrome with fake devices):

```powershell
python e2e/two-peers.py --web-url http://localhost:5173 --room e2e-playwright --screenshot e2e/two-peers.png
```

Result: **PASS** — both contexts rendered 2 playing `<video>` elements (`1280x720` + `320x180`), screenshot saved to [two-peers.png](../e2e/two-peers.png), **0 console errors** (after fixing missing favicon 404 in `D-018`).

### Unit Tests

Run all unit tests across workspaces:

```powershell
npm run test
```

- `@video-conf/signaling`: `src/auth.test.ts` (`verifyToken`), `src/rooms.test.ts` (`RoomRegistry`), `src/turn.test.ts` (`normalizeMeteredIceServers`).
- `@video-conf/web`: `src/lib/stats.test.ts` (`parseLatencyStats` / `collectLatencyStats`).

## Fresh-Clone Verification (Stage 10)

Cloned `https://github.com/Moazzam9/video-conf-prototype.git` into an empty temporary directory, created `.env` from `.env.example` (generated random `JWT_SECRET`, placeholder TURN values), and followed the [README.md](../README.md) local setup steps until `/health` returned `200`, the Vite client loaded, and 3 headless Chrome tabs joined and rendered live video:

| Step | Time | Result |
| --- | --- | --- |
| `git clone --depth 1` | `2.9 s` | PASS |
| `npm install` (`--prefer-offline`) | `77.0 s` | PASS |
| Create `.env` from `.env.example` | `< 0.1 s` | PASS |
| `npm run build -w @video-conf/shared` | `16.4 s` | PASS |
| `npm run build -w @video-conf/sfu` | `20.2 s` | PASS |
| Dev servers ready (`/health` 200 + web loaded) | `16.2 s` | PASS |
| 3 tabs joined & rendered playing video (`["1280x720","320x180","320x180"]`) | `~13.6 s` | PASS |
| **Total fresh-clone time** | **`146.3 s` (~2m 26s)** | **PASS (`≤ 300 s` target)** |
