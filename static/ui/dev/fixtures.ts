/**
 * DEV HARNESS ONLY. SAMPLE DATA: a made-up refund policy, project and groups used to render every UI state for the
 * UI review gate. None of it is a real customer, page or record.
 */
import type { Catalogs, PolicyState, Result, RuleView, SentenceView } from '../src/types';

export type Responder = Result<unknown> | 'pending' | 'consent' | ((payload: Record<string, unknown>, callIndex: number) => Result<unknown>);
export type Scenario = {
  view: 'byline' | 'editor' | 'panel' | 'home';
  name: string;
  title: string;
  /** What the state shows, for the list page. */
  note: string;
  extension: Record<string, any>;
  responses: Record<string, Responder>;
  rovo?: 'ok' | 'unavailable' | 'disabled';
  /** localStorage entries set before render (null removes). */
  storage?: Record<string, string | null>;
  /** Interactions run after the first render (to reach a state such as the success Flag). */
  after?: (root: HTMLElement) => Promise<void>;
  latencyMs?: number;
};

export const SAMPLE_PAGE_ID = '424242';
const PROJECT = 'RFS';
const NOW = Date.now();
const daysAgo = (d: number) => new Date(NOW - d * 86_400_000).toISOString();

const TEXT = [
  'Refund policy',
  'Refunds over $500 require Finance approval before Pay refund.',
  'Enterprise customers are exempt from the Finance approval step.',
  'Refunds over $5,000 require two Finance approvals before Pay refund.',
  "Goodwill refunds rely on the support agent's judgment.",
  'Every refund over $50 needs Support leads approval before Approve refund.',
  'Questions about this policy go to the finance operations channel.',
];
const ids = ['a1f0c3d2e1', 'b2e1d4c3f2', 'c3d2e5f4a3', 'd4c3f6a5b4', 'e5b4a7b6c5', 'f6a5b8c7d6', 'a7b6c9d8e7'];
const sentences = (over: Partial<Record<number, Partial<SentenceView>>> = {}): SentenceView[] =>
  TEXT.map((text, i) => ({ id: ids[i], n: i + 1, text, diff: 'same', ...over[i] }));

const CATALOGS: Catalogs = {
  fields: [
    { id: 'customfield_10050', name: 'Amount', type: 'number' },
    { id: 'customfield_10051', name: 'Customer plan', type: 'option' },
    { id: 'customfield_10052', name: 'Refund reason', type: 'option' },
    { id: 'customfield_10053', name: 'Region', type: 'text' },
  ],
  transitions: [
    { id: '31', name: 'Pay refund', toStatusId: '10003' },
    { id: '21', name: 'Approve refund', toStatusId: '10002' },
    { id: '41', name: 'Reject', toStatusId: '10004' },
  ],
  issueTypes: ['Refund request', 'Task'],
  groups: ['Finance', 'Support leads', 'Legal'],
};

const cite = (i: number, changed = false) => ({ sentenceId: ids[i], n: i + 1, text: TEXT[i], changed });
const scope = (transitionId = '31') => {
  const t = CATALOGS.transitions.find((x) => x.id === transitionId)!;
  return { projectKey: PROJECT, transitionId: t.id, transitionName: t.name, toStatusId: t.toStatusId };
};

function rules(status: RuleView['status'], version: number): RuleView[] {
  const approvedAt = status === 'active' ? daysAgo(18) : undefined;
  return [
    {
      id: `r-refund-500-v${version}`, version, status, sentenceIds: [ids[1], ids[2]], cites: [cite(1), cite(2)], scope: scope('31'),
      conditions: [{ fieldId: 'customfield_10050', fieldName: 'Amount', op: '>', value: 500 }],
      exceptions: [{ fieldId: 'customfield_10051', fieldName: 'Customer plan', op: '=', value: 'Enterprise' }],
      requirement: { group: 'Finance', minCount: 1 }, ...(approvedAt ? { approvedAt } : {}),
    },
    {
      id: `r-refund-5000-v${version}`, version, status, sentenceIds: [ids[3]], cites: [cite(3)], scope: scope('31'),
      conditions: [{ fieldId: 'customfield_10050', fieldName: 'Amount', op: '>', value: 5000 }], exceptions: [],
      requirement: { group: 'Finance', minCount: 2 }, ...(approvedAt ? { approvedAt } : {}),
    },
    {
      id: `r-refund-50-v${version}`, version, status, sentenceIds: [ids[5]], cites: [cite(5)],
      scope: { ...scope('21'), issueTypeOrRequestType: 'Refund request' },
      conditions: [{ fieldId: 'customfield_10050', fieldName: 'Amount', op: '>', value: 50 }], exceptions: [],
      requirement: { group: 'Support leads', minCount: 1 }, ...(approvedAt ? { approvedAt } : {}),
    },
  ];
}

