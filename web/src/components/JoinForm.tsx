import { useState, type FormEvent } from 'react';

interface JoinFormProps {
  isJoining: boolean;
  onJoin: (input: {
    displayName: string;
    roomId: string;
    iceTransportPolicy: RTCIceTransportPolicy;
  }) => void;
}

export function JoinForm({ isJoining, onJoin }: JoinFormProps) {
  const [displayName, setDisplayName] = useState('');
  const [roomId, setRoomId] = useState('demo-room');
  const [iceTransportPolicy, setIceTransportPolicy] = useState<RTCIceTransportPolicy>('all');
  const [validationError, setValidationError] = useState<string | null>(null);

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const cleanName = displayName.trim();
    const cleanRoom = roomId.trim();

    if (!cleanName) {
      setValidationError('Please enter a display name.');
      return;
    }
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(cleanRoom)) {
      setValidationError('Room ID must be 1–64 chars (letters, numbers, underscores, hyphens).');
      return;
    }

    setValidationError(null);
    onJoin({ displayName: cleanName, roomId: cleanRoom, iceTransportPolicy });
  };

  return (
    <section className="join-card">
      <h1>Join a Room</h1>
      <p className="subtitle">SFU video conference prototype (mediasoup + simulcast)</p>

      <form onSubmit={handleSubmit} className="join-form">
        <label>
          <span>Display name</span>
          <input
            type="text"
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            placeholder="e.g. Alice"
            maxLength={64}
            autoFocus
            disabled={isJoining}
          />
        </label>

        <label>
          <span>Room ID</span>
          <input
            type="text"
            value={roomId}
            onChange={(e) => setRoomId(e.target.value)}
            placeholder="demo-room"
            maxLength={64}
            disabled={isJoining}
          />
        </label>

        <label>
          <span>ICE transport policy</span>
          <select
            value={iceTransportPolicy}
            onChange={(e) =>
              setIceTransportPolicy(e.target.value === 'relay' ? 'relay' : 'all')
            }
            disabled={isJoining}
          >
            <option value="all">all (default)</option>
            <option value="relay">relay (TURN only)</option>
          </select>
          <span className="field-help">
            <code>all</code> exposes host and srflx candidates (lowest latency).{' '}
            <code>relay</code> hides local IPs but forces TURN (cost + latency).
          </span>
        </label>

        {validationError && <p className="inline-error">{validationError}</p>}

        <button type="submit" className="btn btn-primary" disabled={isJoining}>
          {isJoining ? 'Joining…' : 'Join room'}
        </button>
      </form>
    </section>
  );
}
