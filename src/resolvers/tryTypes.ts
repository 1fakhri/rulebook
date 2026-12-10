/**
 * Wire types of the Try your own resolvers (src/resolvers/tryOwn.ts), shared with the Custom UI (types only). No
 * imports: it must stay free of server-only modules.
 */

/** The rule's structure for THE rule sentence (same shape as homeTypes RuleWordsView). */
export type TryRuleWords = {
  conditions: { fieldId: string; fieldName: string; op: '>' | '>=' | '<' | '<=' | '=' | '!=' | 'in'; value: number | string | string[] }[];
  exceptions: { fieldId: string; fieldName: string; op: '>' | '>=' | '<' | '<=' | '=' | '!=' | 'in'; value: number | string | string[] }[];
  requirement: { group: string; minCount: number };
  scope: { transitionName: string; issueTypeOrRequestType?: string };
};

/**
 * draftFromSentence: the rule Rulebook drafts from the sentence, or why a person has to read it.
 * `sentence` is the text as Rulebook reads it (and as the policy page would carry it): when the sentence named no step,
 * " before <transition>" from the picked transition is added and `completed` is true.
 */
export type TryDraft =
  | { rule: TryRuleWords; ruleText: string; sentence: string; completed: boolean; needsHuman?: undefined }
  | { needsHuman: string; sentence: string; rule?: undefined };

/** The governed transitions of a project the caller administers (the transition picker). */
export type TryTransitions = { projectKey: string; transitions: { id: string; name: string }[] };

export type TrySpace = { id: string; key: string; name: string };
/** Spaces the caller can create pages in (at most 50); `defaultSpaceId` is the space of a policy linked to the project, else the first. */
export type TrySpaces = { spaces: TrySpace[]; defaultSpaceId: string | null };

/** createPolicyFromSentence: the new page (open the editor with `?pageId=`) and the saved draft. */
export type TryCreated = {
  pageId: string; title: string; spaceKey: string; saved: number; policyVersion?: number; message: string;
  /** A page Rulebook made earlier for this sentence and project in that space: nothing new was created. */
  existing?: true;
  /** Whether the project's workflow runs "Rulebook policy check" on the picked transition (UI gate 2 J-B1). */
  enforcement?: { transitionId: string; transitionName: string; state: 'runs' | 'missing' | 'unknown' };
};
