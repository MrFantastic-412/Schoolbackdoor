import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const EXECUTE = process.argv.includes('--execute');
const DB_PATH = path.resolve(process.env.SCHOOLBACKDOOR_DB_PATH || 'data/schoolbackdoor.db');
const UPLOADS_DIR = path.resolve(process.env.SCHOOLBACKDOOR_UPLOADS_DIR || path.join(path.dirname(DB_PATH), 'uploads'));

if (!fs.existsSync(UPLOADS_DIR)) {
  console.log(`[media-cleanup] No uploads directory at ${UPLOADS_DIR}`);
  process.exit(0);
}

const db = new DatabaseSync(DB_PATH);
const referenced = new Set();

for (const row of db.prepare('SELECT filename, thumb_filename FROM media_assets WHERE deleted_at IS NULL').all()) {
  if (row.filename) referenced.add(row.filename);
  if (row.thumb_filename) referenced.add(row.thumb_filename);
}
for (const sql of [
  'SELECT images_json AS raw FROM posts WHERE images_json IS NOT NULL',
  'SELECT images_json AS raw FROM comments WHERE images_json IS NOT NULL',
  'SELECT images_json AS raw FROM messages WHERE images_json IS NOT NULL',
  'SELECT avatar_url AS raw FROM user_profiles WHERE avatar_url IS NOT NULL',
]) {
  for (const row of db.prepare(sql).all()) {
    const matches = String(row.raw || '').matchAll(/\/api\/uploads\/([a-zA-Z0-9._-]+)/g);
    for (const m of matches) referenced.add(m[1]);
  }
}
db.close();

const filesOnDisk = fs.readdirSync(UPLOADS_DIR);
const orphans = filesOnDisk.filter((f) => !referenced.has(f));

console.log(`[media-cleanup] Uploads dir: ${UPLOADS_DIR}`);
console.log(`[media-cleanup] Unreferenced files (${orphans.length}):`, orphans);

if (!EXECUTE) {
  console.log('[media-cleanup] DRY-RUN complete. Re-run with --execute to delete listed files.');
  process.exit(0);
}

for (const name of orphans) {
  fs.unlinkSync(path.join(UPLOADS_DIR, name));
}
console.log(`[media-cleanup] Deleted ${orphans.length} unreferenced file(s).`);
