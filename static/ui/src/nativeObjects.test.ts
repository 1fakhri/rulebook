import { describe, expect, it } from 'vitest';
import { glyphOf, initialsOf } from './nativeObjectsModel';

// taste-3 ruling 2: native Jira objects (the rendering is checked in the harness captures).
describe('native objects', () => {
  it('initials: first and last name, or the first two letters of one name', () => {
    const cases: [string, string][] = [['Sam Okafor', 'SO'], ['Ana Maria da Silva', 'AS'], ['lee', 'LE'], ['  Mia   Novak ', 'MN'], ['', '?']];
    for (const [name, want] of cases) expect(initialsOf(name), name).toBe(want);
  });

  it('each Jira issue type gets its ADS object glyph; an unknown type is a neutral work item', () => {
    const cases: [string | undefined, string, string][] = [
      ['Bug', 'bug', 'redBold'], ['story', 'story', 'greenBold'], ['Epic', 'epic', 'purpleBold'], ['Sub-task', 'subtask', 'blueBold'],
      ['Subtask', 'subtask', 'blueBold'], [' Task ', 'task', 'blueBold'], ['Refund request', 'work-item', 'grayBold'], [undefined, 'work-item', 'grayBold'],
    ];
    for (const [name, key, appearance] of cases) expect(glyphOf(name), String(name)).toEqual({ key, appearance });
  });
});
