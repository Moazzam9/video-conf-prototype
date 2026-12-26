import type { RemoteTile } from '../hooks/useRoom';

export type LayerLabel = 'low' | 'medium' | 'high' | 'unknown';

export interface PeerStats {
  userId: string;
  displayName: string;
  layer: LayerLabel;
  resolutionLabel: string;
  resolution: string;
  bitrateKbps: number | null;
  bweKbps: number | null;
  packetLossPct: number | null;
  rttMs: number | null;
  jitterBufferDelayMs: number | null;
  framesPerSecond: number | null;
  framesDropped: number | null;
  hasSample: boolean;
}

interface StatsPanelProps {
  remoteTiles: RemoteTile[];
  peerStats: Record<string, PeerStats>;
  isLowBandwidthSimulated: boolean;
}

function formatLayer(stats: PeerStats): string {
  if (stats.layer === 'unknown') return 'unknown';
  return `${stats.layer} (${stats.resolutionLabel})`;
}

function formatMs(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return '—';
  return `${value.toFixed(1)} ms`;
}

export function StatsPanel({
  remoteTiles,
  peerStats,
  isLowBandwidthSimulated,
}: StatsPanelProps) {
  return (
    <section className="stats-panel" aria-label="Network and media stats">
      <div className="stats-header">
        <h2>Media Stats</h2>
        <span className={`stats-mode ${isLowBandwidthSimulated ? 'stats-mode-manual' : ''}`}>
          Mode: {isLowBandwidthSimulated ? 'Manual low (180p)' : 'Auto (BWE)'}
        </span>
      </div>

      {remoteTiles.length === 0 ? (
        <p className="stats-empty">Waiting for remote participants…</p>
      ) : (
        <div className="stats-table-wrap">
          <table className="stats-table">
            <thead>
              <tr>
                <th>Peer</th>
                <th>Layer</th>
                <th>Resolution</th>
                <th>Bitrate</th>
                <th>BWE</th>
                <th>Packet loss</th>
                <th title="Average time video frames wait in the receiver's jitter buffer before playout (jitterBufferDelay / jitterBufferEmittedCount). Trades latency for smooth playback.">
                  Jitter buffer
                </th>
                <th title="Round-trip time from the nominated ICE candidate pair. Affects interactivity and turn-taking responsiveness.">
                  RTT
                </th>
              </tr>
            </thead>
            <tbody>
              {remoteTiles.map((tile) => {
                const s = peerStats[tile.userId];
                if (!s || !s.hasSample) {
                  return (
                    <tr key={tile.userId}>
                      <td>{tile.displayName}</td>
                      <td>—</td>
                      <td>—</td>
                      <td>—</td>
                      <td>—</td>
                      <td>—</td>
                      <td>—</td>
                      <td>—</td>
                    </tr>
                  );
                }

                return (
                  <tr
                    key={tile.userId}
                    data-fps={s.framesPerSecond ?? ''}
                    data-frames-dropped={s.framesDropped ?? ''}
                  >
                    <td>{s.displayName}</td>
                    <td>{formatLayer(s)}</td>
                    <td>{s.resolution}</td>
                    <td>{s.bitrateKbps !== null ? `${s.bitrateKbps} kbps` : '—'}</td>
                    <td>{s.bweKbps !== null ? `${s.bweKbps} kbps` : '—'}</td>
                    <td>{s.packetLossPct !== null ? `${s.packetLossPct.toFixed(1)}%` : '—'}</td>
                    <td>{formatMs(s.jitterBufferDelayMs)}</td>
                    <td>{formatMs(s.rttMs)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <p className="stats-caption">
        Jitter buffer trades latency for smooth playback; RTT affects interactivity. Target
        one-way latency &lt; 150–200 ms.
      </p>
    </section>
  );
}
