import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Button from '@atlaskit/button/new';
import Heading from '@atlaskit/heading';
import { Lozenge } from '../../components/Lozenge';
import Select from '@atlaskit/select';
import { api, consentSafe, type DecisionFilterInput } from '../../api';
import { LoadError } from '../../components/LoadError';
import { RuleSentence } from '../../components/RuleSentence';
import { RESULT_APPEARANCE, RESULT_CATEGORIES, RESULT_LABEL, dateTime, decisionRules, resultCounts, shortDate, shortReason, type DecisionRule } from '../../format';
import { SkeletonLine } from '../../components/Skeleton';
import { openIssue } from '../../host';
import type { DecisionResultView, DecisionView, PolicyRow } from '../../types';
import { TableSkeleton } from './TableSkeleton';
import { IssueKey, Person } from '../../components/NativeObjects';

type Option<T extends string> = { label: string; value: T };
type Range = 'any' | '1d' | '7d' | '30d' | '90d';

/** The filter's categories are the lozenges' and the headline's (UI gate 2 J-M10). */
const RESULT_OPTIONS: Option<DecisionResultView | 'all'>[] = [
  { label: 'All results', value: 'all' },
  ...RESULT_CATEGORIES.map((c) => ({ label: c.label, value: c.result })),
];
const RANGE_OPTIONS: Option<Range>[] = [
  { label: 'Any time', value: 'any' },
  { label: 'Last 24 hours', value: '1d' },
  { label: 'Last 7 days', value: '7d' },
  { label: 'Last 30 days', value: '30d' },
  { label: 'Last 90 days', value: '90d' },
];
const RANGE_DAYS: Record<Exclude<Range, 'any'>, number> = { '1d': 1, '7d': 7, '30d': 30, '90d': 90 };
/** Pages in a row with nothing the caller can view before "Load more" takes over. */
const AUTO_PAGES = 3;

type Filter = { policyId: string; result: DecisionResultView | 'all'; range: Range };

function rangeOf(from?: string): Range {
  if (!from) return 'any';
  const days = (Date.now() - Date.parse(from)) / 86_400_000;
  return (['1d', '7d', '30d', '90d'] as const).find((r) => days <= RANGE_DAYS[r] + 0.01) ?? 'any';
}

const toInput = (f: Filter, cursor?: string): DecisionFilterInput => ({
  ...(f.policyId !== 'all' ? { policyId: f.policyId } : {}),
  ...(f.result !== 'all' ? { result: f.result } : {}),
  ...(f.range !== 'any' ? { from: new Date(Date.now() - RANGE_DAYS[f.range] * 86_400_000).toISOString() } : {}),
  ...(cursor ? { cursor } : {}),
});

/**
 * THE rule sentence once per rule, above the rows (taste-1 ruling 1, superseding UI gate 2 J-M11's rule under each
 * row): its § chip, the sentence, then the policy and version. The wording of the rule is unchanged (gate 1 R2).
 */
function RuleLines({ rules, focused }: { rules: DecisionRule[]; focused: string | null }) {
  if (rules.length === 0) return null;
  return (
    <ul className="rb-plain-list rb-dec-rules" aria-label="The rules these decisions checked">
      {rules.map((r) => (
        <li key={r.key} id={r.domId} tabIndex={-1} className={`rb-dec-rule-line${focused === r.key ? ' is-highlighted' : ''}`}>
          <span className="rb-pq-chip" aria-hidden="true">
            {r.chip}
          </span>
          <p className="rb-dec-rule-text">
            <span className="rb-visually-hidden">{`${r.chip}: `}</span>
            <RuleSentence rule={r.rule} as="span" />
            <span className="rb-meta-inline">{` · ${r.policy} v${r.version}`}</span>
          </p>
        </li>
      ))}
    </ul>
  );
}

/** A row's one chip: its rule's § numbers, a button to the rule line above (the only chip in the row, ruling 4). */
function RowChip({ rule, onShow }: { rule: DecisionRule | undefined; onShow: (r: DecisionRule) => void }) {
  if (!rule) return null;
  return (
    <button type="button" className="rb-pq-chip" aria-label={`${rule.policy} v${rule.version} ${rule.chip}: show its rule`} onClick={() => onShow(rule)}>
      {rule.chip}
    </button>
  );
}

/** The headline's period: the date filter's words when one is set, else "since <oldest loaded>" (UI gate 2 J-m3). */
const RANGE_WORDS: Record<Exclude<Range, 'any'>, string> = { '1d': 'in the last 24 hours', '7d': 'in the last 7 days', '30d': 'in the last 30 days', '90d': 'in the last 90 days' };

