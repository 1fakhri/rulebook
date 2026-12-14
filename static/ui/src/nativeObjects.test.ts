import { describe, expect, it } from 'vitest';
import { glyphOf, initialsOf } from './nativeObjectsModel';

// taste-3 ruling 2: native Jira objects (the rendering is checked in the harness captures).
describe('native objects', () => {
  it('initials: first and last name, or the first two letters of one name', () => {
    const cases: [string, string][] = [['Sam Okafor', 'SO'], ['Ana Maria da Silva', 'AS'], ['lee', 'LE'], ['  Mia   Novak ', 'MN'], ['', '?']];
    for (const [name, want] of cases) expect(initialsOf(name), name).toBe(want);
  });

  it('each Jira issue type gets its plain ADS object glyph (no tile appearance); an unknown type is a work item', () => {
    const cases: [string | undefined, string][] = [
      ['Bug', 'bug'], ['story', 'story'], ['Epic', 'epic'], ['Sub-task', 'subtask'],
      ['Subtask', 'subtask'], [' Task ', 'task'], ['Refund request', 'work-item'], [undefined, 'work-item'],
    ];
    for (const [name, key] of cases) expect(glyphOf(name), String(name)).toBe(key);
  });
});
