import { useEffect, useState, type ComponentType } from 'react';
import Avatar, { AvatarContent } from '@atlaskit/avatar';
import type { NewCoreIconProps } from '@atlaskit/icon/types';
import { glyphOf, initialsOf, type GlyphKey } from '../nativeObjectsModel';
import BugIcon from '@atlaskit/icon/core/bug';
import EpicIcon from '@atlaskit/icon/core/epic';
import PageIcon from '@atlaskit/icon/core/page';
import StoryIcon from '@atlaskit/icon/core/story';
import SubtasksIcon from '@atlaskit/icon/core/subtasks';
import TaskIcon from '@atlaskit/icon/core/task';
import WorkItemIcon from '@atlaskit/icon/core/work-item';

/**
 * Native Jira and Confluence objects (taste-3 ruling 2): an issue key with its issue-type icon, a person with an ADS
 * Avatar, a page link with the ADS page icon. Images come only from Atlassian hosts the server already vetted
 * (platform/jira.ts safeImageUrl), which Forge's Custom UI CSP allows; when one doesn't load, the ADS glyph or the
 * person's initials stand in, so nothing ever shows a broken image.
 */

export type IssueType = { name: string; iconUrl?: string };

const ICONS: Record<GlyphKey, ComponentType<NewCoreIconProps>> = {
  bug: BugIcon, story: StoryIcon, epic: EpicIcon, subtask: SubtasksIcon, task: TaskIcon, 'work-item': WorkItemIcon,
};

/** A loaded image once it has loaded; a failure (CSP, auth, 404) switches to the fallback for good. */
function useImage(src?: string): 'loading' | 'ok' | 'failed' {
  const [state, setState] = useState<'loading' | 'ok' | 'failed'>(src ? 'loading' : 'failed');
  useEffect(() => {
    if (!src) {
      setState('failed');
      return;
    }
    let live = true;
    setState('loading');
    const img = new Image();
    img.onload = () => live && setState('ok');
    img.onerror = () => live && setState('failed');
    img.src = src;
    return () => {
      live = false;
    };
  }, [src]);
  return state;
}

/**
 * 16 px: Jira's own issue-type icon when it loads, else the plain ADS object glyph for the type, with no tile or tint
 * (taste-4 ruling 2). Decorative (the key says it).
 */
export function IssueTypeIcon({ type }: { type?: IssueType }) {
  const img = useImage(type?.iconUrl);
  const label = type?.name ?? '';
  if (type?.iconUrl && img === 'ok') {
    return <img className="rb-issuetype" src={type.iconUrl} width={16} height={16} alt="" title={label || undefined} />;
  }
  const Glyph = ICONS[glyphOf(type?.name)];
  return (
    <span className="rb-issuetype rb-issuetype--glyph" title={label || undefined} aria-hidden="true">
      <Glyph label="" color="currentColor" size="medium" />
    </span>
  );
}

/** "[icon] RFS-142": the key keeps its own text; the type is read out once as hidden text ("Task RFS-142"). */
export function IssueKey({ issueKey, type }: { issueKey: string; type?: IssueType }) {
  return (
    <span className="rb-issue-key">
      <IssueTypeIcon type={type} />
      {type?.name && <span className="rb-visually-hidden">{`${type.name} `}</span>}
      <span className="rb-num">{issueKey}</span>
    </span>
  );
}

/**
 * The ADS Avatar (24 px): the person's own picture when it loads, else their initials on a neutral tile. Decorative:
 * the name beside it is the accessible text (no `name`, so ADS renders no labelled image).
 */
export function PersonAvatar({ name, src }: { name: string; src?: string }) {
  const img = useImage(src);
  return (
    <span className="rb-avatar" aria-hidden="true">
      {src && img === 'ok' ? (
        <Avatar size="small" src={src} />
      ) : (
        <Avatar size="small">
          <AvatarContent>
            <span className="rb-avatar-initials">{initialsOf(name)}</span>
          </AvatarContent>
        </Avatar>
      )}
    </span>
  );
}

/** A person as a row reads them: avatar, then the name (the name is the accessible text). */
export function Person({ name, src }: { name: string; src?: string }) {
  return (
    <span className="rb-person">
      <PersonAvatar name={name} src={src} />
      <span className="rb-person-name">{name}</span>
    </span>
  );
}

/** The ADS page icon in front of a Confluence page link's text (decorative), at 16 px like every page icon (taste-4 ruling 2). */
export function PageGlyph() {
  return (
    <span className="rb-page-glyph" aria-hidden="true">
      <PageIcon label="" color="currentColor" size="medium" />
    </span>
  );
}
