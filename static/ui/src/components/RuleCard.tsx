import { forwardRef, useEffect, useState } from 'react';
import Button from '@atlaskit/button/new';
import StatusErrorIcon from '@atlaskit/icon/core/status-error';
import { token } from '@atlaskit/tokens';
import { NUMERIC_WORD_OPS, OP_WORDS, ruleSentence, type WordOp } from '../../../../src/domain/ruleWords';
import { STATUS_LABEL } from '../format';
import { wordDiff } from '../textDiff';
import type { Catalogs, ConditionView, FieldError, Op, Result, RulePatch, RuleView } from '../types';
import { QuoteChip } from './PolicyQuote';
import { RuleSentence, type TokenPart } from './RuleSentence';
import { TokenEditor, type Choice } from './TokenEditor';

type CondKind = 'conditions' | 'exceptions';

export type RuleCardProps = {
  rule: RuleView;
  /** Catalogs for the inline editors; null renders the rule read-only. */
  catalogs: Catalogs | null;
  highlighted: boolean;
  /** Problems found on load (a field, transition or group no longer in the catalogs). */
  mappingProblems: FieldError[];
  /** The rule in force this one replaces (same first sentence): the card shows what changed. */
  previous?: RuleView;
  onCiteClick: (sentenceId: string) => void;
  onSave: (patch: RulePatch) => Promise<Result<RuleView>>;
  onApprove?: () => Promise<Result<unknown>>;
  onRemove?: () => Promise<Result<unknown>>;
  /** Tells the editor when the card holds an edit that failed: it is then neither counted nor approvable. */
  onInvalidChange?: (invalid: boolean) => void;
};

const ALL_OPS: WordOp[] = ['>', '>=', '<', '<=', '=', '!=', 'in'];

/** Value text -> the value for this op ("in" takes a comma-separated list; numeric ops take a number). */
function parseValue(raw: string, op: Op): ConditionView['value'] {
  if (op === 'in') return raw.split(',').map((s) => s.trim()).filter(Boolean);
  if (NUMERIC_WORD_OPS.includes(op)) {
    const n = Number(raw.replace(/[,$\s]/g, ''));
    return Number.isFinite(n) && raw.trim() !== '' ? n : raw;
  }
  return raw.trim();
}

/** "When Amount is over $300" with the change from the rule in force struck and underlined. */
function ChangeLine({ before, after }: { before: string; after: string }) {
  if (before === after) return null;
  return (
    <p className="rb-rule-change">
      <span className="rb-rule-change-label">Changes from the rule in force: </span>
      {wordDiff(before, after).map((p, i) =>
        p.kind === 'same' ? (
          <span key={i}>{p.text}</span>
        ) : p.kind === 'del' ? (
          <del key={i} className="rb-del">
            <span className="rb-visually-hidden">removed: </span>
            {p.text}
          </del>
        ) : (
          <ins key={i} className="rb-ins">
            <span className="rb-visually-hidden">added: </span>
            {p.text}
          </ins>
        ),
      )}
    </p>
  );
}

/** The rule as the refused edit would have made it (names from the catalogs or the rule itself). */
function withPatch(rule: RuleView, patch: RulePatch, catalogs: Catalogs | null): RuleView {
  const name = (id: string, fallback: string) => catalogs?.fields.find((f) => f.id === id)?.name ?? fallback;
  const conds = (list: RuleView['conditions'], next?: RulePatch['conditions']) =>
    next ? next.map((c, i) => ({ ...c, fieldName: name(c.fieldId, list[i]?.fieldName ?? c.fieldId) })) : list;
  const t = patch.scope?.transitionId ? catalogs?.transitions.find((x) => x.id === patch.scope!.transitionId) : undefined;
  return {
    ...rule,
    conditions: conds(rule.conditions, patch.conditions),
    exceptions: conds(rule.exceptions, patch.exceptions),
    requirement: { ...rule.requirement, ...patch.requirement },
    scope: { ...rule.scope, ...(t ? { transitionId: t.id, transitionName: t.name } : {}), ...(patch.scope?.issueTypeOrRequestType !== undefined ? { issueTypeOrRequestType: patch.scope.issueTypeOrRequestType } : {}) },
  };
}

