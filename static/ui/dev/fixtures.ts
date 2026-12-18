/**
 * DEV HARNESS ONLY. SAMPLE DATA: the sample Rulebook itself sets up (project "Refunds" RFS, group "Finance",
 * transition "Pay refund", page "Refund & Payments Policy"), so every state tells the live demo's
 * one story (UI gate 2 C-B1b, J-m6): v1 ($500) in force, the page edited to $300, previewed and staged as v2. The
 * figures come from the real generator and evaluator (fixturesPreview.ts). None of it is a real customer or record.
 */
import type { Catalogs, PolicyState, Result, RuleView, SentenceView, StagingView } from '../src/types';
import * as P from './fixturesPreview';
import { codeForParserReason, needsHumanItem, splitNeedsHuman } from '../../../src/domain/needsHuman';
import { POLICY_TITLE, policySentences } from '../../../src/sample/policy';
import { SAMPLE_PROJECT_NAME } from '../../../src/sample/data';

export type Responder = Result<unknown> | 'pending' | 'consent' | ((payload: Record<string, unknown>, callIndex: number) => Result<unknown>);
export type Scenario = {
  view: 'byline' | 'editor' | 'panel' | 'home';
  name: string;
  title: string;
  /** What the state shows, for the list page. */
  note: string;
  extension: Record<string, any>;
  responses: Record<string, Responder>;
  /** unavailable: the host says Rovo chat can't open here; disabled: Rovo is off for the site; error: another bridge failure. */
  rovo?: 'ok' | 'unavailable' | 'disabled' | 'error';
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

const GROUP = P.GROUP;
export const PAGE_TITLE = POLICY_TITLE;
/** The sample page's sentences (src/sample/policy.ts), word for word: the policy, then the sample notice as the last paragraph. */
const TEXT = policySentences(GROUP).map((s) => s.text);
const at = (part: string) => TEXT.findIndex((t) => t.includes(part));
/** Where each sentence of the story sits on the page (0-based): computed, never written down. */
const I = {
  about: at('This page is'), main: at('$500'), big: at('$5,000'), dispute: at('billing dispute'), self: at('does not count'), records: at('Each refund request'),
};
/** §N of the main sentence, as every surface shows it. */
export const MAIN_N = I.main + 1;
const ids = TEXT.map((_, i) => `${'abcdef0123456789'[i]}${(i + 1).toString(16)}f0c3d2e1`.slice(0, 10));
/** Open requests the $500 -> $300 edit affects: computed by the real evaluator, the same figure on every surface. */
const OPEN_AFFECTED = P.sampleRows().filter((r) => r.open && (r.after === 'block' || r.after === 'indeterminate') && r.before !== 'block' && r.before !== 'indeterminate').length;
const sentences = (over: Partial<Record<number, Partial<SentenceView>>> = {}): SentenceView[] =>
  TEXT.map((text, i) => ({ id: ids[i], n: i + 1, text, diff: 'same', ...over[i] }));

const CATALOGS: Catalogs = {
  fields: [
    { id: 'customfield_10050', name: 'Amount', type: 'number' },
    { id: 'customfield_10051', name: 'Customer plan', type: 'option' },
    { id: 'customfield_10052', name: 'Refund reason', type: 'text' },
  ],
  transitions: [
    { id: '31', name: 'Pay refund', toStatusId: '10003' },
    { id: '21', name: 'Approve', toStatusId: '10002' },
    { id: '41', name: 'Reopen', toStatusId: '10001' },
  ],
  issueTypes: ['Task'],
  groups: [GROUP, 'jira-software-users', 'site-admins'],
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
      id: `r-refund-500-v${version}`, version, status, sentenceIds: [ids[I.main]], cites: [cite(I.main)], scope: scope('31'),
      conditions: [{ fieldId: 'customfield_10050', fieldName: 'Amount', op: '>', value: 500 }],
      exceptions: [{ fieldId: 'customfield_10051', fieldName: 'Customer plan', op: '=', value: 'Enterprise' }],
      requirement: { group: GROUP, minCount: 1 }, ...(approvedAt ? { approvedAt } : {}),
    },
    {
      id: `r-refund-5000-v${version}`, version, status, sentenceIds: [ids[I.big]], cites: [cite(I.big)], scope: scope('31'),
      conditions: [{ fieldId: 'customfield_10050', fieldName: 'Amount', op: '>', value: 5000 }], exceptions: [],
      requirement: { group: GROUP, minCount: 2 }, ...(approvedAt ? { approvedAt } : {}),
    },
  ];
}

/**
 * Stored "needs a human" items in the server's own form (src/domain/needsHuman.ts: a page sentence and the copy for one
 * of the nine reason codes), in page order, one per sentence (Task 16d). The agent's codes for the sample page:
 */
