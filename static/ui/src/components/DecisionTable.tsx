import { Lozenge } from './Lozenge';
import { IssueKey, Person } from './NativeObjects';
import { DecisionOutcome } from './NotCheckedNext';
import { RESULT_APPEARANCE, RESULT_LABEL, dateTime, type DecisionRule } from '../format';
import { openIssue } from '../host';
import type { DecisionView } from '../types';

/**
 * Decision rows, one line each (taste-1 ruling 1): the request with its issue-type icon, the outcome lozenge, the short
 * reason, the rule's § marker, who (with their avatar) and when. Used by Decisions and by the Policies home's Recent
 * decisions (taste-3 ruling 4). With `onShowRule` the marker is a button to the rule line above the table; without
 * one (no rule lines on the page) it is plain text naming its policy and version.
 */
export function DecisionTable({ rows, rules, onShowRule, caption = 'Decisions Rulebook logged, newest first' }: {
  rows: DecisionView[];
  rules: DecisionRule[];
  onShowRule?: (r: DecisionRule) => void;
  caption?: string;
}) {
  return (
    <div className="rb-table-wrap">
      <table className="rb-table rb-dec-table">
        <caption className="rb-visually-hidden">{caption}</caption>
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
                  {/* a "Not checked" row: why, in plain words, and the one next step (round-2 fix 2) */}
                  <DecisionOutcome d={d} />
                </td>
                <td data-label="Rule" className="rb-dec-chip">
                  {/* no visible rule (a hidden or unresolved policy): nothing, never "No rule" (16h review minor 2) */}
                  {rule ? <RowChip rule={rule} onShow={onShowRule} /> : null}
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
  );
}

/** A row's one marker: its rule's § numbers (the only one in the row, taste-1 ruling 4). */
function RowChip({ rule, onShow }: { rule: DecisionRule; onShow?: (r: DecisionRule) => void }) {
  if (!onShow) {
    return (
      <span className="rb-pq-chip">
        <span className="rb-visually-hidden">{`${rule.policy} v${rule.version} `}</span>
        {rule.chip}
      </span>
    );
  }
  return (
    <button type="button" className="rb-pq-chip" aria-label={`${rule.policy} v${rule.version} ${rule.chip}: show its rule`} onClick={() => onShow(rule)}>
      {rule.chip}
    </button>
  );
}