const NEEDS_HUMAN = [
  `"${TEXT[4].replace(/\.$/, '')}": relies on judgment ("use judgment", "where appropriate" or similar), which cannot be checked automatically.`,
];

type StateOver = Partial<PolicyState> & { policy?: PolicyState['policy'] };
function state(over: StateOver = {}): PolicyState {
  const base: PolicyState = {
    pageId: SAMPLE_PAGE_ID, title: 'Refund policy', pageVersion: 4, policy: null,
    rules: { draft: [], staged: [], active: [] }, needsHuman: [], sentences: sentences(), removedSentences: [],
    coverage: { version: null, mapped: 0, total: 7, needsHuman: 0, text: '0 of 7 sentences mapped' },
    pageChanged: false, draftPending: false, canEdit: true, catalogs: CATALOGS,
  };
  return { ...base, ...over };
}
const linked = (o: Partial<NonNullable<PolicyState['policy']>> = {}): PolicyState['policy'] => ({
  id: 'sample-policy', projectKey: PROJECT, latestVersion: 1, activeVersion: null, activeSince: null, source: 'rovo', draftedAt: daysAgo(0), ...o,
});
const MAPPED = { version: 1, mapped: 4, total: 7, needsHuman: 1, text: '4 of 7 sentences mapped · 1 needs a human' };

const S = {
  empty: state(),
  emptyLinked: state({ policy: linked({ latestVersion: 0, source: undefined, draftedAt: undefined }) }),
  drafts: state({ policy: linked(), rules: { draft: rules('draft', 1), staged: [], active: [] }, needsHuman: NEEDS_HUMAN, coverage: MAPPED }),
  active: state({
    policy: linked({ activeVersion: 1, activeSince: daysAgo(18), draftedAt: daysAgo(19) }),
    rules: { draft: [], staged: [], active: rules('active', 1) }, needsHuman: NEEDS_HUMAN, coverage: MAPPED,
  }),
  pending: state({
    policy: linked({ latestVersion: 2, activeVersion: 1, activeSince: daysAgo(18), draftedAt: daysAgo(0) }),
    rules: {
      draft: rules('draft', 2).map((r, i) => (i === 0 ? { ...r, conditions: [{ ...r.conditions[0], value: 300 }] } : r)),
      staged: [],
      active: rules('active', 1),
    },
    needsHuman: NEEDS_HUMAN, coverage: { ...MAPPED, version: 2 }, draftPending: true,
  }),
  staged: state({
    policy: linked({ latestVersion: 2, activeVersion: 1, activeSince: daysAgo(18), draftedAt: daysAgo(0) }),
    rules: {
      draft: [],
      staged: rules('staged', 2).map((r, i) => (i === 0 ? { ...r, conditions: [{ ...r.conditions[0], value: 300 }] } : r)),
      active: rules('active', 1),
    },
    needsHuman: NEEDS_HUMAN, coverage: { ...MAPPED, version: 2 }, draftPending: true,
  }),
};

const ok = <T,>(data: T): Result<T> => ({ ok: true, data });
const projects = ok([{ key: PROJECT, name: 'Refund Service' }, { key: 'FIN', name: 'Finance Operations' }]);
const byline = (location = '') => ({ type: 'confluence:contentBylineItem', content: { id: SAMPLE_PAGE_ID, type: 'page' }, location });
const editor = (query = `?pageId=${SAMPLE_PAGE_ID}`) => ({
  type: 'confluence:globalPage',
  location: `https://sample.atlassian.net/wiki/apps/sample/sample/rulebook${query}`,
});
const COACH_DISMISSED = { 'rulebook.coach.sentence-chip.dismissed': '1' };
const COACH_FRESH = { 'rulebook.coach.sentence-chip.dismissed': null };

