import { useState } from 'react';
import SectionMessage, { SectionMessageAction } from '@atlaskit/section-message';

const COLLAPSED = 4;

/**
 * "Needs a human": sentences (or drafted rules) Rulebook couldn't turn into a checkable rule.
 * Items are page-sourced strings: they are rendered as React text children only, never as HTML.
 */
export function NeedsHuman({ items, onEditPage }: { items: string[]; onEditPage?: () => void }) {
  const [open, setOpen] = useState(false);
  if (items.length === 0) return null;
  const shown = open ? items : items.slice(0, COLLAPSED);
  const actions = [
    ...(onEditPage ? [<SectionMessageAction key="edit" onClick={onEditPage}>Edit the page</SectionMessageAction>] : []),
    ...(items.length > COLLAPSED
      ? [
        <SectionMessageAction key="more" onClick={() => setOpen((v) => !v)}>
          {open ? 'Show fewer' : `Show all ${items.length}`}
        </SectionMessageAction>,
      ]
      : []),
  ];
  return (
    <SectionMessage
      appearance="warning"
      title={`${items.length} ${items.length === 1 ? 'item needs' : 'items need'} a human`}
      actions={actions.length ? actions : undefined}
    >
      <p style={{ margin: 0 }}>
        Rulebook couldn't turn these into a rule it can check. Reword them on the page, or keep them as guidance that people apply.
      </p>
      <ul className="rb-needs-human-list">
        {shown.map((item, i) => (
          <li key={i}>{item}</li>
        ))}
      </ul>
    </SectionMessage>
  );
}