const NEEDS_HUMAN = [needsHumanItem({ text: TEXT[I.dispute] }, 'judgment'), needsHumanItem({ text: TEXT[I.self] }, 'not_requirement')];
/** What Rulebook's own parser stores for the same two sentences ("Drafted without Rovo"): judgment, and a negation. */
const NEEDS_HUMAN_FALLBACK = [needsHumanItem({ text: TEXT[I.dispute] }, codeForParserReason('relies on judgment')), needsHumanItem({ text: TEXT[I.self] }, 'other')];

/**
 * What the server says of the sample's sentences once a version is drafted (judge fix 3, src/resolvers/editor.ts):
 * the self-approval sentence states the rule Rulebook always applies; the notice, the page description and the last
 * sentence require nothing (no normative word).
 * fixtureStory.test.ts checks these against the server's own sentenceRole.
 */
const ROLES: Partial<Record<number, SentenceView['role']>> = Object.fromEntries(
  TEXT.map((_, i) => [i, i === I.self ? 'built_in' : [I.main, I.big, I.dispute].includes(i) ? undefined : 'not_requirement'] as const).filter(([, r]) => r),
);

type StateOver = Partial<PolicyState> & { policy?: PolicyState['policy'] };
function state(over: StateOver = {}): PolicyState {
  const base: PolicyState = {
    pageId: SAMPLE_PAGE_ID, title: PAGE_TITLE, pageVersion: 4, policy: null,
    rules: { draft: [], staged: [], active: [] }, needsHuman: [], sentences: sentences(), removedSentences: [],
    coverage: { version: null, mapped: 0, total: TEXT.length, needsHuman: 0, text: `0 of ${TEXT.length} sentences mapped` },
    pageChanged: false, draftPending: false, canEdit: true, catalogs: CATALOGS,
  };
  const out = { ...base, ...over };
  if (!out.policy?.latestVersion) return out;
  // as served: only the items that really need a human, the sentences' roles, and the coverage that counts them
  const needsHuman = splitNeedsHuman(out.needsHuman, TEXT.map((text) => ({ text }))).needsHuman;
  const n = needsHuman.length;
  return {
    ...out,
    needsHuman,
    sentences: out.sentences.map((x) => {
      const i = TEXT.indexOf(x.text);
      return i >= 0 && ROLES[i] ? { ...x, role: ROLES[i] } : x;
    }),
    coverage: {
      ...out.coverage, needsHuman: n,
      text: `${out.coverage.mapped} of ${out.coverage.total} sentences mapped${n ? ` · ${n} need${n === 1 ? 's' : ''} a human` : ''}`,
    },
  };
}
const linked = (o: Partial<NonNullable<PolicyState['policy']>> = {}): PolicyState['policy'] => {
  const p = { id: 'sample-policy', projectKey: PROJECT, latestVersion: 1, activeVersion: null, activeSince: null, source: 'rovo' as const, draftedAt: daysAgo(0), ...o };
  // the server's one target version (nextVersionOf): latest + 1, or in force + 1
  return { ...p, nextVersion: o.nextVersion ?? Math.max(p.latestVersion, p.activeVersion ?? 0) + 1 };
};
const MAPPED = { version: 1, mapped: 2, total: TEXT.length, needsHuman: 1, text: `2 of ${TEXT.length} sentences mapped · 1 needs a human` };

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
const projects = ok([{ key: PROJECT, name: SAMPLE_PROJECT_NAME }]);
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

const TEXT_300 = TEXT[I.main].replace('$500', '$300');
const changedSentences = [
  ...sentences({ [I.main]: { text: TEXT_300, diff: 'changed', before: TEXT[I.main] } }),
  { id: 'b8c7d0e9f8', n: TEXT.length + 1, text: `Refunds to a new card need a ${GROUP} check before payment.`, diff: 'added' as const },
];
/** The real demo path: v1 in force, the page's unpublished draft says $300 (previewed at once). */
const pageDraft = (): PolicyState => ({ ...S.active, pageDraftDiffers: true, draftSentences: TEXT.map((t) => t.replace('$500', '$300')) });

