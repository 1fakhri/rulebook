/**
 * Wire types of the sample setup resolvers (src/sample/setup.ts), shared with the Custom UI (types only).
 * No imports: it must stay free of server-only modules.
 */

/** 'stale': it finished, but its project was deleted since (a fresh start is offered). */
export type SampleStatus = 'running' | 'done' | 'failed' | 'stale';

/**
 * `step` of `steps`: the setup step running now (1-based), for "Step 3 of 12: …" (UI gate 2 J-m5). `part`: how far the
 * running step is, for the steps that count requests, so the bar agrees with the step count (Task 16d).
 */
export type SampleProgress = { done: number; total: number; label: string; step?: number; steps?: number; part?: { done: number; total: number } };

export type SampleView = {
  setupId: string;
  status: SampleStatus;
  projectKey: string;
  /** The approvers' group the sample uses. */
  group: string;
  /** The sample project's name as Jira holds it, once the project exists (Task 16j: the copy names what was made). */
  projectName?: string;
  /** The name of the Confluence space the policy page went to, once chosen. */
  spaceName?: string;
  progress: SampleProgress;
  /** A safe, plain message when the last step stopped; the next step resumes. */
  error?: string;
  /** Didn't stop the setup, but the admin should act on it. */
  warnings?: string[];
  /** Another call is running a step right now (a second tab); wait and ask again. */
  busy?: boolean;
  /** Relative site URLs, once the objects exist. */
  links?: { project?: string; page?: string };
  /** What the generator computed for the seeded requests (Task 12's preview story). */
  counts?: { past: number; open: number; blockedAt500: number; blockedAt300: number; newlyBlocked: number; openAffected: number };
};

/** sampleStatus: non-admins only learn whether a sample is ready (no ids, links or counts). */
export type SampleStatusResult = {
  state: 'not_set_up' | 'running' | 'ready' | 'failed' | 'stale';
  view?: SampleView;
  /** A Jira admin with no sample yet (so the home offers "Set up the sample"); non-admins never get it. */
  canSetUp?: true;
};
