import { db } from '../db/database.js';
import { recordSecurityEvent } from '../utils/security.js';

export type TrustLevel = 'new' | 'known' | 'trusted' | 'restricted';

/**
 * Trust-level limits approved for this rebuild.
 * "new" applies to fresh device identities, "known" to legacy/claimed accounts,
 * "trusted" to established identities, and "restricted" to limited accounts.
 */
export const TRUST_LIMITS: Record<
  TrustLevel,
  {
    postsPerHour: number;
    commentsPerHour: number;
    messagesPerHour: number;
    duplicateContentPerDay: number;
  }
> = {
  new: { postsPerHour: 3, commentsPerHour: 15, messagesPerHour: 30, duplicateContentPerDay: 1 },
  known: { postsPerHour: 20, commentsPerHour: 60, messagesPerHour: 120, duplicateContentPerDay: 3 },
  trusted: { postsPerHour: 60, commentsPerHour: 180, messagesPerHour: 300, duplicateContentPerDay: 5 },
  restricted: { postsPerHour: 1, commentsPerHour: 3, messagesPerHour: 5, duplicateContentPerDay: 0 },
};

export class TrustError extends Error {
  status = 429;
  code: string;
  retryAfterSeconds?: number;

  constructor(code: string, message: string, retryAfterSeconds = 300) {
    super(message);
    this.name = 'TrustError';
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

function normalizeContent(content: unknown): string {
  return String(content || '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function countRecent(table: 'posts' | 'comments' | 'messages', column: string, userId: string, windowSql: string): number {
  const row =
    table === 'posts'
      ? (db
          .prepare(
            `SELECT COUNT(*) AS c FROM posts
             WHERE author_id = ? AND deleted_at IS NULL AND COALESCE(is_hidden, 0) = 0
               AND datetime(created_at) >= datetime('now', ?)`
          )
          .get(userId, windowSql) as { c: number } | undefined)
      : table === 'comments'
        ? (db
            .prepare(
              `SELECT COUNT(*) AS c FROM comments
               WHERE author_id = ? AND deleted_at IS NULL
                 AND datetime(created_at) >= datetime('now', ?)`
            )
            .get(userId, windowSql) as { c: number } | undefined)
        : (db
            .prepare(
              `SELECT COUNT(*) AS c FROM messages
               WHERE ${column} = ? AND datetime(created_at) >= datetime('now', ?)`
            )
            .get(userId, windowSql) as { c: number } | undefined);
  return Number(row?.c || 0);
}

function countDuplicateMatches(table: 'posts' | 'comments', userId: string, normalized: string): number {
  const rows =
    table === 'posts'
      ? (db
          .prepare(
            `SELECT content FROM posts
             WHERE author_id = ? AND deleted_at IS NULL AND COALESCE(is_hidden, 0) = 0
               AND datetime(created_at) >= datetime('now', '-24 hours')
             ORDER BY created_at DESC LIMIT 80`
          )
          .all(userId) as Array<{ content: string | null }>)
      : (db
          .prepare(
            `SELECT content FROM comments
             WHERE author_id = ? AND deleted_at IS NULL
               AND datetime(created_at) >= datetime('now', '-24 hours')
             ORDER BY created_at DESC LIMIT 120`
          )
          .all(userId) as Array<{ content: string | null }>);

  let matches = 0;
  for (const row of rows) {
    if (normalizeContent(row.content) === normalized) matches++;
  }
  return matches;
}

export const trustService = {
  getTrustLevel(userId: string): TrustLevel {
    const row = db
      .prepare(
        `SELECT COALESCE(t.level, CASE WHEN u.identity_state = 'active' THEN 'new' ELSE 'known' END) AS level
         FROM users u
         LEFT JOIN user_trust_levels t ON t.user_id = u.id
         WHERE u.id = ?`
      )
      .get(userId) as { level?: string } | undefined;
    const level = row?.level as TrustLevel | undefined;
    if (level && level in TRUST_LIMITS) return level;
    return 'new';
  },

  assertCanCreatePost(userId: string, content: unknown): void {
    const level = this.getTrustLevel(userId);
    const limits = TRUST_LIMITS[level];
    const recentPosts = countRecent('posts', 'author_id', userId, '-1 hour');
    if (recentPosts >= limits.postsPerHour) {
      recordSecurityEvent({
        userId,
        eventType: 'TRUST_THROTTLE_TRIGGERED',
        severity: 'warning',
        details: { scope: 'post_rate', trustLevel: level, limit: limits.postsPerHour },
      });
      throw new TrustError(
        'POST_RATE_LIMITED',
        'You have reached the posting limit for your account level. Please wait before posting again.',
        900
      );
    }

    const normalized = normalizeContent(content);
    if (normalized.length >= 8) {
      const duplicates = countDuplicateMatches('posts', userId, normalized);
      if (duplicates >= limits.duplicateContentPerDay) {
        recordSecurityEvent({
          userId,
          eventType: 'TRUST_THROTTLE_TRIGGERED',
          severity: 'warning',
          details: { scope: 'duplicate_post', trustLevel: level, limit: limits.duplicateContentPerDay },
        });
        throw new TrustError('DUPLICATE_CONTENT', 'This looks like a duplicate post. Please do not post the same content again.', 3600);
      }
    }
  },

  assertCanCreateComment(userId: string, content: unknown): void {
    const level = this.getTrustLevel(userId);
    const limits = TRUST_LIMITS[level];
    const recentComments = countRecent('comments', 'author_id', userId, '-1 hour');
    if (recentComments >= limits.commentsPerHour) {
      recordSecurityEvent({
        userId,
        eventType: 'TRUST_THROTTLE_TRIGGERED',
        severity: 'warning',
        details: { scope: 'comment_rate', trustLevel: level, limit: limits.commentsPerHour },
      });
      throw new TrustError(
        'COMMENT_RATE_LIMITED',
        'You have reached the comment limit for your account level. Please wait before commenting again.',
        900
      );
    }

    const normalized = normalizeContent(content);
    if (normalized.length >= 8) {
      const duplicates = countDuplicateMatches('comments', userId, normalized);
      if (duplicates >= limits.duplicateContentPerDay) {
        recordSecurityEvent({
          userId,
          eventType: 'TRUST_THROTTLE_TRIGGERED',
          severity: 'warning',
          details: { scope: 'duplicate_comment', trustLevel: level, limit: limits.duplicateContentPerDay },
        });
        throw new TrustError('DUPLICATE_CONTENT', 'This looks like a duplicate comment. Please do not post the same content again.', 3600);
      }
    }
  },

  assertCanSendMessage(userId: string): void {
    const level = this.getTrustLevel(userId);
    const limits = TRUST_LIMITS[level];
    const recentMessages = countRecent('messages', 'sender_id', userId, '-1 hour');
    if (recentMessages >= limits.messagesPerHour) {
      recordSecurityEvent({
        userId,
        eventType: 'TRUST_THROTTLE_TRIGGERED',
        severity: 'warning',
        details: { scope: 'message_rate', trustLevel: level, limit: limits.messagesPerHour },
      });
      throw new TrustError(
        'MESSAGE_RATE_LIMITED',
        'You have reached the messaging limit for your account level. Please wait before sending more messages.',
        900
      );
    }
  },
};
