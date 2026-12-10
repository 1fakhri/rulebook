import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Button from '@atlaskit/button/new';
import Heading from '@atlaskit/heading';
import Lozenge from '@atlaskit/lozenge';
import Select from '@atlaskit/select';
import { api, consentSafe, type DecisionFilterInput } from '../../api';
import { LoadError } from '../../components/LoadError';
import { RuleSentence } from '../../components/RuleSentence';
import { RESULT_APPEARANCE, RESULT_LABEL, citation, dateTime, shortDate } from '../../format';
import { openIssue } from '../../host';
import type { DecisionResultView, DecisionView, PolicyRow } from '../../types';
import { TableSkeleton } from './TableSkeleton';

type Option<T extends string> = { label: string; value: T };
type Range = 'any' | '1d' | '7d' | '30d' | '90d';

const RESULT_OPTIONS: Option<DecisionResultView | 'all'>[] = [
  { label: 'All results', value: 'all' },
  { label: 'Blocked', value: 'block' },
  { label: 'Passed', value: 'pass' },
  { label: 'Not checked, refused', value: 'indeterminate' },
  { label: 'Not checked, let through', value: 'not_checked' },
  { label: 'Override', value: 'override' },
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

/** The citation, then THE rule sentence with only the outcome clause added (or the plain reason without a rule). */
function RuleCell({ d }: { d: DecisionView }) {
  return (
    <div className="rb-stack-050">
      {d.cite?.visible !== false && <span className="rb-meta">{d.cite ? `${d.cite.policy} ${citation(d.cite)}` : 'Not matched to a rule'}</span>}
      {d.rule ? <RuleSentence rule={d.rule} outcome={d.reason} /> : <p className="rb-outcome">{d.reason}</p>}
    </div>
  );
}

/** "Newest 12 decisions you can view, since Dec 4: 3 blocked · 8 passed · 1 not checked." From the loaded rows only. */
function Headline({ rows, more }: { rows: DecisionView[]; more: boolean }) {
  const count = (pred: (d: DecisionView) => boolean) => rows.filter(pred).length;
  const blocked = count((d) => d.result === 'block');
  const passed = count((d) => d.result === 'pass');
  const unchecked = count((d) => d.result === 'not_checked' || d.result === 'indeterminate');
  const since = rows.length ? shortDate(rows[rows.length - 1].at) : '';
  return (
    <p className="rb-headline">
      {more ? 'Newest ' : ''}
      <strong className="rb-figure">{rows.length}</strong> {rows.length === 1 ? 'decision' : 'decisions'} on requests you can view
      {since ? `, since ${since}` : ''}: <strong className="rb-figure">{blocked}</strong> blocked · <strong className="rb-figure">{passed}</strong> passed
      {unchecked ? (
        <>
          {' '}
          · <strong className="rb-figure">{unchecked}</strong> not checked
        </>
      ) : null}
      .
    </p>
  );
}

export function Decisions({ policies, preset, onConsent }: { policies: PolicyRow[]; preset: DecisionFilterInput; onConsent: () => void }) {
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
  /** Logged decisions looked at so far (visible or not): the honest "newest N" of the empty state. */
  const [scanned, setScanned] = useState(0);
  const safe = useMemo(() => consentSafe(onConsent), [onConsent]);
  const seq = useRef(0);

  /** One page, then up to AUTO_PAGES more while a page holds nothing the caller can view. */
  const fetchFrom = useCallback(
    async (f: Filter, start: string | undefined, id: number): Promise<{ rows: DecisionView[]; cursor: string | null; scanned: number } | string> => {
      let next: string | undefined = start;
      const got: DecisionView[] = [];
      let scanned = 0;
      for (let i = 0; i <= AUTO_PAGES; i++) {
        const res = await safe(api.listDecisions(toInput(f, next)));
        if (id !== seq.current) return { rows: [], cursor: null, scanned: 0 };
        if (!res.ok) return res.error;
        got.push(...res.data.decisions);
        scanned += res.data.scanned ?? 0;
        next = res.data.nextCursor ?? undefined;
        if (got.length > 0 || !next) break;
      }
      return { rows: got, cursor: next ?? null, scanned };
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
      setScanned(out.scanned);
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
      setScanned((n) => n + out.scanned);
    }
  };

  const policyOptions: Option<string>[] = [{ label: 'All policies', value: 'all' }, ...policies.map((p) => ({ label: p.title, value: p.id }))];
  const filtered = filter.policyId !== 'all' || filter.result !== 'all' || filter.range !== 'any';

  return (
    <div className="rb-stack-200">
      {rows && rows.length > 0 && !error && <Headline rows={rows} more={!!cursor} />}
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
          />
        </div>
      </div>

      {error ? (
        <LoadError error={error} what="the decisions" where="Jira" onRetry={() => void load(filter)} />
      ) : rows === null ? (
        <TableSkeleton label="Loading decisions" columns={5} />
      ) : rows.length === 0 && cursor ? (
        <div className="rb-empty rb-stack-100">
          <Heading size="small" as="h3">
            No decisions on requests you can view in the newest {scanned.toLocaleString('en-US')}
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
          <Heading size="small" as="h3">
            {filtered ? 'No decisions match these filters' : 'No decisions yet'}
          </Heading>
          <p className="rb-p">
            {filtered
              ? 'Try a wider date range or another result.'
              : 'Rulebook logs a decision each time someone moves a request through a transition a policy in force names.'}
          </p>
          {filtered && (
            <div>
              <Button onClick={() => setFilter({ policyId: 'all', result: 'all', range: 'any' })}>Clear filters</Button>
            </div>
          )}
        </div>
      ) : (
        <>
          <div className="rb-table-wrap">
            <table className="rb-table">
              <caption className="rb-visually-hidden">Decisions Rulebook logged, newest first</caption>
              <thead>
                <tr>
                  <th scope="col">Request</th>
                  <th scope="col">Result</th>
                  <th scope="col">Rule and outcome</th>
                  <th scope="col">Moved by</th>
                  <th scope="col">Time</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((d) => (
                  <tr key={d.id}>
                    <td data-label="Request" className="rb-cell-primary">
                      <button type="button" className="rb-linkish rb-num" onClick={() => void openIssue(d.issueKey)}>
                        {d.issueKey}
                      </button>
                    </td>
                    <td data-label="Result">
                      <Lozenge appearance={RESULT_APPEARANCE[d.result]}>{RESULT_LABEL[d.result]}</Lozenge>
                    </td>
                    <td data-label="Rule" className="rb-cell-wide">
                      <RuleCell d={d} />
                    </td>
                    <td data-label="Moved by">{d.actor ?? <span className="rb-subtlest">Unknown</span>}</td>
                    <td data-label="Time" className="rb-nowrap">
                      {dateTime(d.at)}
                    </td>
                  </tr>
                ))}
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
