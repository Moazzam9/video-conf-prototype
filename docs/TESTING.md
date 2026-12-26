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
