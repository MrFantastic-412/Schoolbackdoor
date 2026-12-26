import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const arg = process.argv[2];
if (!arg) {
  console.error('Usage: node scripts/restore-test.mjs <backup.db>');
  process.exit(1);
}
const backupPath = path.resolve(arg);
if (!fs.existsSync(backupPath)) {
  console.error('Backup file not found: ' + backupPath);
  process.exit(1);
}
const livePath = path.resolve(process.env.SCHOOLBACKDOOR_DB_PATH || 'data/schoolbackdoor.db');
const checkTables = ['users', 'user_profiles', 'posts', 'comments', 'messages', 'sessions', 'recovery_codes'];

function openDb(file) {
  const d = new DatabaseSync(file);
  d.exec('PRAGMA busy_timeout = 10000;');
  return d;
}

const backup = openDb(backupPath);
let failed = false;
try {
  const integrityRow = backup.prepare('PRAGMA integrity_check;').get();
  const integrity = integrityRow ? Object.values(integrityRow)[0] : '';
  if (integrity !== 'ok') {
    console.error('FAIL: integrity_check = ' + integrity);
    failed = true;
  } else {
    console.log('PASS: integrity_check = ok');
  }

  const tables = backup
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all()
    .map((r) => r.name);
  for (const t of checkTables) {
    if (!tables.includes(t)) {
      console.error('FAIL: missing table ' + t);
      failed = true;
    }
  }

  const counts = {};
  for (const t of checkTables) {
    counts[t] = Number(backup.prepare('SELECT COUNT(*) AS c FROM ' + t).get().c);
  }
  console.log('Backup counts:', JSON.stringify(counts));

  if (fs.existsSync(livePath)) {
    const live = openDb(livePath);
    try {
      for (const t of checkTables) {
        const liveC = Number(live.prepare('SELECT COUNT(*) AS c FROM ' + t).get().c);
        if (liveC !== counts[t]) {
          console.log('NOTE: live ' + t + '=' + liveC + ', backup=' + counts[t] + ' (new writes after backup are normal)');
        }
      }
    } finally {
      live.close();
    }
  }

  const scratchDir = path.join(os.tmpdir(), 'sb-restore-test');
  fs.rmSync(scratchDir, { recursive: true, force: true });
  fs.mkdirSync(scratchDir, { recursive: true });
  const scratchDb = path.join(scratchDir, 'schoolbackdoor.db');
  fs.copyFileSync(backupPath, scratchDb);

  const scratch = openDb(scratchDb);
  try {
    const c = Number(scratch.prepare('SELECT COUNT(*) AS c FROM users').get().c);
    console.log('PASS: scratch restore copy opened, users=' + c);
  } finally {
    scratch.close();
  }
  console.log('Scratch copy: ' + scratchDb);
  console.log('Next: start server with SCHOOLBACKDOOR_DB_PATH=' + scratchDb + ' on a test port, then call GET /api/health.');
} finally {
  backup.close();
}
process.exit(failed ? 1 : 0);
