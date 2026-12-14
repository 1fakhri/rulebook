import { useState } from 'react';
import SectionMessage, { SectionMessageAction } from '@atlaskit/section-message';
import { plural } from '../format';

/**
 * "Needs a human": sentences Rulebook couldn't turn into a checkable rule.
 * - Before any rule is drafted (or when asked), the full warning with the list.
 * - Once drafts exist, one quiet line that expands: the sentences are also marked on the left, so the warning
 *   doesn't hold the top of the rules pane for good.
 * Items are page-sourced strings: rendered as React text only, never as HTML.
 */
export function NeedsHuman({ items, onEditPage, collapsed, coverage }: {
  items: string[]; onEditPage?: () => void; collapsed: boolean;
  /** "2 of 8 sentences mapped": the coverage figure leads the collapsed line (taste-4 ruling 3). */
  coverage?: string;
}) {
  const [open, setOpen] = useState(false);
  if (items.length === 0) return collapsed && coverage ? <p className="rb-needs-line">{coverage}</p> : null;
  const count = plural(items.length, 'sentence');
  const list = (
    <ul className="rb-needs-human-list">
      {items.map((item, i) => (
        <li key={i}>{item.replace(/"([^"]*)"/g, '“$1”')}</li>
      ))}
    </ul>
  );
  if (collapsed && !open) {
    return (
      <p className="rb-needs-line">
        <span className="rb-needs-dot" aria-hidden="true" />
        <span>
          {coverage ? `${coverage} · ` : ''}
          {count} {items.length === 1 ? 'needs' : 'need'} a human: Jira can't check {items.length === 1 ? 'it' : 'them'}.{' '}
        </span>
        <button type="button" className="rb-linkish" aria-expanded={false} onClick={() => setOpen(true)}>
          Show {items.length === 1 ? 'it' : 'them'}
        </button>
      </p>
    );
  }
  return (
    <SectionMessage
      appearance="warning"
      title={`${count} ${items.length === 1 ? 'needs' : 'need'} a human`}
      actions={[
        ...(onEditPage ? [<SectionMessageAction key="edit" onClick={onEditPage}>Edit the page</SectionMessageAction>] : []),
        ...(collapsed ? [<SectionMessageAction key="hide" onClick={() => setOpen(false)}>Hide</SectionMessageAction>] : []),
      ]}
    >
      <p className="rb-p">Jira can't check {items.length === 1 ? 'this sentence' : 'these sentences'}. Reword them on the page, or keep them as guidance people apply.</p>
      {list}
    </SectionMessage>
  );
}
