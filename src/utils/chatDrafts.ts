import { MessageReplyPreview } from '../types';

export const CHAT_QUICK_REACTIONS = ['👍', '❤️', '😂', '🔥', '😮', '🙏'] as const;

export interface ChatDraft {
  text: string;
  replyTo?: MessageReplyPreview | null;
  updatedAt: number;
}

export const CHAT_DRAFT_EVENT = 'sb:chat-draft-changed';

const DRAFT_PREFIX = 'sb_chat_draft:v1:';

function safeUserSegment(userId?: string | null): string {
  return (userId || 'guest').trim() || 'guest';
}

export function getChatDraftKey(userId: string | null | undefined, chatId: string): string {
  return `${DRAFT_PREFIX}${safeUserSegment(userId)}:${chatId}`;
}

export function loadChatDraft(userId: string | null | undefined, chatId: string): ChatDraft | null {
  if (typeof window === 'undefined' || !chatId) return null;
  try {
    const raw = window.localStorage.getItem(getChatDraftKey(userId, chatId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ChatDraft>;
    const text = typeof parsed.text === 'string' ? parsed.text : '';
    const replyTo = parsed.replyTo && typeof parsed.replyTo.id === 'string' ? parsed.replyTo : null;
    if (!text.trim() && !replyTo) return null;
    return {
      text,
      replyTo,
      updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : Date.now(),
    };
  } catch {
    return null;
  }
}

export function saveChatDraft(
  userId: string | null | undefined,
  chatId: string,
  draft: { text: string; replyTo?: MessageReplyPreview | null }
): ChatDraft | null {
  if (typeof window === 'undefined' || !chatId) return null;
  const hasContent = draft.text.trim().length > 0 || Boolean(draft.replyTo);
  if (!hasContent) {
    clearChatDraft(userId, chatId);
    return null;
  }
  const next: ChatDraft = {
    text: draft.text,
    replyTo: draft.replyTo || null,
    updatedAt: Date.now(),
  };
  try {
    window.localStorage.setItem(getChatDraftKey(userId, chatId), JSON.stringify(next));
  } catch {
    // Ignore storage quota errors
  }
  window.dispatchEvent(
    new CustomEvent(CHAT_DRAFT_EVENT, {
      detail: { chatId, draft: next },
    })
  );
  return next;
}

export function clearChatDraft(userId: string | null | undefined, chatId: string): void {
  if (typeof window === 'undefined' || !chatId) return;
  try {
    window.localStorage.removeItem(getChatDraftKey(userId, chatId));
  } catch {
    // Ignore storage errors
  }
  window.dispatchEvent(
    new CustomEvent(CHAT_DRAFT_EVENT, {
      detail: { chatId, draft: null },
    })
  );
}

export function loadAllChatDraftsForUser(userId?: string | null): Record<string, ChatDraft> {
  const result: Record<string, ChatDraft> = {};
  if (typeof window === 'undefined') return result;
  const prefix = `${DRAFT_PREFIX}${safeUserSegment(userId)}:`;
  try {
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const key = window.localStorage.key(i);
      if (!key || !key.startsWith(prefix)) continue;
      const chatId = key.slice(prefix.length);
      if (!chatId) continue;
      const parsed = loadChatDraft(userId, chatId);
      if (parsed) {
        result[chatId] = parsed;
      }
    }
  } catch {
    // Ignore storage access errors
  }
  return result;
}
