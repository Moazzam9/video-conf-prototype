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

export function StatsPanel({
  remoteTiles,
  peerStats,
  isLowBandwidthSimulated,
}: StatsPanelProps) {
  if (remoteTiles.length === 0) {
    return (
      <section className="stats-panel" aria-label="Network and media stats">
        <div className="stats-header">
          <h2>Media Stats</h2>
          <span className="stats-mode">
            Mode: {isLowBandwidthSimulated ? 'Manual low (180p)' : 'Auto (BWE)'}
          </span>
        </div>
        <p className="stats-empty">Waiting for remote participants…</p>
      </section>
    );
  }

  return (
    <section className="stats-panel" aria-label="Network and media stats">
      <div className="stats-header">
        <h2>Media Stats</h2>
        <span className={`stats-mode ${isLowBandwidthSimulated ? 'stats-mode-manual' : ''}`}>
          Mode: {isLowBandwidthSimulated ? 'Manual low (180p)' : 'Auto (BWE)'}
        </span>
      </div>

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
              <th>RTT</th>
            </tr>
          </thead>
          <tbody>
            {remoteTiles.map((tile) => {
              const s = peerStats[tile.userId];
              if (!s || !s.hasSample) {
                return (
                  <tr key={tile.userId}>
                    <td>{tile.displayName}</td>
                    <td colSpan={6} className="stats-waiting">
                      waiting for stats…
                    </td>
                  </tr>
                );
              }

              return (
                <tr key={tile.userId}>
                  <td>{s.displayName}</td>
                  <td>{formatLayer(s)}</td>
                  <td>{s.resolution}</td>
                  <td>{s.bitrateKbps !== null ? `${s.bitrateKbps} kbps` : '—'}</td>
                  <td>{s.bweKbps !== null ? `${s.bweKbps} kbps` : '—'}</td>
                  <td>{s.packetLossPct !== null ? `${s.packetLossPct.toFixed(1)}%` : '—'}</td>
                  <td>{s.rttMs !== null ? `${s.rttMs.toFixed(0)} ms` : '—'}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
