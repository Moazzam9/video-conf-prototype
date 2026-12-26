# Walkthrough Notes

## Latency Metrics

The `StatsPanel` polls WebRTC `getStats()` every 2 seconds via [stats.ts](../web/src/lib/stats.ts) and displays two latency proxy metrics per remote peer:

### `jitterBufferDelayMs` (Jitter buffer)

- **Source:** `inbound-rtp` stat where `kind === 'video'` (not a `candidate-pair` field).
- **Formula:** `(jitterBufferDelay / jitterBufferEmittedCount) * 1000` (both cumulative; converted from seconds to milliseconds).
- **What it measures:** The average time decoded video frames sit inside the receiver's jitter buffer before playout. The jitter buffer absorbs packet arrival variance and reordering, **trading added latency for smooth playback**.
- **Why it matters:** High jitter buffer delay causes noticeable lag behind real-time speech/video and, if the buffer must expand rapidly under bursty loss, can produce choppy or garbled playback.
- **Target range:** **`< 100 ms`** under normal network conditions. **`> 150 ms`** indicates network instability, jitter, or packet reordering.

### `rttMs` (RTT)

- **Source:** `candidate-pair` stat where `nominated === true`.
- **Formula:** `currentRoundTripTime * 1000` (converted from seconds to milliseconds).
- **What it measures:** Round-trip network propagation time between the client and the SFU along the active ICE candidate pair — how long a packet takes to travel out and return.
- **Why it matters:** High RTT makes conversational turn-taking feel sluggish, causes users to talk over each other, and degrades feedback loop responsiveness (NACK retransmissions, PLI keyframes, congestion control).
- **Target range:**
  - **`< 150 ms`:** comfortable and natural for interactive calls
  - **`150–300 ms`:** noticeable delay in turn-taking
  - **`> 300 ms`:** feels laggy

### Target One-Way Latency & Proxy Limitations

Overall target **one-way glass-to-glass latency** for interactive video conferencing is **`< 150–200 ms`**.

Both `jitterBufferDelayMs` and `rttMs` are **proxies**, not true end-to-end capture→render latency: they exclude camera capture buffering, encoder/decoder processing time, OS audio/video pipelines, display refresh latency, and the other peer's uplink RTT (since SFU `candidate-pair` RTT only measures one client↔SFU leg). Measuring true end-to-end latency would require embedding a synchronized wall-clock timestamp (or visual barcode/timecode) into the media frame at capture and reading it back at render on the receiver — deliberately out of scope for this prototype.