/** What the strict parser drafts from the sample page ("Drafted without Rovo"). */
const fallbackState = (): PolicyState => state({ ...S.drafts, needsHuman: NEEDS_HUMAN_FALLBACK, policy: linked({ source: 'fallback' }), rules: { ...S.drafts.rules, draft: S.drafts.rules.draft.slice(0, 1) }, coverage: { version: 1, mapped: 1, total: TEXT.length, needsHuman: 2, text: `1 of ${TEXT.length} sentences mapped · 2 need a human` } });
/** The no-Rovo draft's answer, in the server's words (src/rovo/actions.ts). */
const NO_ROVO_DRAFT = ok({ saved: 1, needsHuman: 2, policyVersion: 1, message: `Saved 1 draft rule for ${PROJECT}; 2 items need a human. Drafts are not enforced until a person approves them in Rulebook.` });
/** Post-submit fix A1: Rovo isn't on the site, so Turn into rules drafts without Rovo at once. */
const noRovoResponses = (): Record<string, Responder> => ({
  getPolicyState: (_p, n) => ok(n === 0 ? S.emptyLinked : fallbackState()),
  draftWithoutRovo: NO_ROVO_DRAFT,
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
    view: 'byline', name: 'over-limit', title: 'Over the browse limit', note: 'getPolicyState refused by the browse limiter (security gate 2 M1(a)): the limit copy with retry.',
    extension: byline(), responses: { getPolicyState: { ok: false, error: 'Too many tries. Wait a moment and retry.' } },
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
    view: 'byline', name: 'rovo-unavailable', title: 'No Rovo: drafted in one click', note: 'Rovo is not on the site: Turn into rules drafts without Rovo at once, with a quiet note.',
    extension: byline(), rovo: 'disabled', responses: noRovoResponses(),
    after: (root) => click(root, 'Turn into rules'),
  },
  {
    view: 'byline', name: 'rovo-error', title: 'Rovo error (bridge failure)', note: 'Another bridge failure: the warning and "Draft without Rovo", as before.',
    extension: byline(), rovo: 'error', responses: { getPolicyState: ok(S.emptyLinked) },
    after: (root) => click(root, 'Turn into rules'),
  },
  {
    view: 'byline', name: 'rules', title: 'Rules in force', note: 'Rule lines with lozenges and the coverage line.',
    extension: byline(), responses: { getPolicyState: ok(S.active) },
  },
  {
    view: 'byline', name: 'page-draft', title: 'Unpublished page edit (Preview impact)', note: 'The page has an unpublished $500 to $300 edit: primary "Preview impact".',
    extension: byline(),
    responses: { getPolicyState: ok({ ...S.active, pageDraftDiffers: true, draftSentences: S.active.sentences.map((x) => x.text.replace('$500', '$300')) }) },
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
    view: 'editor', name: 'over-limit', title: 'Over the browse limit', note: 'getPolicyState refused by the browse limiter (security gate 2 M1(a)): the limit copy with retry.',
    extension: editor(), responses: { getPolicyState: { ok: false, error: 'Too many tries. Wait a moment and retry.' } },
  },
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
    view: 'editor', name: 'rovo-unavailable', title: 'No Rovo: drafted in one click', note: 'Rovo chat cannot open here: Turn into rules drafts without Rovo at once, with a quiet note.',
    extension: editor(), rovo: 'unavailable', storage: COACH_DISMISSED, responses: noRovoResponses(),
    after: (root) => click(root, 'Turn into rules'),
  },
  {
    view: 'editor', name: 'rovo-error', title: 'Rovo error (bridge failure)', note: 'Another bridge failure: the warning and "Draft without Rovo", as before.',
    extension: editor(), rovo: 'error', storage: COACH_DISMISSED, responses: { getPolicyState: ok(S.emptyLinked) },
    after: (root) => click(root, 'Turn into rules'),
  },
  {
    view: 'editor', name: 'drafts', title: 'Drafts to review', note: 'Two panes, needs-a-human warning, inline tokens, sticky Approve 3 rules.',
    extension: editor(), storage: COACH_DISMISSED, responses: { getPolicyState: ok(S.drafts) },
  },
  {
    view: 'editor', name: 'selected', title: 'Sentence selected', note: `Sentence §${I.big + 1} selected: its rule card is highlighted.`,
    extension: editor(), storage: COACH_DISMISSED, responses: { getPolicyState: ok(S.drafts) },
    after: async (root) => {
      const el = await waitFor(() => root.querySelector<HTMLButtonElement>(`button[data-sentence-id="${ids[I.big]}"]`));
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
            i === 1 ? { ...r, conditions: [{ fieldId: 'customfield_10999', fieldName: 'Refund total', op: '>' as const, value: 5000 }] } : r),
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
        error: `This rule can't be saved: ${GROUP} has 2 members, so 3 approvals could never be given.`,
        fieldErrors: [{ path: 'requirement.minCount', message: `${GROUP} has 2 members` }],
      },
    },
    after: (root) => editToken(root, 'Number of approvals', '3'),
  },
  {
    view: 'editor', name: 'approved', title: 'Approved (success Flag)', note: 'After "Approve 2 rules" on a first version: Flag bottom-left, rules in force, Pay refund runs the check.',
    extension: editor(), storage: COACH_DISMISSED,
    responses: {
      getPolicyState: (_p, n) => ok(n === 0 ? S.drafts : S.active),
      approveRules: ok({ staged: 2, activated: 2, activatesOnPublish: false, enforcement: [{ transitionId: '31', transitionName: 'Pay refund', state: 'runs' }] }),
    },
    after: (root) => click(root, 'Approve 2 rules'),
  },
  {
    view: 'editor', name: 'approved-no-check', title: 'Approved, check missing (J-B1)', note: 'Approved, but Pay refund does not run "Rulebook policy check": the exact path to add it.',
    extension: editor(), storage: COACH_DISMISSED,
    responses: {
      getPolicyState: (_p, n) => ok(n === 0 ? S.drafts : S.active),
      approveRules: ok({ staged: 2, activated: 2, activatesOnPublish: false, enforcement: [{ transitionId: '31', transitionName: 'Pay refund', state: 'missing' }] }),
    },
    after: (root) => click(root, 'Approve 2 rules'),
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
    view: 'editor', name: 'read-only', title: 'Read-only', note: "Can't edit the page: rules as text, no edit or approve.",
    extension: editor(), storage: COACH_DISMISSED, responses: { getPolicyState: ok({ ...S.drafts, canEdit: false, canEditPage: false, catalogs: null }) },
  },
  {
    view: 'editor', name: 'handoff', title: 'Approval hand-off (page editor, not a project admin)',
    note: 'A finance lead who edits the page but isn\'t a Jira admin: "A project admin for RFS approves these rules" and "Copy link for a project admin".',
    extension: editor(), storage: COACH_DISMISSED, responses: { getPolicyState: ok({ ...S.drafts, canEdit: false, canEditPage: true, catalogs: null }) },
  },
  {
    view: 'editor', name: 'handoff-copied', title: 'Approval hand-off: link copied', note: 'After "Copy link for a project admin": the Flag says who to send it to.',
    extension: editor(), storage: COACH_DISMISSED, responses: { getPolicyState: ok({ ...S.drafts, canEdit: false, canEditPage: true, catalogs: null }) },
    after: (root) => click(root, 'Copy link for a project admin'),
  },
  {
    view: 'editor', name: 'page-changed', title: 'Page changed since drafting', note: 'Sentence diff: struck-through and underlined words; added and removed sentences.',
    extension: editor(), storage: COACH_DISMISSED,
    responses: {
      getPolicyState: ok(state({
        ...S.drafts,
        sentences: changedSentences,
        removedSentences: [{ id: ids[I.records], text: TEXT[I.records], n: I.records + 1 }],
        pageChanged: true,
        rules: { ...S.drafts.rules, draft: S.drafts.rules.draft.map((r, i) => (i === 0 ? { ...r, cites: [cite(I.main, true)] } : r)) },
      })),
    },
  },
  {
    view: 'editor', name: 'fallback', title: 'Drafted without Rovo', note: 'Version drafted by the strict parser, labelled.',
    extension: editor(), storage: COACH_DISMISSED,
    responses: { getPolicyState: ok(fallbackState()) },
  },
  ...previewScenarios(),
  ...stagingScenarios(),
];

