import { AdaptationBadge } from './components/AdaptationBadge';
import { JoinForm } from './components/JoinForm';
import { StatsPanel } from './components/StatsPanel';
import { VideoGrid } from './components/VideoGrid';
import { useRoom } from './hooks/useRoom';

export function App() {
  const room = useRoom();

  return (
    <div className="app-shell">
      <header className="app-header">
        <div className="brand">video-conf</div>
        {room.status === 'in-call' && room.localUser && (
          <div className="room-meta">
            Room: <strong>{room.localUser.roomId}</strong> ·{' '}
            <span>{room.remoteTiles.length + 1} participant(s)</span> ·{' '}
            <span>ICE: {room.iceTransportPolicy}</span>
          </div>
        )}
      </header>

      {room.error && (
        <div className="banner banner-error" role="alert">
          <span>{room.error}</span>
          <button type="button" className="banner-dismiss" onClick={room.clearError}>
            Dismiss
          </button>
        </div>
      )}

      {room.reconnectNotice && room.status === 'in-call' && (
        <div
          className={`banner ${room.isReconnecting ? 'banner-warn' : 'banner-error'}`}
          role="status"
          data-testid="reconnect-banner"
        >
          <span>{room.reconnectNotice}</span>
        </div>
      )}

      {room.permissionNotice && room.status === 'in-call' && (
        <div className="banner banner-warn" role="status">
          <span>{room.permissionNotice}</span>
        </div>
      )}

      <main className="app-main">
        {(room.status === 'idle' || room.status === 'joining' || room.status === 'error') && (
          <JoinForm isJoining={room.status === 'joining'} onJoin={(v) => void room.joinRoom(v)} />
        )}

        {room.status === 'in-call' && room.localUser && (
          <>
            <AdaptationBadge notice={room.latestAdaptation} />
            <VideoGrid
              localDisplayName={room.localUser.displayName}
              localVideoTrack={room.localVideoTrack}
              isMuted={room.isMuted}
              isCameraOff={room.isCameraOff}
              isReceiveOnly={room.isReceiveOnly}
              remoteTiles={room.remoteTiles}
            />
            <StatsPanel
              remoteTiles={room.remoteTiles}
              peerStats={room.peerStats}
              isLowBandwidthSimulated={room.isLowBandwidthSimulated}
            />
          </>
        )}
      </main>

      {room.status === 'in-call' && (
        <footer className="control-bar">
          <button
            type="button"
            className={`btn ${room.isMuted ? 'btn-toggle-off' : 'btn-secondary'}`}
            onClick={room.toggleMute}
            disabled={room.isReceiveOnly}
          >
            {room.isMuted ? 'Unmute' : 'Mute'}
          </button>
          <button
            type="button"
            className={`btn ${room.isCameraOff ? 'btn-toggle-off' : 'btn-secondary'}`}
            onClick={room.toggleCamera}
            disabled={room.isReceiveOnly}
          >
            {room.isCameraOff ? 'Camera on' : 'Camera off'}
          </button>
          <button
            type="button"
            data-testid="toggle-low-bw"
            className={`btn ${room.isLowBandwidthSimulated ? 'btn-sim-active' : 'btn-secondary'}`}
            onClick={() => void room.toggleLowBandwidth()}
          >
            {room.isLowBandwidthSimulated ? 'Restore auto quality' : 'Simulate low bandwidth'}
          </button>
          <button type="button" className="btn btn-danger" onClick={() => void room.leaveRoom()}>
            Leave
          </button>
        </footer>
      )}
    </div>
  );
}
