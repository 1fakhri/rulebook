import { useEffect, useState } from 'react';
import Select from '@atlaskit/select';
import SectionMessage from '@atlaskit/section-message';
import { api, consentSafe } from '../api';
import { NeedsAccess } from './NeedsAccess';
import type { AdminProject } from '../types';
import { SkeletonLine } from './Skeleton';

type Option = { label: string; value: string };

/** "Which Jira project does this policy govern?": only projects the caller administers are offered. */
export function ProjectPicker({ value, onChange }: { value: string | null; onChange: (key: string | null) => void }) {
  const [projects, setProjects] = useState<AdminProject[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [needsAccess, setNeedsAccess] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let live = true;
    void consentSafe(() => live && setNeedsAccess(true))(api.listAdminProjects()).then((res) => {
      if (!live) return;
      if (res.ok) setProjects(res.data);
      else setError(res.error);
    });
    return () => {
      live = false;
    };
  }, [attempt]);

  if (needsAccess) {
    return (
      <NeedsAccess
        onRetry={() => {
          setNeedsAccess(false);
          setError(null);
          setAttempt((n) => n + 1);
        }}
      />
    );
  }
  if (error) {
    return (
      <SectionMessage appearance="error" title="Rulebook couldn't list your projects">
        <p style={{ margin: 0 }}>{error}</p>
      </SectionMessage>
    );
  }
  if (!projects) {
    return (
      <div className="rb-picker rb-stack-100" role="status" aria-label="Loading projects">
        <SkeletonLine width={180} height={12} />
        <SkeletonLine width="100%" height={32} subtle />
      </div>
    );
  }
  if (projects.length === 0) {
    return (
      <SectionMessage appearance="information" title="No project you administer">
        <p style={{ margin: 0 }}>
          A policy is enforced in one Jira project, and only a project admin can link it. Ask an admin of the project this policy
          governs to open this page in Rulebook.
        </p>
      </SectionMessage>
    );
  }
  const options: Option[] = projects.map((p) => ({ label: `${p.name} (${p.key})`, value: p.key }));
  return (
    <div className="rb-picker">
      <label className="rb-label" htmlFor="rb-project">
        Jira project this policy governs
      </label>
      <Select<Option>
        inputId="rb-project"
        options={options}
        value={options.find((o) => o.value === value) ?? null}
        placeholder="Choose a project"
        onChange={(o) => onChange(o?.value ?? null)}
      />
      <p className="rb-meta" style={{ marginTop: 'var(--ds-space-075)' }}>
        Rules are checked at this project's transitions. You can pick projects you administer.
      </p>
    </div>
  );
}
