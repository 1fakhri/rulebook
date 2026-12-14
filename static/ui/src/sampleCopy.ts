/**
 * What Rulebook's own setup copy says the sample is (taste-3 ruling 1: realistic names, labelled as sample data once
 * per surface owner; this is Rulebook's own surface). The production bundle can't import the server's sample modules,
 * so these mirror them; sampleCopy.test.ts checks every value against src/sample/data.ts and src/sample/policy.ts.
 */
export const SAMPLE_PROJECT = 'Refunds';
export const SAMPLE_GROUP = 'Finance';
export const SAMPLE_SPACE = 'Finance policies';
export const SAMPLE_PAGE_TITLE = 'Refund & Payments Policy';
/** Past plus open requests the setup creates. */
export const SAMPLE_REQUESTS = 145;
/** The page's main sentence and its number on the page (after the page description; the notice closes the page). */
export const SAMPLE_MAIN_N = 2;
/**
 * The names the setup copy uses (Task 16j): once the setup has them, the project, space and group as the site really
 * calls them (a group "Finance 2", a space carried from an earlier setup); the planned names before that.
 */
export function sampleNames(view?: { projectName?: string; spaceName?: string; group?: string } | null): { project: string; space: string; group: string } {
  return { project: view?.projectName || SAMPLE_PROJECT, space: view?.spaceName || SAMPLE_SPACE, group: view?.group || SAMPLE_GROUP };
}
export const sampleMainSentence = (group = SAMPLE_GROUP) =>
  `Refunds over $500 require ${group} approval before payment unless the customer is on an Enterprise plan.`;
