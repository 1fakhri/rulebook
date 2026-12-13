import type { ComponentProps } from 'react';
import AkLozenge from '@atlaskit/lozenge';

/**
 * The ADS Lozenge, subtle and with no border (taste-1 ruling 4). @atlaskit/lozenge 17 outlines its subtle appearance
 * with a 1px `--border-color`; the wrapper's class clears it (styles.css `.rb-lozenge`), so the tint and the label are
 * the cue, as in ADS's default. Always a text label.
 */
export function Lozenge(props: ComponentProps<typeof AkLozenge>) {
  return (
    <span className="rb-lozenge">
      <AkLozenge {...props} />
    </span>
  );
}
