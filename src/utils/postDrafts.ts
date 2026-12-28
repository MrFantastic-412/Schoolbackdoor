export interface PostDraft {
  content: string;
  tag: string;
  isAnonymous: boolean;
  updatedAt: number;
}

export interface CampusPromptStarter {
  id: string;
  label: string;
  prompt: string;
  tag: string;
}

export const COMPOSER_TAG_OPTIONS: string[] = [
  'General',
  'Memes & Fun',
  'Discussions',
  'Campus Life',
  'Photos',
  'SOC',
  'SEET',
  'Hostels',
];

export const CAMPUS_PROMPT_STARTERS: CampusPromptStarter[] = [
  {
    id: 'checkin',
    label: 'Campus check-in',
    prompt: "Quick campus check-in: what's happening around ",
    tag: 'Campus Life',
  },
  {
    id: 'question',
    label: 'Ask coursemates',
    prompt: 'Quick question for anyone taking ',
    tag: 'Discussions',
  },
  {
    id: 'hostel',
    label: 'Hostel update',
    prompt: 'Hostel update — light & water situation right now: ',
    tag: 'Hostels',
  },
  {
    id: 'banter',
    label: 'Unpopular opinion',
    prompt: 'Unpopular campus opinion: ',
    tag: 'Memes & Fun',
  },
];

export const POST_DRAFT_EVENT = 'sb:post-draft-changed';

export function getPostDraftKey(userId?: string | null, scope: string = 'feed'): string {
  const safeUser = (userId || 'guest').trim() || 'guest';
  const safeScope = scope.trim() || 'feed';
  return `sb_post_draft:v1:${safeUser}:${safeScope}`;
}

export function loadPostDraft(userId?: string | null, scope: string = 'feed'): PostDraft | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(getPostDraftKey(userId, scope));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PostDraft>;
    if (typeof parsed.content !== 'string') return null;
    const tag =
      typeof parsed.tag === 'string' && COMPOSER_TAG_OPTIONS.includes(parsed.tag)
        ? parsed.tag
        : 'General';
    const isAnonymous = Boolean(parsed.isAnonymous);
    const updatedAt = typeof parsed.updatedAt === 'number' ? parsed.updatedAt : Date.now();
    if (!parsed.content.trim() && tag === 'General' && !isAnonymous) {
      return null;
    }
    return {
      content: parsed.content,
      tag,
      isAnonymous,
      updatedAt,
    };
  } catch {
    return null;
  }
}

export function savePostDraft(
  userId: string | null | undefined,
  scope: string,
  draft: Omit<PostDraft, 'updatedAt'>
): PostDraft | null {
  if (typeof window === 'undefined') return null;
  const key = getPostDraftKey(userId, scope);
  const hasMeaningfulContent =
    draft.content.trim().length > 0 || draft.tag !== 'General' || Boolean(draft.isAnonymous);

  if (!hasMeaningfulContent) {
    clearPostDraft(userId, scope);
    return null;
  }

  const nextDraft: PostDraft = {
    content: draft.content,
    tag: COMPOSER_TAG_OPTIONS.includes(draft.tag) ? draft.tag : 'General',
    isAnonymous: Boolean(draft.isAnonymous),
    updatedAt: Date.now(),
  };

  try {
    window.localStorage.setItem(key, JSON.stringify(nextDraft));
  } catch {
    // Ignore quota/storage errors gracefully
  }

  window.dispatchEvent(
    new CustomEvent(POST_DRAFT_EVENT, {
      detail: { key, draft: nextDraft },
    })
  );
  return nextDraft;
}

export function clearPostDraft(userId?: string | null, scope: string = 'feed'): void {
  if (typeof window === 'undefined') return;
  const key = getPostDraftKey(userId, scope);
  try {
    window.localStorage.removeItem(key);
  } catch {
    // Ignore storage errors
  }
  window.dispatchEvent(
    new CustomEvent(POST_DRAFT_EVENT, {
      detail: { key, draft: null },
    })
  );
}

export function formatDraftSavedTime(timestamp: number | null): string {
  if (!timestamp) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
  if (diffSec < 10) return 'Draft saved just now';
  if (diffSec < 60) return `Draft saved ${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `Draft saved ${diffMin}m ago`;
  const date = new Date(timestamp);
  return `Draft saved ${date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
}
