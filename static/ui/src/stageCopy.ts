import { plural } from './format';
import { waitingText } from './stagingCopy';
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

/**
 * The editor's staged SectionMessage (a change waiting for publish): the waiting state as its title (round-2 fix 7),
 * then one short sentence (taste-4 ruling 3) saying it moves on by itself, and who then hears about it.
 */
export function stagedMessage(s: StagingView) {
  return {
    title: waitingText(s.version),
    body: `This updates on its own when the publish lands${s.openAffected ? `; Rulebook then comments on the ${plural(s.openAffected, 'open request')} it flags` : ''}.`,
  };
}
