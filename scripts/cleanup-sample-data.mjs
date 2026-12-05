import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';

const EXECUTE = process.argv.includes('--execute');
const DB_PATH = path.resolve(process.env.SCHOOLBACKDOOR_DB_PATH || 'data/schoolbackdoor.db');

const SEED_USER_IDS = ['u-ayodele', 'u-kemi', 'u-dami', 'u-chronicle'];
const PROTECTED_USER_IDS = ['u-admin', 'u-mod'];
const SEED_POST_IDS = ['post-1', 'post-2', 'post-3'];
const SEED_COMMENT_IDS = ['c-1', 'c-2', 'c-3'];
const SEED_LIKE_IDS = ['l-1', 'l-2', 'l-3'];
const SEED_NOTIF_IDS = ['n-1', 'n-2', 'n-3'];
const SEED_COMM_IDS = ['comm-1', 'comm-2', 'comm-3', 'comm-4', 'comm-5', 'comm-6'];
const SEED_COMM_MEMBER_IDS = ['cm-1', 'cm-2', 'cm-3', 'cm-4', 'cm-5'];
const SEED_CHAT_IDS = ['conv-1', 'conv-2'];
const SEED_CHAT_PARTICIPANT_IDS = ['cp-1', 'cp-2', 'cp-3'];
const SEED_MSG_IDS = ['m-1', 'm-2', 'm-3'];
const SEED_NOTICE_IDS = ['notice-1', 'notice-2', 'notice-3'];
const SEED_AD_IDS = ['ad-dev-week-2026'];

const placeholders = (arr) => arr.map(() => '?').join(',');

const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA foreign_keys = ON;');

console.log(`[cleanup] Target DB: ${DB_PATH}`);
console.log(`[cleanup] Mode: ${EXECUTE ? 'EXECUTE (hard delete + COMMIT)' : 'DRY-RUN (ROLLBACK)'}`);

