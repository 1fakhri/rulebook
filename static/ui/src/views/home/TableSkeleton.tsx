import { SkeletonLine } from '../../components/Skeleton';

/** A table while its rows are on the way (static blocks; stacked like the rows below 600px). */
export function TableSkeleton({ label, columns, rows = 4, tallColumn }: {
  label: string; columns: number; rows?: number;
  /** A column whose loaded cells hold three lines (Decisions' outcome and rule): the rows keep their loaded height (UI gate 2 J-m4). */
  tallColumn?: number;
}) {
  const widths = ['80%', '40%', '30%', '50%', '60%', '35%'];
  return (
    <div className="rb-table-wrap" role="status" aria-label={label}>
      <table className="rb-table rb-table--skeleton" aria-hidden="true">
        <thead>
          <tr>
            {Array.from({ length: columns }, (_, i) => (
              <th key={i}>
                <SkeletonLine width={i === 0 ? 72 : 48} height={10} subtle />
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {Array.from({ length: rows }, (_, r) => (
            <tr key={r}>
              {Array.from({ length: columns }, (_, i) => (
                <td key={i}>
                  {i === tallColumn ? (
                    <div className="rb-stack-100">
                      <SkeletonLine width="70%" height={14} />
                      <SkeletonLine width="35%" height={10} subtle />
                      <SkeletonLine width="90%" height={12} subtle />
                    </div>
                  ) : (
                    <SkeletonLine width={widths[(i + r) % widths.length]} height={12} subtle={i > 0} />
                  )}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