// ---- interaction helpers for `after`
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitFor<T>(fn: () => T | null | undefined, ms = 4000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('harness: element not found');
    await wait(40);
  }
}
const button = (root: HTMLElement, text: string) =>
  waitFor(() => [...root.querySelectorAll('button')].find((b) => b.textContent?.trim() === text) ?? null);
async function click(root: HTMLElement, text: string) {
  (await button(root, text)).click();
}
/** Opens the inline editor of a rule word (its pill), by the pill's accessible label. */
async function openToken(root: HTMLElement, label: string, nth = 0) {
  const pill = await waitFor(() => [...root.querySelectorAll<HTMLButtonElement>('button.rb-tok-pill')].filter((b) => b.textContent?.startsWith(`${label}:`))[nth] ?? null);
  pill.click();
  await wait(60);
}
async function editToken(root: HTMLElement, label: string, value: string) {
  await openToken(root, label);
  const input = await waitFor(() => root.querySelector<HTMLInputElement>(`.rb-pop input[aria-label="${label}"]`));
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  setter.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
  await wait(30);
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await wait(200);
}

const changedSentences = sentences({
  1: { text: 'Refunds over $300 require Finance approval before Pay refund.', diff: 'changed', before: TEXT[1] },
  6: { id: 'b8c7d0e9f8', text: 'Refunds to a new card need a Finance check before Pay refund.', diff: 'added' },
});

