import { forwardRef, useEffect, useState, type ReactNode } from 'react';
import Button from '@atlaskit/button/new';
import Lozenge from '@atlaskit/lozenge';
import Select from '@atlaskit/select';
import Textfield from '@atlaskit/textfield';
import StatusErrorIcon from '@atlaskit/icon/core/status-error';
import { token } from '@atlaskit/tokens';
import { ALL_OPS, NUMERIC_OPS, OP_LABEL, OP_NAME, STATUS_APPEARANCE, STATUS_LABEL, formatValue } from '../format';
import type { Catalogs, ConditionView, FieldError, Op, Result, RulePatch, RuleView } from '../types';

type Option = { label: string; value: string };
type CondKind = 'conditions' | 'exceptions';

export type RuleCardProps = {
  rule: RuleView;
  /** Catalogs for the inline editors; null renders the rule read-only. */
  catalogs: Catalogs | null;
  highlighted: boolean;
  /** Problems found on load (a field, transition or group no longer in the catalogs). */
  mappingProblems: FieldError[];
  onCiteClick: (sentenceId: string) => void;
  onSave: (patch: RulePatch) => Promise<Result<RuleView>>;
  onApprove?: () => Promise<Result<unknown>>;
  onRemove?: () => Promise<Result<unknown>>;
};

/** Inline tokens read as bold words in the sentence (subtle appearance) and show their control on hover/focus. */
const selectProps = {
  spacing: 'compact' as const,
  appearance: 'subtle' as const,
  menuPortalTarget: typeof document !== 'undefined' ? document.body : undefined,
  styles: {
    menuPortal: (base: Record<string, unknown>) => ({ ...base, zIndex: 600 }),
    singleValue: (base: Record<string, unknown>) => ({ ...base, fontWeight: token('font.weight.semibold') }),
    menu: (base: Record<string, unknown>) => ({ ...base, minWidth: 200 }),
  },
};

/** Value text -> the value for this op ("in" takes a comma-separated list; numeric ops take a number). */
function parseValue(raw: string, op: Op): ConditionView['value'] {
  if (op === 'in') return raw.split(',').map((s) => s.trim()).filter(Boolean);
  if (NUMERIC_OPS.includes(op)) {
    const n = Number(raw.replace(/[,$\s]/g, ''));
    return Number.isFinite(n) && raw.trim() !== '' ? n : raw;
  }
  return raw.trim();
}

/**
 * An inline editor sized to its current text: a hidden copy of the label (same font) sets the width, plus `pad`
 * pixels for the control's chrome (padding and chevron).
 */
type TokenProps = { label: string; pad?: number; numeric?: boolean; text?: boolean; children: ReactNode };
function Token({ label, pad = 44, numeric = false, text = false, children }: TokenProps) {
  return (
    <span className={`rb-token rb-token--edit${numeric ? ' rb-token--num' : ''}${text ? ' rb-token--text' : ''}`}>
      <span className="rb-token-ghost" aria-hidden="true" style={{ paddingRight: pad }}>
        {label || '00'}
      </span>
      <span className="rb-token-control">{children}</span>
    </span>
  );
}

const ro = (text: string, numeric = false) => <strong className={numeric ? 'rb-token-num' : 'rb-token-ro'}>{text}</strong>;

