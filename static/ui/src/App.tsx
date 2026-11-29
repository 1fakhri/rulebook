import { Placeholder } from './views/Placeholder';

const VIEWS: Record<string, { title: string; line: string }> = {
  'jira:globalPage': { title: 'Rulebook', line: 'Home: your approved policies and what they enforce across Jira projects.' },
  'confluence:contentBylineItem': { title: 'Rulebook', line: 'Byline: the policy status of this Confluence page.' },
  'confluence:globalPage': { title: 'Rulebook', line: 'Editor: turn a policy page into reviewable rules.' },
  'jira:issuePanel': { title: 'Rulebook', line: 'Issue panel: the policies that apply to this issue.' },
  'jira:adminPage': { title: 'Rulebook', line: 'Settings: configure Rulebook for this site.' },
};

export function App({ extensionType }: { extensionType: string }) {
  const v = VIEWS[extensionType] ?? { title: 'Rulebook', line: 'Unknown view.' };
  return <Placeholder title={v.title} line={v.line} />;
}