// ---------------- stage -> publish (Task 14)
function stagingScenarios(): Scenario[] {
  const sv = (o: Partial<StagingView> = {}): StagingView => ({ version: 2, state: 'staged', stagedAt: daysAgo(0), notPreviewed: 0, openAffected: OPEN_AFFECTED, ...o });
  const staged = { version: 2, staged: 2, notPreviewed: 0, openAffected: OPEN_AFFECTED };
  // staged from the previewed page draft: the published page still says $500 until it is published
  const stagedState = (o: Partial<StagingView> = {}) => ({ ...S.staged, pageDraftDiffers: true, draftSentences: TEXT.map((t) => t.replace('$500', '$300')), staging: sv(o) });
  const text300 = TEXT_300;
  const activeV2 = rules('active', 2).map((r, i) => (i === 0
    ? { ...r, approvedAt: daysAgo(0), conditions: [{ ...r.conditions[0], value: 300 }], cites: [{ ...cite(I.main), text: text300 }] }
    : { ...r, approvedAt: daysAgo(0) }));
  const liveState = state({
    policy: linked({ latestVersion: 2, activeVersion: 2, activeSince: daysAgo(0), draftedAt: daysAgo(0) }),
    rules: { draft: [], staged: [], active: activeV2 }, needsHuman: NEEDS_HUMAN, coverage: { ...MAPPED, version: 2 },
    staging: sv({ state: 'active', activatedAt: daysAgo(0), flagged: OPEN_AFFECTED }), pageVersion: 5,
    // the published page now says $300 (what was previewed and staged)
    sentences: sentences({ [I.main]: { text: text300 } }),
  });
  const ext = editor(`?pageId=${SAMPLE_PAGE_ID}&view=preview`);
  const pre = { view: 'editor' as const, extension: ext, storage: COACH_DISMISSED };
  const noPrompt = ok({ show: false });
  const done: Responder = () => ok(P.replayView({ start: P.started({ windowDays: 30, replayId: 'sample-replay-30' }) }));
  const stage = async (root: HTMLElement) => {
    await wait(1600);
    await click(root, 'Stage change');
    await wait(700);
  };
  /** Before staging: v1 in force and the page draft says $300 (previewed at once). */
  const edited = pageDraft();
  /** getPolicyState: the edited page first, then (after staging) the given state. */
  const before = (after: PolicyState): Responder => (_p, n) => ok(n === 0 ? edited : after);
  return [
    {
      ...pre, name: 'preview-stage-ready', title: 'Stage: ready', note: 'Preview done: the live primary "Stage change" with what it will do.',
      responses: { getPolicyState: ok(edited), startReplay: P.startFor(), getReplay: done, feedbackPrompt: noPrompt },
      after: async (root) => {
        await wait(1600);
        const bar = await waitFor(() => root.querySelector<HTMLElement>('.rb-stage-bar'));
        bar.scrollIntoView({ block: 'center' });
      },
    },
    {
      ...pre, name: 'preview-staged', title: 'Stage: staged (Flag)', note: 'After Stage change: Flag bottom-left, the bar shows "Staged as v2 · waiting for the page to be published with this text".',
      responses: {
        getPolicyState: before(stagedState()), startReplay: P.startFor(), getReplay: done, feedbackPrompt: noPrompt,
        stageChange: ok(staged), getDraftStatus: ok({ latestVersion: 2, staging: sv() }),
      },
      after: stage,
    },
    {
      ...pre, name: 'preview-staged-waiting', title: 'Stage: waiting for publish',
      note: 'After Stage change, the Flag dismissed: the bar\'s explicit waiting state, "Staged as v2 · waiting for the page to be published with this text".',
      responses: {
        getPolicyState: before(stagedState()), startReplay: P.startFor(), getReplay: done, feedbackPrompt: noPrompt,
        stageChange: ok(staged), getDraftStatus: ok({ latestVersion: 2, staging: sv() }),
      },
      after: async (root) => {
        await stage(root);
        // the success Flag auto-dismisses after 8 s; wait it out so the bar shows on its own
        await wait(9000);
      },
    },
    {
      ...pre, name: 'preview-staged-differs', title: 'Stage: published text differs', note: 'The page was published with other text: staged stays, "Preview again".',
      responses: {
        getPolicyState: before(stagedState({ publishedDiffers: 5 })), startReplay: P.startFor(), getReplay: done, feedbackPrompt: noPrompt,
        stageChange: ok(staged), getDraftStatus: ok({ latestVersion: 2, staging: sv({ publishedDiffers: 5 }) }),
      },
      after: stage,
    },
    {
      ...pre, name: 'preview-staged-live', title: 'Stage: already published (live at once)', note: 'The page already had the previewed text: v2 live, open requests flagged.',
      responses: {
        getPolicyState: before(liveState), startReplay: P.startFor(), getReplay: done, feedbackPrompt: noPrompt,
        stageChange: ok({ ...staged, activated: { checking: OPEN_AFFECTED } }),
      },
      after: stage,
    },
    {
      ...pre, name: 'preview-stage-error', title: 'Stage: refused (preview again)', note: 'The rules in force changed since the preview: inline error with "Preview again".',
      responses: {
        getPolicyState: ok(edited), startReplay: P.startFor(), getReplay: done, feedbackPrompt: noPrompt,
        stageChange: { ok: false, error: 'The rules in force changed since this preview. Preview again, then stage it.', code: 'PREVIEW_AGAIN' },
      },
      after: stage,
    },
    {
      view: 'editor', name: 'staged-change', title: 'Staged change (waiting for publish)', note: 'v2 staged from the preview: header status, the staged rules, what happens on publish.',
      extension: editor(), storage: COACH_DISMISSED,
      responses: { getPolicyState: ok(stagedState({ notPreviewed: 1 })), getDraftStatus: ok({ latestVersion: 2, staging: sv({ notPreviewed: 1 }) }) },
    },
    {
      view: 'editor', name: 'staged-differs', title: 'Staged, published text differs', note: 'Page v5 published with other text: warning with "Preview again".',
      extension: editor(), storage: COACH_DISMISSED,
      responses: { getPolicyState: ok(stagedState({ publishedDiffers: 5 })), getDraftStatus: ok({ latestVersion: 2, staging: sv({ publishedDiffers: 5 }) }) },
    },
    {
      view: 'editor', name: 'goes-live', title: 'Goes live (lozenge cross-fade)', note: 'Staged, then the publish lands: the poll reloads and the lozenge cross-fades Staged to Active.',
      extension: editor(), storage: COACH_DISMISSED,
      responses: {
        getPolicyState: (_p, n) => ok(n === 0 ? stagedState() : liveState),
        getDraftStatus: ok({ latestVersion: 2, staging: sv({ state: 'active', flagged: OPEN_AFFECTED }) }),
      },
      after: async () => {
        await wait(5600);
      },
    },
    {
      view: 'byline', name: 'staged', title: 'Staged change', note: '"v2 staged · goes live on publish" with the Staged lozenge; a sentence not previewed.',
      extension: byline(), responses: { getPolicyState: ok(stagedState({ notPreviewed: 1 })) },
    },
    {
      view: 'byline', name: 'staged-differs', title: 'Published text differs', note: 'Warning and the primary "Preview again".',
      extension: byline(), responses: { getPolicyState: ok(stagedState({ publishedDiffers: 5 })) },
    },
    {
      view: 'byline', name: 'activated', title: 'Activated', note: '"v2 active · 3 requests flagged" with the Active lozenge.',
      extension: byline(), responses: { getPolicyState: ok(liveState) },
    },
    {
      view: 'byline', name: 'activated-flagging', title: 'Activated, flag pass running', note: '"v2 active · flagging 3 open requests…" until the flag consumer finishes (task 16p).',
      extension: byline(), responses: { getPolicyState: ok({ ...liveState, staging: sv({ state: 'active', activatedAt: daysAgo(0), flagged: 0, flagging: true }) }) },
    },
    {
      view: 'byline', name: 'activated-unchecked', title: 'Activated, some not checked', note: '"v2 active · 1 request flagged · 2 not checked".',
      extension: byline(), responses: { getPolicyState: ok({ ...liveState, staging: sv({ state: 'active', activatedAt: daysAgo(0), flagged: 1, unchecked: 2 }) }) },
    },
    {
      view: 'byline', name: 'activated-late', title: 'Activated after an unstage', note: 'The publish won the race: "Unstage arrived after publish; v2 is in force.", nobody flagged.',
      extension: byline(), responses: { getPolicyState: ok({ ...liveState, staging: sv({ state: 'active', activatedAt: daysAgo(0), flagged: 0, unstagedLate: true }) }) },
    },
    {
      view: 'byline', name: 'staged-expired', title: 'Staged change expired', note: 'Staged 15 days ago: "Staged change expired. Preview again."',
      extension: byline(), responses: { getPolicyState: ok(stagedState({ stagedAt: daysAgo(15), expired: true })) },
    },
    {
      view: 'editor', name: 'staged-expired', title: 'Staged change expired', note: 'Warning with "Preview again" and "Unstage".',
      extension: editor(), storage: COACH_DISMISSED,
      responses: { getPolicyState: ok(stagedState({ stagedAt: daysAgo(15), expired: true })), getDraftStatus: ok({ latestVersion: 2, staging: sv({ stagedAt: daysAgo(15), expired: true }) }) },
    },
    {
      ...pre, name: 'preview-unstaged', title: 'Stage: unstaged again', note: 'Stage change, then Unstage: Flag "Unstaged v2", the bar offers Stage change again.',
      responses: {
        getPolicyState: (_p, n) => ok(n === 1 ? stagedState() : edited), startReplay: P.startFor(), getReplay: done, feedbackPrompt: noPrompt,
        stageChange: ok(staged), unstageChange: ok({ version: 2 }),
        getDraftStatus: ok({ latestVersion: 2, staging: sv() }),
      },
      after: async (root) => {
        await stage(root);
        await click(root, 'Unstage');
        await wait(700);
      },
    },
  ];
}

