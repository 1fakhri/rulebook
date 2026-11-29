import Resolver from '@forge/resolver';

const resolver = new Resolver();

// Resolver registry: later tasks add `resolver.define(name, handler)` entries here.
resolver.define('ping', async () => ({ ok: true }));

export const handler = resolver.getDefinitions();

// Workflow validator stub (real policy check arrives in a later task).
export const validate = async (): Promise<{ result: boolean; errorMessage?: string }> => {
  return { result: true };
};
