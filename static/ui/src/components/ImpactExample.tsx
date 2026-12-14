import { useMemo } from 'react';
import Heading from '@atlaskit/heading';
import { Lozenge } from './Lozenge';
import { OutcomeStrip } from './OutcomeStrip';
import { SentenceDiff } from './SentenceDiff';
import { headlineParts, headlineText } from '../previewModel';
import { SAMPLE_MAIN_N } from '../sampleCopy';
import { exampleFigures, sampleImpactExample, sampleSentenceAt } from '../sampleImpact';

/**
 * First run's "What you'll see" (taste-4 ruling 1): the impact preview's best moment, shown on arrival. The sample's own
 * $500 -> $300 edit, its headline sentence and the real OutcomeStrip, all from the sample's requests judged in code
 * (src/sampleImpact.ts). Labelled "Example" so it never reads as the site's data. Static: nothing runs or is stored.
 * The strip spans the content width on one row of per-request marks at any width from 600px (taste-5 ruling 1).
 */
export function ImpactExample() {
  const ex = useMemo(() => sampleImpactExample(), []);
  const figures = useMemo(() => exampleFigures(ex.rows, ex.windowDays), [ex]);
  const parts = headlineParts(figures);
  const text = headlineText(figures);
  const after = sampleSentenceAt(ex.to);
  return (
    <section className="rb-example" aria-labelledby="rb-example-title">
      <div className="rb-row rb-row--tight">
        <Heading size="xsmall" as="h2" id="rb-example-title">
          What you'll see
        </Heading>
        <Lozenge>Example</Lozenge>
      </div>
      <SentenceDiff
        sentences={[{ kind: 'changed', before: sampleSentenceAt(ex.from), after, preview: 'previewed' }]}
        page={[{ n: SAMPLE_MAIN_N, text: after }]}
        label="Example edit to the sample policy"
      />
      <p className="rb-headline rb-example-headline">
        <span aria-hidden="true">
          {parts.map((p, i) => (typeof p === 'string' ? <span key={i}>{p}</span> : <strong key={i} className="rb-figure">{p.figure.toLocaleString('en-US')}</strong>))}
        </span>
        <span className="rb-visually-hidden">{`Example: ${text}`}</span>
      </p>
      <OutcomeStrip rows={ex.rows} windowStart={ex.windowStart} windowEnd={ex.windowEnd} label={`Example: ${text}`} rules={ex.rules} tabs={false} oneRow />
    </section>
  );
}