export const SCENARIOS: Scenario[] = [
  // ---------------- byline
  { view: 'byline', name: 'loading', title: 'Loading', note: '3-line skeleton while the state loads.', extension: byline(), responses: { getPolicyState: 'pending' } },
  {
    view: 'byline', name: 'empty', title: 'Empty (no rules)', note: '"No rules yet" with the primary "Turn into rules".',
    extension: byline(), responses: { getPolicyState: ok(S.emptyLinked) },
  },
  {
    view: 'byline', name: 'empty-unlinked', title: 'Empty, not linked to a project', note: 'Primary sends the user to the editor project picker.',
    extension: byline(), responses: { getPolicyState: ok(S.empty) },
  },
  {
    view: 'byline', name: 'error', title: 'Error', note: 'Error SectionMessage with retry.',
    extension: byline(), responses: { getPolicyState: { ok: false, error: "Rulebook couldn't do that right now. Try again in a moment." } },
  },
  {
    view: 'byline', name: 'needs-access', title: 'Needs access (consent)', note: "Forge's NEEDS_AUTHENTICATION: allow access, then try again.",
    extension: byline(), responses: { getPolicyState: 'consent' },
  },
  {
    view: 'byline', name: 'rovo-unavailable', title: 'Rovo unavailable', note: '"Rovo unavailable: drafting without Rovo" note after Turn into rules.',
    extension: byline(), rovo: 'unavailable', responses: { getPolicyState: ok(S.emptyLinked) },
    after: (root) => click(root, 'Turn into rules'),
  },
  {
    view: 'byline', name: 'rules', title: 'Rules in force', note: 'Rule lines with lozenges and the coverage line.',
    extension: byline(), responses: { getPolicyState: ok(S.active) },
  },
  {
    view: 'byline', name: 'draft-pending', title: 'Draft differs (Preview impact)', note: 'Primary "Preview impact" when a draft waits.',
    extension: byline(), responses: { getPolicyState: ok(S.pending) },
  },
  {
    view: 'byline', name: 'drafted-without-rovo', title: 'Drafted without Rovo', note: 'Draft rules, labelled "Drafted without Rovo".',
    extension: byline(), responses: { getPolicyState: ok({ ...S.drafts, policy: linked({ source: 'fallback' }) }) },
  },

  // ---------------- editor
  { view: 'editor', name: 'loading', title: 'Loading', note: 'Sentence and per-card skeletons.', extension: editor(), responses: { getPolicyState: 'pending' } },
  {
    view: 'editor', name: 'error', title: 'Error', note: 'Error SectionMessage with retry.',
    extension: editor(), responses: { getPolicyState: { ok: false, error: "You don't have permission for this." } },
  },
  {
    view: 'editor', name: 'needs-access', title: 'Needs access (consent)', note: "Forge's NEEDS_AUTHENTICATION: allow access, then try again.",
    extension: editor(), responses: { getPolicyState: 'consent' },
  },
  { view: 'editor', name: 'no-page', title: 'No page id', note: 'Opened without ?pageId=.', extension: editor(''), responses: {} },
  {
    view: 'editor', name: 'empty', title: 'Empty (linked, no rules)', note: 'Empty CTA: Turn into rules / Draft without Rovo.',
    extension: editor(), storage: COACH_DISMISSED, responses: { getPolicyState: ok(S.emptyLinked) },
  },
  {
    view: 'editor', name: 'empty-unlinked', title: 'Empty, project picker', note: 'Policy not linked: pick a project you administer.',
    extension: editor(), storage: COACH_DISMISSED, responses: { getPolicyState: ok(S.empty), listAdminProjects: projects },
  },
  {
    view: 'editor', name: 'drafting', title: 'Rovo is reading', note: '"Rovo is reading your policy…" with a skeleton per sentence.',
    extension: editor(), responses: { getPolicyState: ok(S.emptyLinked), getDraftStatus: ok({ latestVersion: 0 }) },
    storage: { ...COACH_DISMISSED, [`rulebook.drafting.${SAMPLE_PAGE_ID}`]: JSON.stringify({ at: Date.now(), fromVersion: 0 }) },
  },
  {
    view: 'editor', name: 'drafting-new-version', title: 'Rovo drafting a new version', note: 'Rules exist; Rovo drafts v2 (cheap status poll, rules stay).',
    extension: editor(), responses: { getPolicyState: ok(S.active), getDraftStatus: ok({ latestVersion: 1, source: 'rovo' }) },
    storage: { ...COACH_DISMISSED, [`rulebook.drafting.${SAMPLE_PAGE_ID}`]: JSON.stringify({ at: Date.now(), fromVersion: 1 }) },
  },
  {
    view: 'editor', name: 'approve-more', title: 'More rules of the live version', note: 'v1 is live with one rule; approving the other drafts of v1 goes live at once.',
    extension: editor(), storage: COACH_DISMISSED,
    responses: {
      getPolicyState: ok({
        ...S.drafts,
        policy: linked({ activeVersion: 1, activeSince: daysAgo(2) }),
        rules: { draft: rules('draft', 1).slice(1), staged: [], active: rules('active', 1).slice(0, 1) },
      }),
    },
  },
  {
    view: 'editor', name: 'rovo-unavailable', title: 'Rovo unavailable', note: 'After Turn into rules when Rovo is unavailable.',
    extension: editor(), rovo: 'unavailable', storage: COACH_DISMISSED, responses: { getPolicyState: ok(S.emptyLinked) },
    after: (root) => click(root, 'Turn into rules'),
  },
  {
    view: 'editor', name: 'drafts', title: 'Drafts to review', note: 'Two panes, needs-a-human warning, inline tokens, sticky Approve 3 rules.',
    extension: editor(), storage: COACH_DISMISSED, responses: { getPolicyState: ok(S.drafts) },
  },
  {
    view: 'editor', name: 'selected', title: 'Sentence selected', note: 'Sentence §4 selected: its rule card is highlighted.',
    extension: editor(), storage: COACH_DISMISSED, responses: { getPolicyState: ok(S.drafts) },
    after: async (root) => {
      const el = await waitFor(() => root.querySelector<HTMLButtonElement>(`button[data-sentence-id="${ids[3]}"]`));
      el.click();
    },
  },
  {
    view: 'editor', name: 'first-run', title: 'First run (coach mark)', note: 'Coach mark on the first sentence chip.',
    extension: editor(), storage: COACH_FRESH, responses: { getPolicyState: ok(S.drafts) },
  },
  {
    view: 'editor', name: 'card-error', title: 'Per-card error', note: '"Couldn\'t map": a draft cites a field missing in the project.',
    extension: editor(), storage: COACH_DISMISSED,
    responses: {
      getPolicyState: ok({
        ...S.drafts,
        rules: {
          ...S.drafts.rules,
          draft: S.drafts.rules.draft.map((r, i) =>
            i === 2 ? { ...r, conditions: [{ fieldId: 'customfield_10999', fieldName: 'Refund total', op: '>' as const, value: 50 }] } : r),
        },
      }),
    },
  },
  {
    view: 'editor', name: 'edit-error', title: 'Inline edit refused', note: 'An edit the server refuses: the card shows why, is not approvable and is not counted in Approve.',
    extension: editor(), storage: COACH_DISMISSED,
    responses: {
      getPolicyState: ok(S.drafts),
      updateRule: {
        ok: false,
        error: "This rule can't be saved: Finance has 2 members, so 3 approvals could never be given.",
        fieldErrors: [{ path: 'requirement.minCount', message: 'Finance has 2 members' }],
      },
    },
    after: (root) => editToken(root, 'Number of approvals', '3'),
  },
  {
    view: 'editor', name: 'approved', title: 'Approved (success Flag)', note: 'After "Approve 3 rules" on a first version: Flag bottom-left, rules in force.',
    extension: editor(), storage: COACH_DISMISSED,
    responses: {
      getPolicyState: (_p, n) => ok(n === 0 ? S.drafts : S.active),
      approveRules: ok({ staged: 3, activated: 3, activatesOnPublish: false }),
    },
    after: (root) => click(root, 'Approve 3 rules'),
  },
  {
    view: 'editor', name: 'staged', title: 'Later version (draft beside the version in force)', note: 'v2 draft beside v1 in force: each changed rule shows its change.',
    extension: editor(), storage: COACH_DISMISSED, responses: { getPolicyState: ok(S.pending) },
  },
  {
    view: 'editor', name: 'staged-v2', title: 'Staged v2', note: 'v2 approved and staged until the page is published; the change from v1 shown.',
    extension: editor(), storage: COACH_DISMISSED, responses: { getPolicyState: ok(S.staged) },
  },
  {
    view: 'editor', name: 'token-menu', title: 'Editing a word (menu)', note: 'The comparison word opened: word operators in an inline menu.',
    extension: editor(), storage: COACH_DISMISSED, responses: { getPolicyState: ok(S.drafts) },
    after: (root) => openToken(root, 'Comparison for condition 1'),
  },
  {
    view: 'editor', name: 'token-input', title: 'Editing a word (value)', note: 'The amount opened: a one-line input with its hint.',
    extension: editor(), storage: COACH_DISMISSED, responses: { getPolicyState: ok(S.drafts) },
    after: (root) => openToken(root, 'Value for condition 1'),
  },
  {
    view: 'editor', name: 'read-only', title: 'Read-only', note: 'Not a project admin: rules as text, no edit or approve.',
    extension: editor(), storage: COACH_DISMISSED, responses: { getPolicyState: ok({ ...S.drafts, canEdit: false, catalogs: null }) },
  },
  {
    view: 'editor', name: 'page-changed', title: 'Page changed since drafting', note: 'Sentence diff: struck-through and underlined words; added and removed sentences.',
    extension: editor(), storage: COACH_DISMISSED,
    responses: {
      getPolicyState: ok({
        ...S.drafts,
        sentences: changedSentences,
        removedSentences: [{ id: ids[6], text: TEXT[6], n: 7 }],
        pageChanged: true,
        rules: { ...S.drafts.rules, draft: S.drafts.rules.draft.map((r, i) => (i === 0 ? { ...r, cites: [cite(1, true), cite(2)] } : r)) },
      }),
    },
  },
  {
    view: 'editor', name: 'fallback', title: 'Drafted without Rovo', note: 'Version drafted by the strict parser, labelled.',
    extension: editor(), storage: COACH_DISMISSED,
    responses: { getPolicyState: ok({ ...S.drafts, policy: linked({ source: 'fallback' }), rules: { ...S.drafts.rules, draft: S.drafts.rules.draft.slice(0, 1) }, coverage: { version: 1, mapped: 2, total: 7, needsHuman: 1, text: '2 of 7 sentences mapped · 1 needs a human' } }) },
  },
  {
    view: 'editor', name: 'preview', title: 'Impact preview placeholder', note: '?view=preview: honest placeholder until the impact preview exists.',
    extension: editor(`?pageId=${SAMPLE_PAGE_ID}&view=preview`), storage: COACH_DISMISSED, responses: { getPolicyState: ok(S.pending) },
  },
];
