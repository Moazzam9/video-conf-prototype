# Deployment Guide (Render — Option A Single Service)

This prototype deploys as **one Render web service** (`render.yaml`): Fastify serves the built React client (`web/dist`) via `@fastify/static`, handles `/health`, `/ready`, `/auth/token`, and `/turn-credentials`, attaches Socket.IO at `/socket.io`, and hosts the `mediasoup` SFU worker in-process (`D-020`).

Same-origin hosting removes cross-origin CORS friction and lets the client use relative URLs (`VITE_API_URL=""`).

---

## Prerequisites

- A **Render** account (free tier works for blueprint setup and smoke verification; see limitations below).
- A **Metered** TURN account with a **rotated `TURN_API_KEY`** ready (never commit it or paste it into chat).
- This **GitHub repository** connected to your Render account.

---

## Step-by-Step Render Setup

1. **Create a Web Service from Blueprint:**
   - Log in to the Render dashboard → **New** → **Blueprint** (or **Web Service** → connect this GitHub repo).
   - Select the `video-conf-prototype` repository; Render detects [render.yaml](../render.yaml) automatically.
   - Confirm:
     - Runtime: `Node`
     - Plan: `Free`
     - Build Command: `npm ci --include=dev && npm run build`
     - Start Command: `node signaling/dist/index.js`
     - Health Check Path: `/health`

2. **Fill the `sync: false` Environment Variables in the Render Dashboard:**
   Enter these directly in Render (**never** paste secrets into chat or git):

   | Env Var | Value / Example | Where to get it |
   | --- | --- | --- |
   | `JWT_SECRET` | 64-char random hex string | Run `openssl rand -hex 32` (or `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`) locally and paste into Render. |
   | `TURN_REST_URL` | `https://<your-app>.metered.live/api/v1/turn/credentials` | Metered dashboard (do **not** include `?apiKey=`). |
   | `TURN_API_KEY` | `<rotated-key>` | Metered dashboard after rotating your API key. |
   | `CORS_ORIGIN` | `https://<your-service>.onrender.com` | The URL Render assigns after creating the service (update & redeploy once known). |
   | `WEB_ORIGIN` | `https://<your-service>.onrender.com` | Same deployed URL as `CORS_ORIGIN`. |
   | `MEDIASOUP_ANNOUNCED_IP` | `<public-egress-ip>` | Render service → **Networking** / outbound IPs (see caveat below). |

   Non-secret vars pre-filled by `render.yaml`: `NODE_ENV=production`, `JWT_TTL_SECONDS=900`, `TURN_TTL_SECONDS=600`, `MEDIASOUP_LISTEN_IP=0.0.0.0`, `MEDIASOUP_MIN_PORT=40000`, `MEDIASOUP_MAX_PORT=40100`, `MEDIASOUP_ENABLE_UDP=false`, `VITE_API_URL=""`. Leave `PORT` unset — Render injects it automatically.

3. **Deploy:**
   - Click **Apply** / **Create Web Service**.
   - First build compiles `mediasoup` (or downloads its prebuilt Linux worker) and builds all four workspaces (~2–4 minutes).

4. **Wait for Health Check:**
   - Wait until Render reports **Live** (polls `GET /health` → `200 {"status":"ok"}`).

5. **Open the Deployed URL & Verify 3 Tabs:**
   - Open `https://<your-service>.onrender.com` in 3 tabs (or use Chrome fake-device flags from [DEMO.md](./DEMO.md)), join the same room, and verify video flows and `StatsPanel` populates.

---

## Post-Deploy Verification Commands

Replace `<url>` with your Render service URL:

```bash
curl -i https://<url>/health
curl -i https://<url>/ready
```

Expected:
- `/health` → `HTTP 200`, `{"status":"ok"}`
- `/ready` → `HTTP 200`, `{"status":"ok","workerPid":<pid>}` (returns `503` if the mediasoup worker is down or router probing fails)
- Opening `https://<url>` in 3 browser tabs serves the React app and connects Socket.IO to the same origin.

---

## Important Render / Media Caveats

### UDP Restriction (`MEDIASOUP_ENABLE_UDP=false` by default)

- **UDP enabled (`true`):** Lowest latency direct media paths, **but may fail on Render's free tier** because arbitrary inbound UDP port ranges (`40000–40100`) are commonly blocked.
- **UDP disabled (`false`, default in `render.yaml`):** Transports listen on **TCP only** (`enableUdp: false, enableTcp: true`). Media relies on TCP and/or TURN relay (`turns:` over TLS/443), adding some latency but working reliably on restricted hosts.
- To enable UDP in production, upgrade to a paid plan or host supporting open UDP port ranges (e.g., Fly.io, AWS EC2, Hetzner, or a dedicated SFU node) and verify the firewall allows `MEDIASOUP_MIN_PORT–MEDIASOUP_MAX_PORT`.

### `MEDIASOUP_ANNOUNCED_IP`

`MEDIASOUP_ANNOUNCED_IP` is the IP address `mediasoup` writes into ICE candidates so clients know where to send media. On Render, you do not control a static VM IP directly:
- Check your service's outbound/public IP list under **Networking** in the Render dashboard and set `MEDIASOUP_ANNOUNCED_IP` to it when reachable.
- If using TCP-only + **TURN relay fallback** (`ICE: relay`), clients send media through the Metered TURN relay, making direct reachability via `MEDIASOUP_ANNOUNCED_IP` less critical. Note that Render free-tier web services only expose HTTP/HTTPS externally (ports `80`/`443`), so raw direct media ports `40000–40100` may be unreachable without a VM/container host that exposes those ports.

### Free-Tier Limits & Cold Starts

- **Idle sleep:** Render free-tier services spin down after ~15 minutes of inactivity. The first request after sleep incurs a **cold start (~30–60 s)** while the container boots and starts the `mediasoup` worker.
- **Bandwidth & CPU:** Free tier has modest CPU and outbound egress limits; best suited for short 2–3 peer demos rather than sustained multi-room traffic.
- **Node version:** Local dev used Node `v20.19.5` + `mediasoup@3.19.3` (`D-011`). Render's default Node version may be Node 22+; if you see an `engines` warning, either pin `NODE_VERSION=20.19.5` in Render or upgrade `mediasoup` to `3.40+` when ready.

---

## Rollback

In the Render dashboard → your service → **Events** (or **Deploys**) → select the previous known-good deploy → click **Rollback to this deploy**. Render restores the prior build artifact without touching your environment variables.