/** "Newest 12 decisions on requests you can view, in the last 30 days: 3 blocked · 8 passed · 1 refused, not checked." */
function Headline({ rows, more, range }: { rows: DecisionView[]; more: boolean; range: Range }) {
  const period = range !== 'any' ? `, ${RANGE_WORDS[range]}` : rows.length ? `, since ${shortDate(rows[rows.length - 1].at)}` : '';
  const counts = resultCounts(rows.map((d) => d.result));
  return (
    <p className="rb-headline">
      {more ? 'Newest ' : ''}
      <strong className="rb-figure">{rows.length}</strong> {rows.length === 1 ? 'decision' : 'decisions'} on requests you can view
      {period}:{' '}
      {counts.map((c, i) => (
        <span key={c.result}>
          {i > 0 ? ' · ' : ''}
          <strong className="rb-figure">{c.count}</strong> {c.word}
        </span>
      ))}
      .
    </p>
  );
}

export function Decisions({ policies, preset, onConsent, onOpenPolicies }: {
  policies: PolicyRow[]; preset: DecisionFilterInput; onConsent: () => void; onOpenPolicies?: () => void;
}) {
  const initial: Filter = {
    policyId: preset.policyId ?? 'all',
    result: preset.result ?? 'all',
    range: rangeOf(preset.from),
  };
  const [filter, setFilter] = useState<Filter>(initial);
  const [rows, setRows] = useState<DecisionView[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [more, setMore] = useState(false);
  /** A failed "Load more" keeps the rows already shown; the error sits where the button was. */
  const [moreError, setMoreError] = useState<string | null>(null);
  /** The rule line a row's chip pointed to (highlighted until another is picked). */
  const [focusedRule, setFocusedRule] = useState<string | null>(null);
  const safe = useMemo(() => consentSafe(onConsent), [onConsent]);
  const seq = useRef(0);

  /** One page, then up to AUTO_PAGES more while a page holds nothing the caller can view. */
  const fetchFrom = useCallback(
    async (f: Filter, start: string | undefined, id: number): Promise<{ rows: DecisionView[]; cursor: string | null } | string> => {
      let next: string | undefined = start;
      const got: DecisionView[] = [];
      for (let i = 0; i <= AUTO_PAGES; i++) {
        const res = await safe(api.listDecisions(toInput(f, next)));
        if (id !== seq.current) return { rows: [], cursor: null };
        if (!res.ok) return res.error;
        got.push(...res.data.decisions);
        next = res.data.nextCursor ?? undefined;
        if (got.length > 0 || !next) break;
      }
      return { rows: got, cursor: next ?? null };
    },
    [safe],
  );

  const load = useCallback(async (f: Filter) => {
    const id = ++seq.current;
    setRows(null);
    setError(null);
    setMoreError(null);
    const out = await fetchFrom(f, undefined, id);
    if (id !== seq.current) return;
    if (typeof out === 'string') setError(out);
    else {
      setRows(out.rows);
      setCursor(out.cursor);
    }
  }, [fetchFrom]);

  useEffect(() => {
    void load(filter);
  }, [filter, load]);

  const loadMore = async () => {
    if (!cursor) return;
    setMore(true);
    setMoreError(null);
    const id = seq.current;
    const out = await fetchFrom(filter, cursor, id);
    setMore(false);
    if (id !== seq.current) return;
    if (typeof out === 'string') setMoreError(out);
    else {
      setRows((r) => [...(r ?? []), ...out.rows]);
      setCursor(out.cursor);
    }
  };

  const rules = useMemo(() => decisionRules(rows ?? []), [rows]);
  const showRule = (r: DecisionRule) => {
    setFocusedRule(r.key);
    const el = document.getElementById(r.domId);
    if (el) {
      el.scrollIntoView({ block: 'nearest', behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
      el.focus({ preventScroll: true });
    }
  };
  const policyOptions: Option<string>[] = [{ label: 'All policies', value: 'all' }, ...policies.map((p) => ({ label: p.title, value: p.id }))];
  const filtered = filter.policyId !== 'all' || filter.result !== 'all' || filter.range !== 'any';
  // nothing logged at all: filters have nothing to narrow (UI gate 2 J-m3)
  const none = rows !== null && rows.length === 0 && !cursor && !filtered && !error;

  return (
    <div className="rb-stack-200">
      {/* the headline row stays in place while loading and when a filter finds nothing, so the filters don't jump */}
      {error || none ? null : rows === null ? (
        <div className="rb-headline-skel" aria-hidden="true">
          <SkeletonLine width={420} height={14} subtle />
        </div>
      ) : (
        <Headline rows={rows} more={!!cursor} range={filter.range} />
      )}
      <div className="rb-filters" role="group" aria-label="Filter decisions">
        <div className="rb-filter">
          <label className="rb-label" htmlFor="rb-f-policy">
            Policy
          </label>
          <Select<Option<string>>
            inputId="rb-f-policy"
            options={policyOptions}
            value={policyOptions.find((o) => o.value === filter.policyId) ?? policyOptions[0]}
            onChange={(o) => setFilter((f) => ({ ...f, policyId: o?.value ?? 'all' }))}
            spacing="compact"
            isDisabled={none}
          />
        </div>
        <div className="rb-filter">
          <label className="rb-label" htmlFor="rb-f-result">
            Result
          </label>
          <Select<Option<DecisionResultView | 'all'>>
            inputId="rb-f-result"
            options={RESULT_OPTIONS}
            value={RESULT_OPTIONS.find((o) => o.value === filter.result) ?? RESULT_OPTIONS[0]}
            onChange={(o) => setFilter((f) => ({ ...f, result: o?.value ?? 'all' }))}
            spacing="compact"
            isDisabled={none}
          />
        </div>
        <div className="rb-filter">
          <label className="rb-label" htmlFor="rb-f-date">
            Date
          </label>
          <Select<Option<Range>>
            inputId="rb-f-date"
            options={RANGE_OPTIONS}
            value={RANGE_OPTIONS.find((o) => o.value === filter.range) ?? RANGE_OPTIONS[0]}
            onChange={(o) => setFilter((f) => ({ ...f, range: o?.value ?? 'any' }))}
            spacing="compact"
            isDisabled={none}
          />
        </div>
      </div>

      {error ? (
        <LoadError error={error} what="the decisions" where="Jira" onRetry={() => void load(filter)} />
      ) : rows === null ? (
        <TableSkeleton label="Loading decisions" columns={5} tallColumn={2} />
      ) : rows.length === 0 && cursor ? (
        <div className="rb-empty rb-stack-100">
          <Heading size="small" as="h2">
            No recent decisions on requests you can view
          </Heading>
          <p className="rb-p">Older decisions may include requests you can view. Load older decisions to keep looking.</p>
          {moreError ? (
            <LoadError error={moreError} what="older decisions" where="Jira" onRetry={() => void loadMore()} />
          ) : (
            <div>
              <Button isLoading={more} onClick={() => void loadMore()}>
                Load older
              </Button>
            </div>
          )}
        </div>
      ) : rows.length === 0 ? (
        <div className="rb-empty rb-stack-100">
          <Heading size="small" as="h2">
            {filtered ? 'No decisions match these filters' : 'No decisions yet'}
          </Heading>
          <p className="rb-p">
            {filtered
              ? 'Try a wider date range or another result.'
              : 'Rulebook logs a decision each time someone moves a request through a transition a policy in force names.'}
          </p>
          {filtered ? (
            <div>
              <Button onClick={() => setFilter({ policyId: 'all', result: 'all', range: 'any' })}>Clear filters</Button>
            </div>
          ) : onOpenPolicies ? (
            <div className="rb-row">
              <Button onClick={onOpenPolicies}>Open Policies</Button>
            </div>
          ) : null}
        </div>
      ) : (
        <>
          <RuleLines rules={rules} focused={focusedRule} />
          {/* one line per row: request, outcome, the short reason, the rule's § chip, who and when (taste-1 ruling 1) */}
          <div className="rb-table-wrap">
            <table className="rb-table rb-dec-table">
              <caption className="rb-visually-hidden">Decisions Rulebook logged, newest first</caption>
              <thead>
                <tr>
                  <th scope="col">Request</th>
                  <th scope="col">Result</th>
                  <th scope="col">Outcome</th>
                  <th scope="col">Rule</th>
                  <th scope="col">Who</th>
                  <th scope="col">Time</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((d) => {
                  const rule = rules.find((r) => r.ids.includes(d.id));
                  return (
                    <tr key={d.id}>
                      <td data-label="Request" className="rb-dec-key">
                        {/* the issue-type icon beside the key (taste-3 ruling 2) */}
                        <button type="button" className="rb-linkish" onClick={() => void openIssue(d.issueKey)}>
                          <IssueKey issueKey={d.issueKey} type={d.issueType} />
                        </button>
                      </td>
                      <td data-label="Result" className="rb-dec-result">
                        <Lozenge appearance={RESULT_APPEARANCE[d.result]}>{RESULT_LABEL[d.result]}</Lozenge>
                      </td>
                      <td data-label="Outcome" className="rb-dec-reason">
                        {shortReason(d.reason)}
                      </td>
                      <td data-label="Rule" className="rb-dec-chip">
                        {/* no visible rule (a hidden or unresolved policy): nothing, never "No rule" (16h review minor 2) */}
                        {rule ? <RowChip rule={rule} onShow={showRule} /> : null}
                      </td>
                      {/* "Who", not "Moved by": a blocked attempt wasn't moved (UI gate 2 J-M9) */}
                      <td data-label="Who" className="rb-dec-who">
                        {d.actor ? <Person name={d.actor} src={d.actorAvatar} /> : <span className="rb-subtlest">Unknown</span>}
                      </td>
                      <td data-label="Time" className="rb-dec-time rb-nowrap">
                        {dateTime(d.at)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {cursor && moreError && <LoadError error={moreError} what="older decisions" where="Jira" onRetry={() => void loadMore()} />}
          {cursor && !moreError && (
            <div>
              <Button isLoading={more} onClick={() => void loadMore()}>
                Load more
              </Button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
