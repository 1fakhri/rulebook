import { router } from '@forge/bridge';
import SectionMessage, { SectionMessageAction } from '@atlaskit/section-message';
import { NEEDS_ACCESS_COPY } from '../consent';

/**
 * Forge needs the user to allow access (NEEDS_AUTHENTICATION). The host shows its own "Allow access" prompt;
 * @forge/bridge has no consent action, so this offers "Try again" (re-run the call) and "Reload".
 */
export function NeedsAccess({ onRetry }: { onRetry: () => void }) {
  const reload = () => {
    void router.reload().catch(() => window.location.reload());
  };
  return (
    <SectionMessage
      appearance="warning"
      title="Allow Rulebook to work as you"
      actions={[
        <SectionMessageAction key="retry" onClick={onRetry}>
          Try again
        </SectionMessageAction>,
        <SectionMessageAction key="reload" onClick={reload}>
          Reload
        </SectionMessageAction>,
      ]}
    >
      <p className="rb-p">{NEEDS_ACCESS_COPY}</p>
    </SectionMessage>
  );
}
