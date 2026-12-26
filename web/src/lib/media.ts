export type LocalMediaResult =
  | {
      ok: true;
      stream: MediaStream;
      videoTrack: MediaStreamTrack | null;
      audioTrack: MediaStreamTrack | null;
    }
  | {
      ok: false;
      error: 'permission-denied' | 'media-unavailable';
      message: string;
    };

export async function requestLocalMedia(): Promise<LocalMediaResult> {
  if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
    return {
      ok: false,
      error: 'media-unavailable',
      message: 'Camera/microphone API is unavailable in this browser context. Continuing in receive-only mode.',
    };
  }

  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { width: 1280, height: 720, frameRate: 30 },
      audio: true,
    });
    const videoTrack = stream.getVideoTracks()[0] ?? null;
    const audioTrack = stream.getAudioTracks()[0] ?? null;
    return { ok: true, stream, videoTrack, audioTrack };
  } catch (err) {
    const name = err instanceof Error ? err.name : '';
    if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
      return {
        ok: false,
        error: 'permission-denied',
        message:
          'Camera and microphone permission was denied. You can still see and hear other participants in receive-only mode.',
      };
    }
    return {
      ok: false,
      error: 'media-unavailable',
      message: `Unable to access camera/microphone (${name || 'unknown error'}). Continuing in receive-only mode.`,
    };
  }
}

export function attachTrack(
  track: MediaStreamTrack | null,
  element: HTMLMediaElement | null,
): void {
  if (!element) return;
  if (!track) {
    element.srcObject = null;
    return;
  }

  const currentStream = element.srcObject;
  if (
    currentStream instanceof MediaStream &&
    currentStream.getTracks().length === 1 &&
    currentStream.getTracks()[0]?.id === track.id
  ) {
    return;
  }

  const stream = new MediaStream([track]);
  element.srcObject = stream;
  void element.play().catch(() => {
    // Ignore autoplay rejections until user gesture or track ready.
  });
}

export function stopStream(stream: MediaStream | null): void {
  if (!stream) return;
  for (const track of stream.getTracks()) {
    track.stop();
  }
}
