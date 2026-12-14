import SectionMessage, { SectionMessageAction } from '@atlaskit/section-message';

/** The resolvers' refusal and fallback texts (src/security/authz.ts AUTHZ_MESSAGE, *_GENERIC in src/resolvers). */
const PERMISSION = "You don't have permission for this.";
const GENERIC = /couldn't do that right now/i;
/** src/store/warming.ts STORE_WARMING_MESSAGE: still being set up after the first load's minute of retries (Task 16n). */
const WARMING = /^setting up rulebook on this site/i;

export type ErrorCopy = { title: string; body: string; retry: boolean };

/**
 * What a failed load says. It names the object and the next step, never repeats the title in the body, and offers no
 * retry for a permission refusal (retrying can't change it).
 * - `what`: the object, lower case ("this policy", "the decisions").
 * - `where`: where its permission comes from ("Confluence", "Jira").
 */
export function errorCopy(error: string, what: string, where: string): ErrorCopy {
  const What = what.charAt(0).toUpperCase() + what.slice(1);
  if (error.trim() === PERMISSION) {
    return { title: `You can't view ${what}`, body: `Rulebook shows ${what} only to people who can view it in ${where}. Ask its owner for access.`, retry: false };
  }
  if (WARMING.test(error.trim())) {
    return { title: `${What} didn't load`, body: 'Rulebook is still being set up on this site. Try again in a moment.', retry: true };
  }
  if (GENERIC.test(error)) {
    return { title: `${What} didn't load`, body: `${where} didn't answer in time. Try again in a moment.`, retry: true };
  }
  return { title: `${What} didn't load`, body: error, retry: true };
}

export function LoadError({ error, what, where, onRetry }: { error: string; what: string; where: string; onRetry?: () => void }) {
  const c = errorCopy(error, what, where);
  return (
    <SectionMessage
      appearance={c.retry ? 'error' : 'warning'}
      title={c.title}
      actions={c.retry && onRetry ? [<SectionMessageAction key="retry" onClick={onRetry}>Try again</SectionMessageAction>] : undefined}
    >
      <p className="rb-p">{c.body}</p>
    </SectionMessage>
  );
}
