# Live Demo Guide

Exact steps to reproduce the 3-tab demo locally.

## 1. Start Both Servers

From the repo root (assuming `npm install` and `.env` are already set up — see [README.md](../README.md)):

```powershell
# Build workspace libraries used by signaling
npm run build -w @video-conf/shared && npm run build -w @video-conf/sfu

# Terminal 1 — Signaling + mediasoup SFU (port 3001)
npm run dev -w @video-conf/signaling

# Terminal 2 — React + Vite client (port 5173)
npm run dev -w @video-conf/web
```

Confirm `http://localhost:3001/health` returns `{"status":"ok"}` and Terminal 1 logs `"mediasoup worker started"` with a `workerPid`.

## 2. Launch 3 Tabs With Fake Media Devices

Avoid physical webcam contention by starting Chrome with synthetic audio/video streams:

**Windows (PowerShell):**
```powershell
& "C:\Program Files\Google\Chrome\Application\chrome.exe" `
  --use-fake-device-for-media-stream `
  --use-fake-ui-for-media-stream `
  --user-data-dir="$env:TEMP\chrome-vc-demo" `
  http://localhost:5173
```

**macOS:**
```bash
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
  --use-fake-device-for-media-stream \
  --use-fake-ui-for-media-stream \
  --user-data-dir=/tmp/chrome-vc-demo \
  http://localhost:5173
```

**Linux:**
```bash
google-chrome \
  --use-fake-device-for-media-stream \
  --use-fake-ui-for-media-stream \
  --user-data-dir=/tmp/chrome-vc-demo \
  http://localhost:5173
```

Open 3 tabs to `http://localhost:5173` and join the **same room ID** (e.g., `demo-room`) as `Alice`, `Bob`, and `Carol`. Leave **ICE transport policy** on `all (default)`.

## 3. Walk Through the Features

1. **Video grid:** Confirm each tab shows 3 playing video tiles (1 local + 2 remote).
2. **Stats panel:** Wait ~4 seconds and point out the **Media Stats** table below the grid updating every 2 seconds — layer, resolution, bitrate, BWE, packet loss %, **Jitter buffer**, and **RTT** (hover over column headers to show tooltips).
3. **Trigger adaptation:** Click **Simulate low bandwidth** in the footer.
   - **AdaptationBadge** flashes at the top of the call view for ~3 seconds: `Quality adapted: <from> → 180p (manual override (spatialLayer=0))`.
   - **StatsPanel** switches mode to `Manual low (180p)` and drops remote rows to `low (180p)` / `320x180`.
   - Open DevTools Console (`F12`) to show `[client][adaptation] layer changed ...` alongside `[adaptation]` in Terminal 1.
4. **Restore auto quality:** Click **Restore auto quality**; auto BWE resumes (`Auto (BWE)`) and upgrades once BWE stays above threshold for 2 consecutive 2-second ticks.
5. **Media toggles & leave/rejoin:** Toggle **Mute** / **Camera off** to show local tile badges; click **Leave** on one tab (tile disappears in `< 2 s`) and rejoin (`< 5 s`).

---

## Troubleshooting

| Issue | Likely Cause & Fix |
| --- | --- |
| **Port `5173` in use** | Vite uses `strictPort: true`. Close the previous Vite process (`Ctrl+C`) or find & stop it (`Get-NetTCPConnection -LocalPort 5173` on Windows, `lsof -i :5173` on macOS/Linux). |
| **Camera access denied** | Expected if permission was blocked without `--use-fake-ui-for-media-stream`: the client shows a warning banner and continues in **receive-only** mode. To re-enable media, allow camera/mic permissions in the browser address bar and rejoin. |
| **Signaling server not started** | Join fails with `Failed to fetch` or socket timeout. Start Terminal 1 (`npm run dev -w @video-conf/signaling`) and confirm `http://localhost:3001/health` returns `{"status":"ok"}`. If you pulled changes in `shared/` or `sfu/`, rebuild them first. |
| **`.env` missing TURN credentials** | Direct localhost calls (`ICE: all`) still work without TURN. Selecting `ICE: relay` fails loudly (`HTTP 503 turn-unavailable`) until `TURN_REST_URL` (no `?apiKey=`) and `TURN_API_KEY` are set in `.env` and the signaling server is restarted. Also note: on localhost with `MEDIASOUP_ANNOUNCED_IP=127.0.0.1`, public TURN servers cannot route packets back to loopback. |
| **Fake devices not working** | Chrome ignores `--use-fake-device-for-media-stream` if an existing Chrome instance already owns the profile. Always pass a fresh `--user-data-dir=...` flag (or quit all Chrome windows first) when launching the test browser. |
