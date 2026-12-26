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
