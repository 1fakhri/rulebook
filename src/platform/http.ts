import api from '@forge/api';

export type As = 'user' | 'app';

/** Typed platform failure. Carries only the HTTP status, never the response body. */
export class PlatformError extends Error {
  constructor(public readonly status: number, public readonly what: string) {
    super(`${what} failed with HTTP ${status}`);
    this.name = 'PlatformError';
  }
}

type Res = { ok: boolean; status: number; json(): Promise<unknown> };
type Route = Parameters<ReturnType<typeof api.asApp>['requestJira']>[0];

export function jira(as: As, path: Route): Promise<Res> {
  return (as === 'user' ? api.asUser() : api.asApp()).requestJira(path) as Promise<Res>;
}

export function confluence(as: As, path: Route): Promise<Res> {
  return (as === 'user' ? api.asUser() : api.asApp()).requestConfluence(path) as Promise<Res>;
}

export async function okJson<T>(res: Res, what: string): Promise<T> {
  if (!res.ok) throw new PlatformError(res.status, what);
  return (await res.json()) as T;
}
