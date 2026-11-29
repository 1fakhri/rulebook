export function Placeholder({ title, line }: { title: string; line: string }) {
  return (
    <div style={{ padding: 'var(--ds-space-200, 16px)', color: 'var(--ds-text)', background: 'var(--ds-surface, transparent)', font: 'var(--ds-font-body, inherit)' }}>
      <h1 style={{ font: 'var(--ds-font-heading-large, inherit)', margin: 0 }}>{title}</h1>
      <p style={{ color: 'var(--ds-text-subtle, inherit)' }}>{line}</p>
    </div>
  );
}