/** A drafted rule as a readable sentence; each bold token is an inline Select or Textfield when editable. */
export const RuleCard = forwardRef<HTMLDivElement, RuleCardProps>(function RuleCard(
  { rule, catalogs, highlighted, mappingProblems, onCiteClick, onSave, onApprove, onRemove },
  ref,
) {
  const editable = !!catalogs && rule.status === 'draft';
  const [saving, setSaving] = useState(false);
  const [busy, setBusy] = useState<'approve' | 'remove' | null>(null);
  const [error, setError] = useState<{ message: string; fields: FieldError[] } | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});

  useEffect(() => setValues({}), [rule]);

  const problems = [...mappingProblems, ...(error?.fields ?? [])];
  const invalid = (path: string) => problems.some((p) => p.path === path || p.path.startsWith(`${path}.`));

  const save = async (patch: RulePatch) => {
    setSaving(true);
    setError(null);
    const res = await onSave(patch);
    setSaving(false);
    if (!res.ok) setError({ message: res.error, fields: res.fieldErrors ?? [] });
  };
  const act = async (kind: 'approve' | 'remove', fn?: () => Promise<Result<unknown>>) => {
    if (!fn) return;
    setBusy(kind);
    setError(null);
    const res = await fn();
    setBusy(null);
    if (!res.ok) setError({ message: res.error, fields: res.fieldErrors ?? [] });
  };

  const fieldOptions: Option[] = (catalogs?.fields ?? []).map((f) => ({ label: f.name, value: f.id }));
  const fieldType = (id: string) => catalogs?.fields.find((f) => f.id === id)?.type;
  const conditionsPatch = (kind: CondKind, i: number, next: Partial<ConditionView>): RulePatch => ({
    [kind]: rule[kind].map((c, j) => {
      const merged = j === i ? { ...c, ...next } : c;
      return { fieldId: merged.fieldId, op: merged.op, value: merged.value };
    }),
  });

  const condition = (kind: CondKind, c: ConditionView, i: number) => {
    const path = `${kind}.${i}`;
    const label = kind === 'conditions' ? `condition ${i + 1}` : `exception ${i + 1}`;
    if (!editable) {
      return (
        <>
          {ro(c.fieldName)} {ro(OP_LABEL[c.op], true)} {ro(formatValue(c.value, c.fieldName), typeof c.value === 'number')}
        </>
      );
    }
    const type = fieldType(c.fieldId);
    const ops = type === 'number' ? ALL_OPS : ALL_OPS.filter((o) => !NUMERIC_OPS.includes(o));
    const key = `${path}.value`;
    const text = values[key] ?? formatValue(c.value).replace(/,(?=\d{3}\b)/g, '');
    const commitValue = () => {
      if (values[key] === undefined) return;
      const value = parseValue(values[key], c.op);
      if (NUMERIC_OPS.includes(c.op) && typeof value !== 'number') {
        setError({ message: `${c.fieldName} is compared with a number. Enter one, such as 500.`, fields: [{ path: key, message: '' }] });
        return;
      }
      if (JSON.stringify(value) !== JSON.stringify(c.value)) void save(conditionsPatch(kind, i, { value }));
    };
    return (
      <>
        <Token label={fieldOptions.find((o) => o.value === c.fieldId)?.label ?? c.fieldName}>
          <Select<Option>
            {...selectProps}
            inputId={`${rule.id}-${path}-field`}
            aria-label={`Field for ${label}`}
            options={fieldOptions}
            value={fieldOptions.find((o) => o.value === c.fieldId) ?? { label: c.fieldName, value: c.fieldId }}
            isInvalid={invalid(`${path}.fieldId`)}
            onChange={(o) => {
              if (!o || o.value === c.fieldId) return;
              const t = fieldType(o.value);
              const op: Op = t !== 'number' && NUMERIC_OPS.includes(c.op) ? '=' : c.op;
              void save(conditionsPatch(kind, i, { fieldId: o.value, op }));
            }}
          />
        </Token>
        <Token label={OP_LABEL[c.op]}>
          <Select<Option>
            {...selectProps}
            inputId={`${rule.id}-${path}-op`}
            aria-label={`Comparison for ${label}`}
            isSearchable={false}
            options={ops.map((o) => ({ label: OP_LABEL[o], value: o }))}
            value={{ label: OP_LABEL[c.op], value: c.op }}
            formatOptionLabel={(o, meta) => (meta.context === 'menu' ? `${o.label}  ${OP_NAME[o.value as Op]}` : o.label)}
            isInvalid={invalid(`${path}.op`)}
            onChange={(o) => {
              if (!o || o.value === c.op) return;
              const op = o.value as Op;
              const value =
                op === 'in' ? (Array.isArray(c.value) ? c.value : [String(c.value)]) : Array.isArray(c.value) ? (c.value[0] ?? '') : c.value;
              void save(conditionsPatch(kind, i, { op, value }));
            }}
          />
        </Token>
        <Token label={text} pad={20} numeric={NUMERIC_OPS.includes(c.op)} text>
          <Textfield
            isCompact
            appearance="subtle"
            aria-label={`Value for ${label}`}
            value={text}
            isInvalid={invalid(`${path}.value`)}
            onChange={(e) => setValues((v) => ({ ...v, [key]: (e.target as HTMLInputElement).value }))}
            onBlur={commitValue}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commitValue();
            }}
          />
        </Token>
      </>
    );
  };

  const join = (kind: CondKind, word: string) =>
    rule[kind].map((c, i) => (
      <span key={`${kind}-${i}`}>
        {i > 0 ? ` ${word} ` : ''}
        {condition(kind, c, i)}
      </span>
    ));

  const groupOptions: Option[] = (catalogs?.groups ?? []).map((g) => ({ label: g, value: g }));
  const transitionOptions: Option[] = (catalogs?.transitions ?? [])
    .filter((t, i, all) => all.findIndex((x) => x.id === t.id) === i)
    .map((t) => ({ label: t.name, value: t.id }));
  const typeOptions: Option[] = [{ label: 'any issue type', value: '' }, ...(catalogs?.issueTypes ?? []).map((t) => ({ label: t, value: t }))];
  const minKey = 'requirement.minCount';
  const minText = values[minKey] ?? String(rule.requirement.minCount);
  const commitMin = () => {
    if (values[minKey] === undefined) return;
    const n = Number(values[minKey]);
    if (n !== rule.requirement.minCount) void save({ requirement: { minCount: n } });
  };

  const sentence = (
    <div className="rb-rule-sentence">
      {rule.conditions.length ? <>When {join('conditions', 'and')}</> : <>For every request</>}
      {rule.exceptions.length > 0 && <>, unless {join('exceptions', 'or')}</>}
      {', require '}
      {editable ? (
        <>
          <Token label={minText} pad={20} numeric text>
            <Textfield
              isCompact
              appearance="subtle"
              aria-label="Number of approvals"
              value={minText}
              inputMode="numeric"
              isInvalid={invalid(minKey)}
              onChange={(e) => setValues((v) => ({ ...v, [minKey]: (e.target as HTMLInputElement).value }))}
              onBlur={commitMin}
              onKeyDown={(e) => {
                if (e.key === 'Enter') commitMin();
              }}
            />
          </Token>
          <Token label={rule.requirement.group}>
            <Select<Option>
              {...selectProps}
              inputId={`${rule.id}-group`}
              aria-label="Approver group"
              options={groupOptions}
              value={groupOptions.find((o) => o.value.toLowerCase() === rule.requirement.group.toLowerCase()) ?? { label: rule.requirement.group, value: rule.requirement.group }}
              isInvalid={invalid('requirement.group')}
              onChange={(o) => {
                if (o && o.value !== rule.requirement.group) void save({ requirement: { group: o.value } });
              }}
            />
          </Token>
        </>
      ) : (
        <>
          {rule.requirement.minCount > 1 ? <>{ro(String(rule.requirement.minCount), true)} </> : null}
          {ro(rule.requirement.group)}
        </>
      )}
      {` approval${rule.requirement.minCount > 1 ? 's' : ''} before `}
      {editable ? (
        <Token label={rule.scope.transitionName}>
          <Select<Option>
            {...selectProps}
            inputId={`${rule.id}-transition`}
            aria-label="Transition"
            options={transitionOptions}
            value={transitionOptions.find((o) => o.value === rule.scope.transitionId) ?? { label: rule.scope.transitionName, value: rule.scope.transitionId }}
            isInvalid={invalid('scope.transitionId')}
            onChange={(o) => {
              if (o && o.value !== rule.scope.transitionId) void save({ scope: { transitionId: o.value } });
            }}
          />
        </Token>
      ) : (
        ro(rule.scope.transitionName)
      )}
      {editable ? (
        <>
          {' for '}
          <Token label={rule.scope.issueTypeOrRequestType ?? 'any issue type'}>
            <Select<Option>
              {...selectProps}
              inputId={`${rule.id}-type`}
              aria-label="Issue type"
              options={typeOptions}
              value={typeOptions.find((o) => o.value === (rule.scope.issueTypeOrRequestType ?? '')) ?? typeOptions[0]}
              isInvalid={invalid('scope.issueTypeOrRequestType')}
              onChange={(o) => {
                if (o && o.value !== (rule.scope.issueTypeOrRequestType ?? '')) void save({ scope: { issueTypeOrRequestType: o.value } });
              }}
            />
          </Token>
        </>
      ) : rule.scope.issueTypeOrRequestType ? (
        <> for {ro(rule.scope.issueTypeOrRequestType)} only</>
      ) : null}
      .
    </div>
  );

  const shownErrors = [...new Set([...mappingProblems.map((p) => p.message), ...(error ? [error.message] : [])])];
  return (
    <div
      ref={ref}
      className={`rb-card${highlighted ? ' is-highlighted' : ''}${shownErrors.length ? ' has-error' : ''}`}
      data-rule-id={rule.id}
      aria-busy={saving || busy !== null}
    >
      <div className="rb-card-head">
        <span className="rb-row">
          {rule.cites.map((c) => (
            <button
              key={c.sentenceId}
              type="button"
              className="rb-chip"
              aria-label={c.n ? `Show sentence ${c.n}` : 'Cited sentence is no longer on the page'}
              onClick={() => onCiteClick(c.sentenceId)}
            >
              §{c.n ?? '–'}
            </button>
          ))}
          <Lozenge appearance={STATUS_APPEARANCE[rule.status]}>{STATUS_LABEL[rule.status]}</Lozenge>
          {rule.cites.some((c) => c.changed) && <span className="rb-meta">Sentence changed since the draft</span>}
          {saving && (
            <span className="rb-saving" role="status">
              Saving…
            </span>
          )}
        </span>
        {editable && (onApprove || onRemove) && (
          <span className="rb-row">
            {onRemove && (
              <Button appearance="subtle" spacing="compact" isLoading={busy === 'remove'} isDisabled={busy !== null} onClick={() => act('remove', onRemove)}>
                Remove
              </Button>
            )}
            {onApprove && (
              <Button
                spacing="compact"
                isLoading={busy === 'approve'}
                isDisabled={busy !== null || saving || mappingProblems.length > 0}
                onClick={() => act('approve', onApprove)}
              >
                Approve
              </Button>
            )}
          </span>
        )}
      </div>
      {sentence}
      {shownErrors.length > 0 && (
        <div className="rb-card-foot" role="alert">
          {shownErrors.map((m) => (
            <p key={m} className="rb-field-error">
              <StatusErrorIcon label="" color={token('color.icon.danger')} size="small" />
              <span>{m}</span>
            </p>
          ))}
        </div>
      )}
    </div>
  );
});
