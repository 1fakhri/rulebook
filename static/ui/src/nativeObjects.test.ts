import { describe, expect, it } from 'vitest';
import { initialsOf } from './nativeObjectsModel';

// taste-3 ruling 2: native Jira objects (the rendering is checked in the harness captures).
describe('native objects', () => {
  it('initials: first and last name, or the first two letters of one name', () => {
    const cases: [string, string][] = [['Sam Okafor', 'SO'], ['Ana Maria da Silva', 'AS'], ['lee', 'LE'], ['  Mia   Novak ', 'MN'], ['', '?']];
    for (const [name, want] of cases) expect(initialsOf(name), name).toBe(want);
  });

});
