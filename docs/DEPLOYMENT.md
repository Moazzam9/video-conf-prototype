# Deployment Guide (Generic Linux VPS / VM)

This prototype runs as a **single Node.js process**: Fastify serves the built React client (`web/dist`) via `@fastify/static`, handles `/health`, `/ready`, `/auth/token`, and `/turn-credentials`, attaches Socket.IO at `/socket.io`, and hosts the `mediasoup` SFU worker in-process (`D-020`).

Same-origin hosting avoids cross-origin CORS issues and lets the client use relative URLs (`VITE_API_URL=""` during production builds).

---

## Supported Deployment Target

Any standard **Linux VM / VPS** (for example, Ubuntu 22.04 LTS or 24.04 LTS) with:

- **Public IPv4 address** reachable from the internet
- **Root / `sudo` access** (for firewall rules, Node setup, and TLS reverse proxy)
- **UDP and TCP ports `40000–40100` open** for `mediasoup` WebRTC media
- **TCP port `443` open** (and `80` for ACME HTTP challenges) for HTTPS/WSS via a reverse proxy such as **Caddy** or **Nginx**
- **`MEDIASOUP_ANNOUNCED_IP`** set to the VM's public IPv4 address
- **`MEDIASOUP_ENABLE_UDP=true`**
- **Node.js `20.19.5`** (`mediasoup@3.19.3` requires Node 20; **Node 22 LTS + `mediasoup` 3.40+** is the production upgrade path per `D-011`)

---

## Known Limitations on Free-Tier PaaS Platforms

Most free-tier PaaS platforms do not expose the UDP port range required for WebRTC media traffic, and some impose build memory limits that prevent compiling or installing native media dependencies (such as mediasoup). This prototype therefore targets a standard Linux VPS / VM deployment rather than a free-tier PaaS platform.

*(If you must run on a host without open UDP ports, setting `MEDIASOUP_ENABLE_UDP=false` enables TCP-only transports alongside TURN relay fallback, at the cost of higher latency and relay bandwidth usage.)*

---

## Step-by-Step Ubuntu VPS Deployment

### 1. SSH in and install Node `20.19.5` via `nvm`

```bash
ssh <user>@<vm-public-ipv4>

curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.1/install.sh | bash
source ~/.bashrc

nvm install 20.19.5
nvm use 20.19.5
node -v   # expects v20.19.5
```

### 2. Clone the repo and build (memory-safe sequential build)

```bash
git clone https://github.com/Moazzam9/video-conf-prototype.git
cd video-conf-prototype

npm ci --include=dev --no-audit --no-fund
NODE_OPTIONS="--max-old-space-size=2048" npm run build -w @video-conf/shared
NODE_OPTIONS="--max-old-space-size=2048" npm run build -w @video-conf/sfu
NODE_OPTIONS="--max-old-space-size=2048" npm run build -w @video-conf/signaling
NODE_OPTIONS="--max-old-space-size=2048" npm run build -w @video-conf/web
```

### 3. Configure `.env`

```bash
cp .env.example .env
chmod 600 .env
```

Generate a strong `JWT_SECRET` locally:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Edit `.env` and set the production values:

```env
NODE_ENV=production
PORT=3001
CORS_ORIGIN=https://your-domain.example
WEB_ORIGIN=https://your-domain.example

JWT_SECRET=<64-char-random-hex>
JWT_TTL_SECONDS=900

TURN_REST_URL=https://<your-app>.metered.live/api/v1/turn/credentials
TURN_API_KEY=<your-rotated-turn-api-key>
TURN_TTL_SECONDS=600

MEDIASOUP_LISTEN_IP=0.0.0.0
MEDIASOUP_ANNOUNCED_IP=<vm-public-ipv4>
MEDIASOUP_MIN_PORT=40000
MEDIASOUP_MAX_PORT=40100
MEDIASOUP_ENABLE_UDP=true

VITE_API_URL=
```

*(Never commit `.env` or share secrets in logs/chat. Leaving `VITE_API_URL` empty keeps client API and Socket.IO calls same-origin.)*

### 4. Configure the firewall

Allow SSH, HTTP/HTTPS, and the `mediasoup` UDP/TCP media port range (both in `ufw` on the VM and in any upstream cloud/network firewall):

```bash
sudo ufw allow 22/tcp
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw allow 40000:40100/udp
sudo ufw allow 40000:40100/tcp
sudo ufw enable
sudo ufw status
```

### 5. Install and configure Caddy for HTTPS/WSS

```bash
sudo apt-get update
sudo apt-get install -y debian-keyring debian-archive-keyring apt-transport-https curl
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | sudo gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | sudo tee /etc/apt/sources.list.d/caddy-stable.list
sudo apt-get update
sudo apt-get install -y caddy
```

Replace `/etc/caddy/Caddyfile`:

```caddyfile
your-domain.example {
  reverse_proxy 127.0.0.1:3001
}
```

Reload Caddy (automatically provisions TLS certificates):

```bash
sudo systemctl reload caddy
```

### 6. Start the server

Run directly to verify:

```bash
node signaling/dist/index.js
```

For persistent operation across reboots, run it under `systemd` (e.g., `/etc/systemd/system/video-conf.service` with `Restart=always`, `EnvironmentFile=/path/to/video-conf-prototype/.env`, and `ExecStart=/path/to/node /path/to/video-conf-prototype/signaling/dist/index.js`) or a process manager such as `pm2`.

---

## Post-Deploy Verification

```bash
curl -i https://your-domain.example/health
curl -i https://your-domain.example/ready
```

Expected:
- `/health` → `HTTP 200`, `{"status":"ok"}`
- `/ready` → `HTTP 200`, `{"status":"ok","workerPid":<pid>}` (returns `503` if the `mediasoup` worker is down or router probing fails)
- Opening `https://your-domain.example` in 3 browser tabs serves the React app, connects Socket.IO to the same origin, plays live video/audio, and populates `StatsPanel`.

---

## Rollback

Check out the previous known-good git commit, rebuild the four workspaces sequentially, and restart the Node process:

```bash
git checkout <previous-commit-sha>
npm ci --include=dev --no-audit --no-fund
NODE_OPTIONS="--max-old-space-size=2048" npm run build -w @video-conf/shared
NODE_OPTIONS="--max-old-space-size=2048" npm run build -w @video-conf/sfu
NODE_OPTIONS="--max-old-space-size=2048" npm run build -w @video-conf/signaling
NODE_OPTIONS="--max-old-space-size=2048" npm run build -w @video-conf/web
sudo systemctl restart video-conf
```