db.exec('BEGIN IMMEDIATE;');
try {
  const counts = {};

  // 1. Delete announcements first (schema.sql: FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE RESTRICT)
  counts.announcements = db.prepare(
    `DELETE FROM announcements WHERE id IN (${placeholders(SEED_NOTICE_IDS)}) OR created_by IN (${placeholders(SEED_USER_IDS)})`
  ).run(...SEED_NOTICE_IDS, ...SEED_USER_IDS).changes;

  // 2. Delete seeded advertisements
  counts.advertisements = db.prepare(
    `DELETE FROM advertisements WHERE id IN (${placeholders(SEED_AD_IDS)})`
  ).run(...SEED_AD_IDS).changes;

  // 3. Delete media_assets owned by seed users (schema.sql: ON DELETE SET NULL)
  counts.media_assets = db.prepare(
    `DELETE FROM media_assets WHERE owner_id IN (${placeholders(SEED_USER_IDS)})`
  ).run(...SEED_USER_IDS).changes;

  // 4. Delete notifications
  counts.notifications = db.prepare(
    `DELETE FROM notifications WHERE id IN (${placeholders(SEED_NOTIF_IDS)}) OR user_id IN (${placeholders(SEED_USER_IDS)})`
  ).run(...SEED_NOTIF_IDS, ...SEED_USER_IDS).changes;

  // 5. Delete likes on seeded posts, posts in seeded communities, or by seed users
  counts.likes = db.prepare(
    `DELETE FROM likes
     WHERE id IN (${placeholders(SEED_LIKE_IDS)})
        OR user_id IN (${placeholders(SEED_USER_IDS)})
        OR post_id IN (
          SELECT id FROM posts
          WHERE id IN (${placeholders(SEED_POST_IDS)})
             OR author_id IN (${placeholders(SEED_USER_IDS)})
             OR community_id IN (${placeholders(SEED_COMM_IDS)})
        )`
  ).run(...SEED_LIKE_IDS, ...SEED_USER_IDS, ...SEED_POST_IDS, ...SEED_USER_IDS, ...SEED_COMM_IDS).changes;

  // 6. Delete comments on seeded posts, posts in seeded communities, or by seed users
  counts.comments = db.prepare(
    `DELETE FROM comments
     WHERE id IN (${placeholders(SEED_COMMENT_IDS)})
        OR author_id IN (${placeholders(SEED_USER_IDS)})
        OR post_id IN (
          SELECT id FROM posts
          WHERE id IN (${placeholders(SEED_POST_IDS)})
             OR author_id IN (${placeholders(SEED_USER_IDS)})
             OR community_id IN (${placeholders(SEED_COMM_IDS)})
        )`
  ).run(...SEED_COMMENT_IDS, ...SEED_USER_IDS, ...SEED_POST_IDS, ...SEED_USER_IDS, ...SEED_COMM_IDS).changes;

  // 7. Delete seeded posts and any posts inside seeded communities
  counts.posts = db.prepare(
    `DELETE FROM posts
     WHERE id IN (${placeholders(SEED_POST_IDS)})
        OR author_id IN (${placeholders(SEED_USER_IDS)})
        OR community_id IN (${placeholders(SEED_COMM_IDS)})`
  ).run(...SEED_POST_IDS, ...SEED_USER_IDS, ...SEED_COMM_IDS).changes;

  // 8. Delete all messages in seeded test group chats or sent by seed users
  counts.messages = db.prepare(
    `DELETE FROM messages
     WHERE id IN (${placeholders(SEED_MSG_IDS)})
        OR chat_id IN (${placeholders(SEED_CHAT_IDS)})
        OR sender_id IN (${placeholders(SEED_USER_IDS)})`
  ).run(...SEED_MSG_IDS, ...SEED_CHAT_IDS, ...SEED_USER_IDS).changes;

  // 9. Delete all member lists of seeded test group chats and seed user memberships
  counts.chat_participants = db.prepare(
    `DELETE FROM chat_participants
     WHERE id IN (${placeholders(SEED_CHAT_PARTICIPANT_IDS)})
        OR chat_id IN (${placeholders(SEED_CHAT_IDS)})
        OR user_id IN (${placeholders(SEED_USER_IDS)})`
  ).run(...SEED_CHAT_PARTICIPANT_IDS, ...SEED_CHAT_IDS, ...SEED_USER_IDS).changes;

  // 10. Unconditionally delete seeded test group chats
  counts.chats = db.prepare(
    `DELETE FROM chats WHERE id IN (${placeholders(SEED_CHAT_IDS)})`
  ).run(...SEED_CHAT_IDS).changes;

  // 11. Delete all member lists of seeded test communities and seed user memberships
  counts.community_memberships = db.prepare(
    `DELETE FROM community_memberships
     WHERE id IN (${placeholders(SEED_COMM_MEMBER_IDS)})
        OR community_id IN (${placeholders(SEED_COMM_IDS)})
        OR user_id IN (${placeholders(SEED_USER_IDS)})`
  ).run(...SEED_COMM_MEMBER_IDS, ...SEED_COMM_IDS, ...SEED_USER_IDS).changes;

  // 12. Unconditionally delete seeded test communities
  counts.communities = db.prepare(
    `DELETE FROM communities WHERE id IN (${placeholders(SEED_COMM_IDS)})`
  ).run(...SEED_COMM_IDS).changes;

  // 13. Hard-delete approved seed users (NEVER u-admin or u-mod)
  counts.users = db.prepare(
    `DELETE FROM users
     WHERE id IN (${placeholders(SEED_USER_IDS)})
       AND id NOT IN (${placeholders(PROTECTED_USER_IDS)})
       AND role NOT IN ('admin', 'moderator')`
  ).run(...SEED_USER_IDS, ...PROTECTED_USER_IDS).changes;

  // 14. Recompute counters on any remaining real posts and real communities
  db.exec(`
    UPDATE posts
    SET likes_count = (SELECT COUNT(*) FROM likes l WHERE l.post_id = posts.id),
        comments_count = (SELECT COUNT(*) FROM comments c WHERE c.post_id = posts.id AND c.deleted_at IS NULL),
        reposts_count = (SELECT COUNT(*) FROM post_reposts r WHERE r.post_id = posts.id);
    UPDATE communities
    SET member_count = (SELECT COUNT(*) FROM community_memberships cm WHERE cm.community_id = communities.id);
  `);

  console.log('[cleanup] Affected row counts:', counts);

  if (EXECUTE) {
    db.exec('COMMIT;');
    console.log('[cleanup] COMMIT complete.');
  } else {
    db.exec('ROLLBACK;');
    console.log('[cleanup] DRY-RUN complete (rolled back). Re-run with --execute to apply.');
  }
} catch (err) {
  db.exec('ROLLBACK;');
  console.error('[cleanup] Error, rolled back:', err);
  process.exit(1);
} finally {
  db.close();
}