// ---------------- impact preview (Task 13)
function previewScenarios(): Scenario[] {
  const ext = editor(`?pageId=${SAMPLE_PAGE_ID}&view=preview`);
  const base = { view: 'editor' as const, extension: ext, storage: COACH_DISMISSED };
  const noPrompt = ok({ show: false });
  // getReplay answers for the window the replay was started with (the fixture replay id carries it)
  const done = (o: Parameters<typeof P.replayView>[0] = {}): Responder => (p) => {
    const days = Number(/-(\d+)$/.exec(String(p.replayId ?? ''))?.[1] ?? 30);
    const { windowStart: _s, windowEnd: _e, ...keep } = o.start ?? P.started();
    // sample rows for that window (the 30-day sample scaled), unless the state gives its own
    const rows = o.rows ?? (days === 30 ? undefined : P.sampleRows(500, o.to ?? 300, days));
    return ok(P.replayView({ ...o, ...(rows ? { rows } : {}), start: P.started({ ...keep, windowDays: days, replayId: `sample-replay-${days}` }) }));
  };
  const draft = (getReplay: Responder, extra: Record<string, Responder> = {}): Record<string, Responder> => ({
    getPolicyState: ok(pageDraft()), startReplay: P.startFor(), getReplay, feedbackPrompt: noPrompt, saveFeedback: ok({ saved: true }), ...extra,
  });
  const tab = (label: string) => async (root: HTMLElement) => {
    const t = await waitFor(() => [...root.querySelectorAll<HTMLElement>('[role="tab"]')].find((x) => x.textContent?.startsWith(label)) ?? null);
    t.click();
    await wait(200);
  };
  const editAmount = async (root: HTMLElement) => {
    const area = await waitFor(() => root.querySelector<HTMLTextAreaElement>('.rb-preview-edit textarea'));
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    setter.call(area, area.value.replace('over $500', 'over $300'));
    area.dispatchEvent(new Event('input', { bubbles: true }));
    await wait(100);
  };
  const notes = P.started({ sentences: P.DIFF_NOTES, notPreviewed: [{ text: `"${P.NEW_CARD.replace(/\.$/, '')}"`, reason: 'needs a human (relies on judgment: "where appropriate"); not previewed' }], notes: ["Open requests created more than 90 days ago aren't previewed."] });
  const loosened = P.started({ sentences: P.DIFF_800 });
  // a partial run: the newest 40 past requests not read (the replay reads oldest first)
  const all = P.sampleRows();
  const pastKeys = all.filter((r) => !r.open).sort((a, b) => a.date.localeCompare(b.date)).map((r) => r.key);
  const unread = pastKeys.slice(-40);
  const partialRows = all.filter((r) => !unread.includes(r.key));
  return [
    {
      ...base, name: 'preview-draft-diff', title: 'Preview: page draft, done', note: 'Draft differs: previewed at once. Diff, headline, strip, tabs.',
      responses: draft(done()),
    },
    {
      ...base, name: 'preview-proposed-edit', title: 'Preview: proposed edit box', note: 'Page matches the rules: edit a sentence ($500 to $300), then Preview this edit.',
      responses: { getPolicyState: ok(S.active), startReplay: P.startFor(), getReplay: done(), feedbackPrompt: noPrompt },
      after: editAmount,
    },
    {
      ...base, name: 'preview-proposed-done', title: 'Preview: proposed edit, done', note: 'After Preview this edit.',
      responses: { getPolicyState: ok(S.active), startReplay: P.startFor(), getReplay: done(), feedbackPrompt: noPrompt },
      after: async (root) => {
        await editAmount(root);
        await click(root, 'Preview this edit');
        await wait(1600);
      },
    },
    {
      ...base, name: 'preview-progress', title: 'Preview: replaying', note: '"Replaying 84 of about 145 requests, open ones included…", progress bar, skeleton strip.',
      responses: draft(ok(P.replayView({ status: 'running', progress: 58 }))),
    },
    {
      ...base, name: 'preview-done-open', title: 'Preview: open requests tab', note: 'Open requests affected.',
      responses: draft(done()), after: tab('Open'), // "Open requests (3)", or "Open 3" at 390 (taste-1 ruling 8)
    },
    {
      ...base, name: 'preview-done-unchanged', title: 'Preview: unchanged tab', note: 'Unchanged requests (blocked either way, or passing).',
      responses: draft(done()), after: tab('Unchanged'),
    },
    {
      ...base, name: 'preview-tooltip', title: 'Preview: strip tooltip (keyboard)', note: 'Strip focused, arrow key on a newly blocked request.',
      responses: draft(done()),
      after: async (root) => {
        const plot = await waitFor(() => root.querySelector<HTMLElement>('.rb-strip-plot'));
        plot.focus();
        // keyboard focus lands on the first newly blocked request and shows its tooltip
        plot.focus();
        await wait(150);
      },
    },
    {
      ...base, name: 'preview-allowed', title: 'Preview: loosening edit', note: '$500 to $800: a fourth tab, "Would no longer be blocked".',
      responses: draft(done({ start: loosened, to: 800 }), { startReplay: P.startFor({ sentences: P.DIFF_800 }) }),
      // captured once the replay is done (UI gate 2 C-M12), not at "Waiting to start"
      after: async (root) => {
        await waitFor(() => root.querySelector('.rb-strip-plot'), 6000);
        await wait(900);
      },
    },
    {
      ...base, name: 'preview-partial', title: 'Preview: partial result', note: 'One chunk unread: the banner says which and why.',
      responses: draft(done({
        rows: partialRows,
        extra: { partial: true, notRead: unread.length, failed: [{ keys: unread, reason: 'Jira asked Rulebook to slow down, so these requests were not read.' }] },
      })),
    },
    {
      ...base, name: 'preview-notes', title: 'Preview: notes', note: 'A sentence not previewed and the older-open-requests note.',
      responses: draft(done({ start: notes }), { startReplay: P.startFor({ sentences: notes.sentences, notPreviewed: notes.notPreviewed, notes: notes.notes }) }),
    },
    {
      ...base, name: 'preview-empty', title: 'Preview: empty window', note: 'No past requests in the last 7 days: pick a wider window.',
      responses: draft(done({ rows: [] }), { startReplay: P.startFor({}) }),
      after: async (root) => {
        await wait(1600);
        await click(root, 'Last 7 days');
        await wait(1600);
      },
    },
    {
      ...base, name: 'preview-failed-stale', title: 'Preview: stopped (took too long)', note: 'The run went silent: plain next steps.',
      responses: draft(ok(P.replayView({ status: 'failed', view: { error: 'The preview took too long and stopped. Try a shorter window.' } }))),
    },
    {
      ...base, name: 'preview-expired', title: 'Preview: expired', note: 'getReplay refuses a preview older than 14 days.',
      responses: draft({ ok: false, error: 'This preview has expired. Run it again.', code: 'PREVIEW_EXPIRED' }),
    },
    {
      ...base, name: 'preview-refused-window', title: 'Preview: window too large', note: 'startReplay refused over 1,000 requests.',
      responses: draft(done(), { startReplay: { ok: false, error: 'Narrow the window (limit 1,000 requests).', code: 'NARROW_WINDOW' } }),
    },
    {
      ...base, name: 'preview-proposed-refused', title: 'Preview: proposed edit, window too large', note: 'Proposed path refused; "Try the last 7 days" re-runs the same edit (the 7-day run succeeds).',
      responses: {
        getPolicyState: ok(S.active), feedbackPrompt: noPrompt, getReplay: done(),
        startReplay: (p) => (Number(p.windowDays) > 7 ? { ok: false, error: 'Narrow the window (limit 1,000 requests).', code: 'NARROW_WINDOW' } : P.startFor()(p)),
      },
      after: async (root) => {
        await editAmount(root);
        await click(root, 'Preview this edit');
        await wait(400);
      },
    },
    {
      ...base, name: 'preview-proposed-refused-retried', title: 'Preview: proposed edit, retried at 7 days', note: 'After "Try the last 7 days" on the refusal: the same edit over 7 days.',
      responses: {
        getPolicyState: ok(S.active), feedbackPrompt: noPrompt, getReplay: done(),
        startReplay: (p) => (Number(p.windowDays) > 7 ? { ok: false, error: 'Narrow the window (limit 1,000 requests).', code: 'NARROW_WINDOW' } : P.startFor()(p)),
      },
      after: async (root) => {
        await editAmount(root);
        await click(root, 'Preview this edit');
        await wait(400);
        await click(root, 'Try the last 7 days');
        await wait(1600);
      },
    },
    {
      ...base, name: 'preview-limited', title: 'Preview: too many tries', note: 'The limiter refused a start.',
      responses: draft(done(), { startReplay: { ok: false, error: 'Too many tries. Wait a moment and retry.' } }),
    },
    {
      ...base, name: 'preview-feedback', title: 'Preview: feedback prompt', note: 'First completed preview: the one-question prompt below the results.',
      responses: draft(done(), { feedbackPrompt: ok({ show: true }) }),
      after: async (root) => {
        await waitFor(() => root.querySelector('.rb-feedback'), 6000);
        root.querySelector('.rb-feedback')?.scrollIntoView({ block: 'center' });
        await wait(300);
      },
    },
    {
      ...base, name: 'preview-feedback-over', title: 'Preview: feedback comment too long', note: '612 characters: the counter is an error and Send is off (nothing is cut).',
      responses: draft(done(), { feedbackPrompt: ok({ show: true }) }),
      after: async (root) => {
        await wait(1600);
        await click(root, 'Yes');
        const area = await waitFor(() => root.querySelector<HTMLTextAreaElement>('#rb-feedback-comment'));
        const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
        setter.call(area, 'The $300 line would have stopped refunds we approve by phone. '.repeat(10).slice(0, 612));
        area.dispatchEvent(new Event('input', { bubbles: true }));
        await wait(150);
      },
    },
    {
      ...base, name: 'preview-feedback-already', title: 'Preview: feedback already given', note: 'The server had an answer already (saved: false).',
      responses: draft(done(), { feedbackPrompt: ok({ show: true }), saveFeedback: ok({ saved: false }) }),
      after: async (root) => {
        await wait(1600);
        await click(root, 'No');
        await click(root, 'Send answer');
        await wait(300);
      },
    },
    {
      ...base, name: 'preview-read-only', title: 'Preview: read-only user', note: 'No edit access: no replay is started.',
      responses: { getPolicyState: ok({ ...pageDraft(), canEdit: false, catalogs: null }) },
    },
  ];
}
