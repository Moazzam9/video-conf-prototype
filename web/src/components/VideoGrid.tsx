import { useEffect, useRef } from 'react';
import type { RemoteTile } from '../hooks/useRoom';
import { attachTrack } from '../lib/media';

interface LocalTileProps {
  displayName: string;
  videoTrack: MediaStreamTrack | null;
  isMuted: boolean;
  isCameraOff: boolean;
  isReceiveOnly: boolean;
}

function LocalVideoTile({
  displayName,
  videoTrack,
  isMuted,
  isCameraOff,
  isReceiveOnly,
}: LocalTileProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    attachTrack(videoTrack, videoRef.current);
  }, [videoTrack]);

  return (
    <article className="video-tile local-tile">
      <video ref={videoRef} autoPlay playsInline muted className={isCameraOff ? 'hidden' : ''} />
      {isCameraOff && (
        <div className="tile-placeholder">{isReceiveOnly ? 'Receive-only' : 'Camera off'}</div>
      )}
      <div className="tile-overlay">
        <span className="tile-name">{displayName} (You)</span>
        <div className="tile-badges">
          {isReceiveOnly && <span className="badge badge-warn">receive-only</span>}
          {isMuted && <span className="badge badge-muted">muted</span>}
          {isCameraOff && !isReceiveOnly && <span className="badge badge-off">camera-off</span>}
        </div>
      </div>
    </article>
  );
}

interface RemoteVideoTileProps {
  tile: RemoteTile;
}

function RemoteVideoTile({ tile }: RemoteVideoTileProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    attachTrack(tile.videoTrack, videoRef.current);
  }, [tile.videoTrack]);

  useEffect(() => {
    attachTrack(tile.audioTrack, audioRef.current);
  }, [tile.audioTrack]);

  const hasVideo = Boolean(tile.videoTrack);
  const hasAudio = Boolean(tile.audioTrack);

  return (
    <article className="video-tile">
      <video ref={videoRef} autoPlay playsInline className={hasVideo ? '' : 'hidden'} />
      <audio ref={audioRef} autoPlay />
      {!hasVideo && (
        <div className="tile-placeholder">
          {tile.connectionState === 'connecting' ? 'Connecting…' : 'No video'}
        </div>
      )}
      <div className="tile-overlay">
        <span className="tile-name">{tile.displayName}</span>
        <div className="tile-badges">
          {tile.connectionState === 'connecting' && (
            <span className="badge badge-warn">connecting</span>
          )}
          {!hasAudio && tile.connectionState === 'connected' && (
            <span className="badge badge-muted">muted</span>
          )}
          {!hasVideo && tile.connectionState === 'connected' && (
            <span className="badge badge-off">camera-off</span>
          )}
        </div>
      </div>
    </article>
  );
}

interface VideoGridProps {
  localDisplayName: string;
  localVideoTrack: MediaStreamTrack | null;
  isMuted: boolean;
  isCameraOff: boolean;
  isReceiveOnly: boolean;
  remoteTiles: RemoteTile[];
}

export function VideoGrid({
  localDisplayName,
  localVideoTrack,
  isMuted,
  isCameraOff,
  isReceiveOnly,
  remoteTiles,
}: VideoGridProps) {
  return (
    <div className="video-grid">
      <LocalVideoTile
        displayName={localDisplayName}
        videoTrack={localVideoTrack}
        isMuted={isMuted}
        isCameraOff={isCameraOff}
        isReceiveOnly={isReceiveOnly}
      />
      {remoteTiles.map((tile) => (
        <RemoteVideoTile key={tile.userId} tile={tile} />
      ))}
    </div>
  );
}
