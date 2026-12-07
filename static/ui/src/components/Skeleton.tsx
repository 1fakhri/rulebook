/** Static skeleton blocks built from the ADS skeleton tokens (no shimmer loop: motion only where it means something). */
export function SkeletonLine({ width = '100%', height = 12, subtle = false }: { width?: number | string; height?: number; subtle?: boolean }) {
  return <span className={`rb-skel${subtle ? ' rb-skel--subtle' : ''}`} style={{ width, height }} aria-hidden="true" />;
}

/** A rule card while its content is on the way. */
export function CardSkeleton({ label = 'Loading rule', chip }: { label?: string; chip?: string }) {
  return (
    <div className="rb-card" role="status" aria-label={label}>
      <div className="rb-card-head">
        <span className="rb-row">
          {chip ? (
            <span className="rb-pq-chip" aria-hidden="true">
              {chip}
            </span>
          ) : (
            <SkeletonLine width={28} height={20} />
          )}
          <SkeletonLine width={52} height={16} subtle />
        </span>
        <SkeletonLine width={120} height={24} subtle />
      </div>
      <div className="rb-stack-100">
        <SkeletonLine width="92%" height={14} />
        <SkeletonLine width="64%" height={14} />
      </div>
    </div>
  );
}

/** The byline's 3-line skeleton. */
export function LinesSkeleton({ lines = 3, label = 'Loading Rulebook' }: { lines?: number; label?: string }) {
  const widths = ['70%', '92%', '56%', '84%'];
  return (
    <div className="rb-stack-100" role="status" aria-label={label}>
      {Array.from({ length: lines }, (_, i) => (
        <SkeletonLine key={i} width={widths[i % widths.length]} height={i === 0 ? 16 : 12} subtle={i > 0} />
      ))}
    </div>
  );
}
