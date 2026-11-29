import api from '@forge/api';
import { iso } from '../domain/time';

export { iso };

export type As = 'user' | 'app';

/** Typed platform failure. Carries only the HTTP status, never the response body. */
export class PlatformError extends Error {
  constructor(
    public readonly status: number,
    public readonly what: string,
    public readonly code?: 'TRUNCATED',
  ) {
    super(code === 'TRUNCATED' ? `${what} truncated at page cap` : `${what} failed with HTTP ${status}`);
    this.name = 'PlatformError';
  }
}

type Res = { ok: boolean; status: number; json(): Promise<unknown> };
export type Route = Parameters<ReturnType<typeof api.asApp>['requestJira']>[0];

export function jira(as: As, path: Route): Promise<Res> {
  return (as === 'user' ? api.asUser() : api.asApp()).requestJira(path) as Promise<Res>;
}

/** POST a JSON body to Jira (read-style bulk endpoints such as `POST /rest/api/3/workflows`). */
export function jiraPost(as: As, path: Route, body: unknown): Promise<Res> {
  return (as === 'user' ? api.asUser() : api.asApp()).requestJira(path, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }) as Promise<Res>;
}

export type Method = 'GET' | 'POST' | 'PUT' | 'DELETE';
export type Product = 'jira' | 'confluence';
export type RawRes = Res & { text(): Promise<string> };

/** Any method with an optional JSON body (sample setup writes configuration through this). */
export function request(as: As, product: Product, method: Method, path: Route, body?: unknown): Promise<RawRes> {
  const client = as === 'user' ? api.asUser() : api.asApp();
  const init = {
    method,
    headers: { Accept: 'application/json', ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  };
  return (product === 'jira' ? client.requestJira(path, init) : client.requestConfluence(path, init)) as Promise<RawRes>;
}

export function confluence(as: As, path: Route): Promise<Res> {
  return (as === 'user' ? api.asUser() : api.asApp()).requestConfluence(path) as Promise<Res>;
}

export async function okJson<T>(res: Res, what: string): Promise<T> {
  if (!res.ok) throw new PlatformError(res.status, what);
  return (await res.json()) as T;
}

export function truncated(what: string): PlatformError {
  return new PlatformError(0, what, 'TRUNCATED');
}
