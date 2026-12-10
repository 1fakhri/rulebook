import { useEffect, useRef, useState } from 'react';
import Button from '@atlaskit/button/new';
import Heading from '@atlaskit/heading';
import { PolicyQuote } from '../../components/PolicyQuote';
import { RuleSentence } from '../../components/RuleSentence';

const EXAMPLE = {
  conditions: [{ fieldId: 'amount', fieldName: 'Amount', op: '>' as const, value: 500 }],
  exceptions: [],
  requirement: { group: 'Finance', minCount: 1 },
  scope: { transitionName: 'Pay refund' },
};

/**
 * "Add a policy page": the home's primary action. Policies start in Confluence, so this is a plain how-to (no new
 * backend), in a native modal dialog (focus kept inside, Escape closes, focus returns to the button).
 */
export function AddPolicy({ appearance = 'primary' }: { appearance?: 'primary' | 'default' }) {
  const [open, setOpen] = useState(false);
  const dialog = useRef<HTMLDialogElement | null>(null);
  const opener = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    const d = dialog.current;
    if (!d) return;
    if (open && !d.open) d.showModal?.();
    if (!open && d.open) d.close();
  }, [open]);

  return (
    <>
      <Button ref={opener} appearance={appearance} onClick={() => setOpen(true)}>
        Add a policy page
      </Button>
      <dialog
        ref={dialog}
        className="rb-modal"
        aria-labelledby="rb-add-title"
        onClose={() => {
          setOpen(false);
          opener.current?.focus();
        }}
        onClick={(e) => {
          if (e.target === dialog.current) setOpen(false);
        }}
      >
        {open && (
          <div className="rb-modal-body rb-stack-200">
            <Heading size="medium" as="h2" id="rb-add-title">
              Add a policy page
            </Heading>
            <p className="rb-p">Policies live in Confluence. Any page that says who must approve what works, one requirement per sentence.</p>
            <ol className="rb-steps">
              <li>
                <span className="rb-strong">Open the policy page in Confluence.</span> Write each requirement as one sentence:
                <div className="rb-modal-example rb-stack-100">
                  <PolicyQuote items={[{ key: 'ex', n: 2, text: 'Refunds over $500 require Finance approval before Pay refund.' }]} />
                  <p className="rb-meta">becomes</p>
                  <RuleSentence rule={EXAMPLE} />
                </div>
              </li>
              <li>
                <span className="rb-strong">Choose Rulebook in the page byline,</span> under the page title, then <span className="rb-strong">Turn into rules</span>.
              </li>
              <li>
                <span className="rb-strong">Pick the Jira project, review each rule beside its sentence, and approve.</span> The policy then appears here.
              </li>
              <li>
                <span className="rb-strong">In Jira, add the validator “Rulebook policy check”</span> to that transition in the project's workflow, so Jira
                runs the check. The sample project has it already.
              </li>
            </ol>
            <p className="rb-meta">Nothing is enforced until you approve. You need edit access to the page and admin rights on the Jira project.</p>
            <div className="rb-modal-actions">
              <Button appearance="primary" onClick={() => setOpen(false)} autoFocus>
                Got it
              </Button>
            </div>
          </div>
        )}
      </dialog>
    </>
  );
}
