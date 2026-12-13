import Heading from '@atlaskit/heading';

export function Placeholder({ title, line }: { title: string; line: string }) {
  return (
    <div style={{ padding: 'var(--ds-space-200)' }}>
      <Heading size="medium" as="h1">
        {title}
      </Heading>
      <p className="rb-meta" style={{ marginTop: 'var(--ds-space-100)' }}>
        {line}
      </p>
    </div>
  );
}
