import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

const dbPath = path.resolve(process.env.SCHOOLBACKDOOR_DB_PATH || 'data/schoolbackdoor.db');
if (!fs.existsSync(dbPath)) {
  console.error('Database file not found: ' + dbPath);
  process.exit(1);
}
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const outPath = path.resolve(process.argv[2] || 'data/schoolbackdoor.pre-identity-' + stamp + '.db');
if (fs.existsSync(outPath)) {
  console.error('Backup target already exists: ' + outPath);
  process.exit(1);
}
fs.mkdirSync(path.dirname(outPath), { recursive: true });

const db = new DatabaseSync(dbPath);
try {
  db.exec('PRAGMA busy_timeout = 10000;');
  db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  db.exec("VACUUM INTO '" + outPath.replace(/'/g, "''") + "';");
} finally {
  db.close();
}

const check = new DatabaseSync(outPath);
try {
  const row = check.prepare('PRAGMA integrity_check;').get();
  const result = row ? Object.values(row)[0] : '';
  if (result !== 'ok') {
    console.error('Backup failed integrity_check: ' + result);
    process.exit(1);
  }
  const users = check.prepare('SELECT COUNT(*) AS c FROM users').get().c;
  const posts = check.prepare('SELECT COUNT(*) AS c FROM posts').get().c;
  console.log('Backup OK: ' + outPath);
  console.log('integrity_check=ok users=' + users + ' posts=' + posts);
} finally {
  check.close();
}
