export interface AdaptationNotice {
  id: number;
  fromLabel: string;
  toLabel: string;
  reason: string;
}

interface AdaptationBadgeProps {
  notice: AdaptationNotice | null;
}

export function AdaptationBadge({ notice }: AdaptationBadgeProps) {
  if (!notice) return null;

  return (
    <div className="adaptation-badge" role="status" aria-live="polite">
      <span className="adaptation-dot" aria-hidden="true" />
      <span>
        Quality adapted: <strong>{notice.fromLabel}</strong> → <strong>{notice.toLabel}</strong> (
        {notice.reason})
      </span>
    </div>
  );
}
