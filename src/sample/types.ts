/**
 * Wire types of the sample setup resolvers (src/sample/setup.ts), shared with the Custom UI (types only).
 * No imports: it must stay free of server-only modules.
 */

export type SampleStatus = 'running' | 'done' | 'failed';

export type SampleProgress = { done: number; total: number; label: string };

export type SampleView = {
  setupId: string;
  status: SampleStatus;
  projectKey: string;
  progress: SampleProgress;
  /** A safe, plain message when the last step stopped; the next step resumes. */
  error?: string;
  /** Another call is running a step right now (a second tab); wait and ask again. */
  busy?: boolean;
  /** Relative site URLs, once the objects exist. */
  links?: { project?: string; page?: string };
  /** What the generator computed for the seeded requests (Task 12's preview story). */
  counts?: { past: number; open: number; blockedAt500: number; blockedAt300: number; newlyBlocked: number; openAffected: number };
};
