import { useEffect, useState } from 'react';
import Avatar, { AvatarContent } from '@atlaskit/avatar';
import { initialsOf } from '../nativeObjectsModel';
import PageIcon from '@atlaskit/icon/core/page';

/**
 * Native Jira and Confluence objects (taste-3 ruling 2): an issue key with its issue-type icon, a person with an ADS
 * Avatar, a page link with the ADS page icon. Images come only from Atlassian hosts the server already vetted
 * (platform/jira.ts safeImageUrl), which Forge's Custom UI CSP allows. When an issue-type icon doesn't load, the key
 * stands alone (taste-5 ruling 6: ADS's task glyphs are a tick in a box and read as checkboxes); when a picture
 * doesn't load, the person's initials stand in. Nothing ever shows a broken image.
 */

export type IssueType = { name: string; iconUrl?: string };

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
 * 16 px: Jira's own issue-type icon once it loads; while it loads, an empty 16 px place so the key doesn't shift; with
 * no icon, or one that fails, nothing (taste-5 ruling 6). Decorative (the key says it; the type is read as hidden text).
 */
export function IssueTypeIcon({ type }: { type?: IssueType }) {
  const img = useImage(type?.iconUrl);
  const label = type?.name ?? '';
  if (!type?.iconUrl || img === 'failed') return null;
  if (img === 'loading') return <span className="rb-issuetype" aria-hidden="true" />;
  return <img className="rb-issuetype" src={type.iconUrl} width={16} height={16} alt="" title={label || undefined} />;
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