/** A drafted rule in THE rule sentence; each word is an inline editor when the rule is editable. */
export const RuleCard = forwardRef<HTMLDivElement, RuleCardProps>(function RuleCard(
  { rule, catalogs, highlighted, mappingProblems, previous, onCiteClick, onSave, onApprove, onRemove, onInvalidChange },
  ref,
) {
  const editable = !!catalogs && rule.status === 'draft';
  const [saving, setSaving] = useState(false);
  const [busy, setBusy] = useState<'approve' | 'remove' | null>(null);
  const [error, setError] = useState<{ message: string; fields: FieldError[]; fromEdit: boolean; patch?: RulePatch } | null>(null);

  // A new rule from the server clears an edit error; tell the editor whether this card can be approved.
  useEffect(() => setError(null), [rule]);
  const editFailed = !!error?.fromEdit;
  useEffect(() => onInvalidChange?.(editFailed), [editFailed, onInvalidChange]);

  const problems = [...mappingProblems, ...(error?.fields ?? [])];
  const invalid = (path: string) => problems.some((p) => p.path === path || p.path.startsWith(`${path}.`));

  const save = async (patch: RulePatch) => {
    setSaving(true);
    setError(null);
    const res = await onSave(patch);
    setSaving(false);
    if (!res.ok) setError({ message: res.error, fields: res.fieldErrors ?? [], fromEdit: true, patch });
  };
  const act = async (kind: 'approve' | 'remove', fn?: () => Promise<Result<unknown>>) => {
    if (!fn) return;
    setBusy(kind);
    setError(null);
    const res = await fn();
    setBusy(null);
    if (!res.ok) setError({ message: res.error, fields: res.fieldErrors ?? [], fromEdit: false });
  };

  const fieldChoices: Choice[] = (catalogs?.fields ?? []).map((f) => ({ label: f.name, value: f.id }));
  const fieldType = (id: string) => catalogs?.fields.find((f) => f.id === id)?.type;
  const conditionsPatch = (kind: CondKind, i: number, next: Partial<ConditionView>): RulePatch => ({
    [kind]: rule[kind].map((c, j) => {
      const merged = j === i ? { ...c, ...next } : c;
      return { fieldId: merged.fieldId, op: merged.op, value: merged.value };
    }),
  });
  const groupChoices: Choice[] = (catalogs?.groups ?? []).map((g) => ({ label: g, value: g }));
  const transitionChoices: Choice[] = (catalogs?.transitions ?? [])
    .filter((t, i, all) => all.findIndex((x) => x.id === t.id) === i)
    .map((t) => ({ label: t.name, value: t.id }));
  const typeChoices: Choice[] = [{ label: 'any issue type', value: '' }, ...(catalogs?.issueTypes ?? []).map((t) => ({ label: t, value: t }))];

  const renderToken = (p: TokenPart, key: string) => {
    const slot = p.slot;
    if ('index' in slot) {
      const kind = slot.area;
      const i = slot.index;
      const c = rule[kind][i];
      const what = `${kind === 'conditions' ? 'condition' : 'exception'} ${i + 1}`;
      const path = `${kind}.${i}`;
      if (slot.part === 'field') {
        return (
          <TokenEditor
            key={key}
            kind="menu"
            label={`Field for ${what}`}
            text={p.text}
            invalid={invalid(`${path}.fieldId`)}
            choices={fieldChoices.length ? fieldChoices : [{ label: c.fieldName, value: c.fieldId }]}
            value={c.fieldId}
            onPick={(id) => {
              const op: Op = fieldType(id) !== 'number' && NUMERIC_WORD_OPS.includes(c.op) ? '=' : c.op;
              void save(conditionsPatch(kind, i, { fieldId: id, op }));
            }}
          />
        );
      }
      if (slot.part === 'op') {
        const ops = fieldType(c.fieldId) === 'number' ? ALL_OPS : ALL_OPS.filter((o) => !NUMERIC_WORD_OPS.includes(o));
        return (
          <TokenEditor
            key={key}
            kind="menu"
            label={`Comparison for ${what}`}
            text={p.text}
            invalid={invalid(`${path}.op`)}
            choices={ops.map((o) => ({ label: OP_WORDS[o], value: o }))}
            value={c.op}
            onPick={(v) => {
              const op = v as Op;
              const value = op === 'in' ? (Array.isArray(c.value) ? c.value : [String(c.value)]) : Array.isArray(c.value) ? (c.value[0] ?? '') : c.value;
              void save(conditionsPatch(kind, i, { op, value }));
            }}
          />
        );
      }
      const numeric = NUMERIC_WORD_OPS.includes(c.op);
      return (
        <TokenEditor
          key={key}
          kind="input"
          label={`Value for ${what}`}
          text={p.text}
          numeric={numeric}
          invalid={invalid(`${path}.value`)}
          value={Array.isArray(c.value) ? c.value.join(', ') : typeof c.value === 'number' ? String(c.value) : c.value}
          inputMode={numeric ? 'decimal' : 'text'}
          hint={numeric ? `A number, such as 500${/\bamount\b/i.test(c.fieldName) ? ' (dollars)' : ''}.` : c.op === 'in' ? 'Values separated by commas.' : undefined}
          onCommit={(raw) => {
            const value = parseValue(raw, c.op);
            if (numeric && typeof value !== 'number') return `${c.fieldName} is compared with a number. Enter one, such as 500.`;
            if (c.op === 'in' && Array.isArray(value) && value.length === 0) return 'Enter at least one value.';
            if (!numeric && value === '') return 'Enter a value.';
            if (JSON.stringify(value) !== JSON.stringify(c.value)) void save(conditionsPatch(kind, i, { value }));
            return null;
          }}
        />
      );
    }
    if (slot.area === 'count') {
      return (
        <TokenEditor
          key={key}
          kind="input"
          label="Number of approvals"
          text={p.text}
          count
          invalid={invalid('requirement.minCount')}
          value={String(rule.requirement.minCount)}
          inputMode="numeric"
          hint="Between 1 and 20."
          onCommit={(raw) => {
            const n = Number(raw.trim());
            if (!Number.isInteger(n) || n < 1 || n > 20) return 'Enter a whole number from 1 to 20.';
            if (n !== rule.requirement.minCount) void save({ requirement: { minCount: n } });
            return null;
          }}
        />
      );
    }
    if (slot.area === 'group') {
      const current = groupChoices.find((g) => g.value.toLowerCase() === rule.requirement.group.toLowerCase())?.value ?? rule.requirement.group;
      return (
        <TokenEditor
          key={key}
          kind="menu"
          label="Approver group"
          text={p.text}
          invalid={invalid('requirement.group')}
          choices={groupChoices.length ? groupChoices : [{ label: rule.requirement.group, value: rule.requirement.group }]}
          value={current}
          onPick={(g) => void save({ requirement: { group: g } })}
        />
      );
    }
    if (slot.area === 'transition') {
      return (
        <TokenEditor
          key={key}
          kind="menu"
          label="Transition"
          text={p.text}
          invalid={invalid('scope.transitionId')}
          choices={transitionChoices.length ? transitionChoices : [{ label: rule.scope.transitionName, value: rule.scope.transitionId }]}
          value={rule.scope.transitionId}
          onPick={(id) => void save({ scope: { transitionId: id } })}
        />
      );
    }
    return (
      <TokenEditor
        key={key}
        kind="menu"
        label="Issue type"
        text={p.text}
        invalid={invalid('scope.issueTypeOrRequestType')}
        choices={typeChoices}
        value={rule.scope.issueTypeOrRequestType ?? ''}
        onPick={(t) => void save({ scope: { issueTypeOrRequestType: t } })}
      />
    );
  };

  const shownErrors = [...new Set([...mappingProblems.map((p) => p.message), ...(error ? [error.message] : [])])];
  const blocked = mappingProblems.length > 0 || editFailed;
  return (
    <div
      ref={ref}
      className={`rb-card${highlighted ? ' is-highlighted' : ''}${shownErrors.length ? ' has-error' : ''}`}
      data-rule-id={rule.id}
      aria-busy={saving || busy !== null}
    >
      {/* the § chips beside the sentence, as in a quote; no head line holding a lone chip or lozenge (taste-1 ruling 4):
          the section title says the status ("Draft v2", "Staged · v2", "In force · v1") */}
      <div className="rb-card-cites">
        {rule.cites.map((c) => (
          <QuoteChip
            key={c.sentenceId}
            n={c.n}
            label={c.n ? `Show sentence ${c.n}` : 'Cited sentence is no longer on the page'}
            onClick={() => onCiteClick(c.sentenceId)}
          />
        ))}
      </div>
      <div className="rb-card-body">
        <span className="rb-visually-hidden">{`${STATUS_LABEL[rule.status]}: `}</span>
        {/* a refused edit keeps the refused value in its word (error style), so the error and the word agree (UI gate 2 C-M11) */}
        <RuleSentence rule={editFailed && error?.patch ? withPatch(rule, error.patch, catalogs) : rule} anyType={editable} renderToken={editable ? renderToken : undefined} as="div" />
        {(rule.cites.some((c) => c.changed) || saving) && (
          <p className="rb-meta rb-gap-050">
            {rule.cites.some((c) => c.changed) ? 'Sentence changed since the draft' : ''}
            {saving && (
              <span className="rb-saving" role="status">
                {rule.cites.some((c) => c.changed) ? ' · ' : ''}Saving…
              </span>
            )}
          </p>
        )}
        {previous && <ChangeLine before={ruleSentence(previous)} after={ruleSentence(rule)} />}
        {shownErrors.length > 0 && (
          <div className="rb-card-foot" role="alert">
            {shownErrors.map((m) => (
              <p key={m} className="rb-field-error">
                <StatusErrorIcon label="" color={token('color.icon.danger')} size="small" />
                <span>{m}</span>
              </p>
            ))}
            {editFailed && <p className="rb-meta">Fix it to approve this rule. It isn't counted in Approve until then.</p>}
          </div>
        )}
      </div>
      {editable && (onRemove || onApprove) && (
        <div className="rb-row rb-row--tight rb-card-actions">
          {onRemove && (
            <Button appearance="subtle" spacing="compact" isLoading={busy === 'remove'} isDisabled={busy !== null} onClick={() => act('remove', onRemove)}>
              Remove
            </Button>
          )}
          {onApprove && (
            <Button spacing="compact" isLoading={busy === 'approve'} isDisabled={busy !== null || saving || blocked} onClick={() => act('approve', onApprove)}>
              Approve
            </Button>
          )}
        </div>
      )}
    </div>
  );
});

