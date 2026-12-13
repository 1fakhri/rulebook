import { plural } from './format';
import type { StageResult, StagingView } from './types';

/**
 * The words of staging a previewed change, on every surface that says it (UI gate 2 C-B1a): the stage card, the Flag
 * and the editor's staged message. Each takes THE target version (policy.nextVersion, or the staged version) and THE
 * "open requests affected" (the replay's stored count, or the staging's), so every surface reads the same two figures.
 * The byline and the active line read stagingText (stagingCopy.ts) from the same staging.
 */

export function stageCard(nextVersion: number, openAffected: number) {
  return {
    title: `Stage this change as v${nextVersion}`,
    // a status line (taste-1 ruling 2): when it goes live, and who then hears about it
    help: `Live when the page is published with this text${openAffected ? ` · ${plural(openAffected, 'open request')} then ${openAffected === 1 ? 'gets' : 'get'} a comment` : ''}`,
  };
}

export function stagedFlag(r: StageResult) {
  if (r.activated) {
    return {
      title: `v${r.version} is live`,
      description: r.activated.checking
        ? `The page already had this text. Rulebook is checking the ${plural(r.activated.checking, 'open request')} it affects.`
        : 'The page already had this text.',
    };
  }
  return {
    title: `Staged v${r.version}`,
    description: `It goes live when you publish the page.${r.openAffected ? ` Rulebook then comments on the ${plural(r.openAffected, 'open request')} it affects.` : ''}`,
  };
}

/** The editor's staged SectionMessage (a change waiting for publish). */
export function stagedMessage(s: StagingView, activeVersion: number | null) {
  return {
    title: `v${s.version} is staged`,
    body:
      `It goes live when the page is published with the text you previewed${activeVersion ? `; until then v${activeVersion} stays in force` : ''}.` +
      (s.openAffected ? ` Rulebook then comments on the ${plural(s.openAffected, 'open request')} the preview flagged.` : '') +
      (s.notPreviewed
        ? ` ${plural(s.notPreviewed, 'sentence')} ${s.notPreviewed === 1 ? "wasn't" : "weren't"} previewed; ${s.notPreviewed === 1 ? 'it is' : 'they are'} under Needs a human.`
        : ''),
  };
}
