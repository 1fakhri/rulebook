import { SkeletonLine } from './Skeleton';

/** One figure of a summary: the number, and what it counts. */
export type Stat = { value: number; label: string; key?: string };

/**
 * A summary as an inline stat row (taste-5 ruling 2): each item a number in font.heading.medium with a font.body.small
 * label under it, set apart by spacing only. No cards, no borders, no backgrounds (the design direction's "no stat
 * cards" stands). A list whose items read number first, as the sentence did ("2 of 3 policies in force", "3 blocked").
 */
export function StatRow({ stats, label }: { stats: Stat[]; label: string }) {
  return (
    <ul className="rb-stats" aria-label={label}>
      {stats.map((s) => (
        <li key={s.key ?? s.label} className="rb-stat">
          <span className="rb-stat-value">{s.value.toLocaleString('en-US')}</span> <span className="rb-stat-label">{s.label}</span>
        </li>
      ))}
    </ul>
  );
}

/** The stat row's place while its figures load, so what sits under it doesn't jump. */
export function StatRowSkeleton({ items = 3 }: { items?: number }) {
  return (
    <div className="rb-stats" aria-hidden="true">
      {Array.from({ length: items }, (_, i) => (
        <div key={i} className="rb-stat rb-stat--skel">
          <SkeletonLine width={28} height={16} subtle />
          <SkeletonLine width={i === 0 ? 120 : 64} height={10} subtle />
        </div>
      ))}
    </div>
  );
}
