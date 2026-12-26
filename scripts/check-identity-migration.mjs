/**
 * Stage 11 identity migration checker.
 *
 * Usage:
 *   node scripts/check-identity-migration.mjs before   # read-only prechecks on live DB
 *   node scripts/check-identity-migration.mjs dry-run  # apply up+down on a temp copy only
 *   node scripts/check-identity-migration.mjs after    # read-only postchecks on live DB
 *
 * DB path: SCHOOLBACKDOOR_DB_PATH or data/schoolbackdoor.db
 */
import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const mode = process.argv[2] || '';
if (!['before', 'dry-run', 'after'].includes(mode)) {
  console.error('Usage: node scripts/check-identity-migration.mjs before|dry-run|after');
  process.exit(1);
}

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const upSqlPath = path.join(rootDir, 'server', 'db', 'migrations', 'stage11_identity_up.sql');
const downSqlPath = path.join(rootDir, 'server', 'db', 'migrations', 'stage11_identity_down.sql');
const dbPath = path.resolve(process.env.SCHOOLBACKDOOR_DB_PATH || path.join(rootDir, 'data', 'schoolbackdoor.db'));

const NEW_TABLES = [
  'handle_registry', 'devices', 'identity_claims', 'device_challenges',
  'refresh_families', 'refresh_tokens', 'recovery_code_batches',
  'device_transfers', 'user_trust_levels',
];
const NEW_INDEXES = [
  'idx_users_handle_lower', 'idx_users_identity_state', 'idx_handle_registry_user',
  'idx_devices_public_key', 'idx_devices_user_active',
  'idx_device_challenges_user', 'idx_device_challenges_expires',
  'idx_refresh_families_user_active', 'idx_refresh_families_device', 'idx_refresh_tokens_family',
  'idx_recovery_code_batches_user', 'idx_recovery_codes_batch',
  'idx_device_transfers_user_status', 'idx_device_transfers_expires',
  'idx_security_events_device', 'idx_sessions_scope',
];
const NEW_COLUMNS = {
  users: ['handle', 'handle_changed_at', 'identity_state', 'claimed_at', 'password_retired_at'],
  recovery_codes: ['batch_id'],
  security_events: ['device_id'],
  sessions: ['session_scope'],
};
const COUNT_TABLES = [
  'users', 'user_profiles', 'posts', 'comments', 'messages',
  'sessions', 'recovery_codes', 'security_events',
];
const DIGEST_TABLES = [
  'users', 'user_profiles', 'posts', 'comments', 'messages',
  'sessions', 'recovery_codes', 'security_events',
];

let failures = 0;
function ok(msg) { console.log('PASS: ' + msg); }
function fail(msg) { console.error('FAIL: ' + msg); failures++; }
function info(msg) { console.log('INFO: ' + msg); }

function openDb(file) {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA busy_timeout = 10000;');
  return db;
}

function tableNames(db) {
  return new Set(
    db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all().map((r) => r.name)
  );
}
function indexNames(db) {
  return new Set(
    db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name NOT LIKE 'sqlite_%'").all().map((r) => r.name)
  );
}
function columnsOf(db, table) {
  return db.prepare('PRAGMA table_info("' + table + '")').all().map((c) => c.name);
}
function countRows(db, table) {
  return Number(db.prepare('SELECT COUNT(*) AS c FROM "' + table + '"').get().c);
}
function stage11State(db) {
  const tables = tableNames(db);
  const indexes = indexNames(db);
  const presentTables = NEW_TABLES.filter((t) => tables.has(t));
  const missingTables = NEW_TABLES.filter((t) => !tables.has(t));
  const presentIndexes = NEW_INDEXES.filter((i) => indexes.has(i));
  const missingIndexes = NEW_INDEXES.filter((i) => !indexes.has(i));
  const presentColumns = [];
  const missingColumns = [];
  for (const [table, cols] of Object.entries(NEW_COLUMNS)) {
    if (!tables.has(table)) {
      for (const c of cols) missingColumns.push(table + '.' + c);
      continue;
    }
    const actual = new Set(columnsOf(db, table));
    for (const c of cols) {
      if (actual.has(c)) presentColumns.push(table + '.' + c);
      else missingColumns.push(table + '.' + c);
    }
  }
  return { presentTables, missingTables, presentIndexes, missingIndexes, presentColumns, missingColumns };
}

// Deterministic digest of all pre-Stage-11 columns in selected tables.
function legacyDigest(db) {
  const hash = crypto.createHash('sha256');
  for (const table of DIGEST_TABLES) {
    const exclude = new Set(NEW_COLUMNS[table] || []);
    const cols = columnsOf(db, table).filter((c) => !exclude.has(c));
    hash.update('TABLE:' + table + '|COLS:' + cols.join(',') + '\n');
    const rows = db.prepare('SELECT ' + cols.map((c) => '"' + c + '"').join(', ') + ' FROM "' + table + '" ORDER BY rowid').all();
    for (const r of rows) {
      hash.update(JSON.stringify(cols.map((c) => r[c])) + '\n');
    }
  }
  return hash.digest('hex');
}

function legacyClashes(db) {
  return db.prepare(`
    SELECT handle_lower, COUNT(DISTINCT user_id) AS owner_count
    FROM (
      SELECT LOWER(REPLACE(TRIM(username), '@', '')) AS handle_lower, id AS user_id
      FROM users
      WHERE username IS NOT NULL AND TRIM(REPLACE(TRIM(username), '@', '')) <> ''
      UNION ALL
      SELECT LOWER(REPLACE(TRIM(handle), '@', '')), user_id
      FROM user_profiles
      WHERE handle IS NOT NULL AND TRIM(REPLACE(TRIM(handle), '@', '')) <> ''
    )
    GROUP BY handle_lower
    HAVING COUNT(DISTINCT user_id) > 1
  `).all();
}

function checkSqliteVersion(db) {
  const v = String(db.prepare('SELECT sqlite_version() AS v').get().v);
  const parts = v.split('.').map(Number);
  const okVer = parts[0] > 3 || (parts[0] === 3 && parts[1] >= 35);
  if (okVer) ok('SQLite version ' + v + ' supports DROP COLUMN');
  else fail('SQLite version ' + v + ' is older than 3.35; rollback DROP COLUMN will not work');
}

function checkAfterState(db, label) {
  const st = stage11State(db);
  if (st.missingTables.length === 0) ok(label + ': all ' + NEW_TABLES.length + ' new tables exist');
  else fail(label + ': missing tables ' + st.missingTables.join(', '));
  if (st.missingIndexes.length === 0) ok(label + ': all ' + NEW_INDEXES.length + ' new indexes exist');
  else fail(label + ': missing indexes ' + st.missingIndexes.join(', '));
  if (st.missingColumns.length === 0) ok(label + ': all new columns exist');
  else fail(label + ': missing columns ' + st.missingColumns.join(', '));

  const integrity = db.prepare('PRAGMA integrity_check;').get();
  if (integrity && Object.values(integrity)[0] === 'ok') ok(label + ': integrity_check = ok');
  else fail(label + ': integrity_check failed');

  const fkIssues = db.prepare('PRAGMA foreign_key_check;').all();
  if (fkIssues.length === 0) ok(label + ': foreign_key_check = clean');
  else fail(label + ': ' + fkIssues.length + ' foreign key issue(s)');
}

function checkBeforeState(db, label) {
  const st = stage11State(db);
  if (st.presentTables.length === 0 && st.presentIndexes.length === 0 && st.presentColumns.length === 0) {
    ok(label + ': Stage 11 not applied yet');
  } else {
    fail(
      label + ': some Stage 11 objects already exist: tables=' +
      st.presentTables.join(',') + ' indexes=' + st.presentIndexes.join(',') +
      ' columns=' + st.presentColumns.join(',')
    );
  }
  checkSqliteVersion(db);
  const counts = {};
  for (const t of COUNT_TABLES) counts[t] = countRows(db, t);
  info(label + ': row counts ' + JSON.stringify(counts));
  const clashes = legacyClashes(db);
  if (clashes.length === 0) ok(label + ': no legacy handle clashes across username/profile');
  else {
    info(label + ': ' + clashes.length + ' legacy handle clash(es); first owner keeps the reserved handle');
    for (const c of clashes.slice(0, 20)) info('  clash ' + c.handle_lower + ' owners=' + c.owner_count);
  }
  const registryCount = db.prepare(`
    SELECT COUNT(*) AS c FROM (
      SELECT DISTINCT LOWER(REPLACE(TRIM(username), '@', '')) AS h
      FROM users
      WHERE username IS NOT NULL AND TRIM(REPLACE(TRIM(username), '@', '')) <> ''
      UNION
      SELECT DISTINCT LOWER(REPLACE(TRIM(handle), '@', ''))
      FROM user_profiles
      WHERE handle IS NOT NULL AND TRIM(REPLACE(TRIM(handle), '@', '')) <> ''
    )
  `).get().c;
  info(label + ': legacy handles that will be reserved = ' + Number(registryCount));
  return counts;
}

if (!fs.existsSync(dbPath)) {
  console.error('Database file not found: ' + dbPath);
  process.exit(1);
}

if (mode === 'before') {
  const db = openDb(dbPath);
  try {
    info('DB: ' + dbPath);
    checkBeforeState(db, 'before');
  } finally {
    db.close();
  }
  console.log(failures === 0 ? '\nBEFORE CHECK PASSED' : '\nBEFORE CHECK FAILED (' + failures + ')');
  process.exit(failures === 0 ? 0 : 1);
}

if (mode === 'after') {
  const db = openDb(dbPath);
  try {
    info('DB: ' + dbPath);
    checkAfterState(db, 'after');
    const registryRows = db.prepare('SELECT source, COUNT(*) AS c FROM handle_registry GROUP BY source').all();
    info('handle_registry: ' + JSON.stringify(registryRows));
    const states = db.prepare('SELECT identity_state, COUNT(*) AS c FROM users GROUP BY identity_state').all();
    info('identity_state: ' + JSON.stringify(states));
    const newCols = {};
    for (const t of COUNT_TABLES) newCols[t] = countRows(db, t);
    info('row counts: ' + JSON.stringify(newCols));
  } finally {
    db.close();
  }
  console.log(failures === 0 ? '\nAFTER CHECK PASSED' : '\nAFTER CHECK FAILED (' + failures + ')');
  process.exit(failures === 0 ? 0 : 1);
}

// mode === 'dry-run': test up + down on a temporary copy; live file is only read.
const source = openDb(dbPath);
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-stage11-dryrun-'));
const copyPath = path.join(tmpDir, 'schoolbackdoor.dryrun.db');
try {
  info('DB: ' + dbPath);
  info('Temporary copy: ' + copyPath);
  const escaped = copyPath.replace(/'/g, "''");
  source.exec("VACUUM INTO '" + escaped + "';");
} finally {
  source.close();
}

const copy = openDb(copyPath);
try {
  checkBeforeState(copy, 'copy-before');
  const digestBefore = legacyDigest(copy);
  const countsBefore = {};
  for (const t of COUNT_TABLES) countsBefore[t] = countRows(copy, t);

  info('Applying up migration to temporary copy...');
  copy.exec(fs.readFileSync(upSqlPath, 'utf8'));
  checkAfterState(copy, 'copy-after-up');
  const digestAfterUp = legacyDigest(copy);
  if (digestAfterUp === digestBefore) ok('up: existing column values unchanged');
  else fail('up: existing column values changed');
  const countsAfterUp = {};
  for (const t of COUNT_TABLES) countsAfterUp[t] = countRows(copy, t);
  if (JSON.stringify(countsAfterUp) === JSON.stringify(countsBefore)) ok('up: existing row counts unchanged');
  else fail('up: row counts changed ' + JSON.stringify({ before: countsBefore, after: countsAfterUp }));
  const registryCount = Number(copy.prepare('SELECT COUNT(*) AS c FROM handle_registry').get().c);
  const registryBySource = copy.prepare('SELECT source, COUNT(*) AS c FROM handle_registry GROUP BY source').all();
  if (registryCount > 0) ok('up: handle_registry backfilled (' + registryCount + ' rows ' + JSON.stringify(registryBySource) + ')');
  else info('up: handle_registry is empty because no legacy handles exist in this DB');

  info('Applying down migration to temporary copy...');
  copy.exec(fs.readFileSync(downSqlPath, 'utf8'));
  const stDown = stage11State(copy);
  if (stDown.presentTables.length === 0 && stDown.presentIndexes.length === 0 && stDown.presentColumns.length === 0) {
    ok('down: all Stage 11 tables, indexes and columns removed');
  } else {
    fail('down: Stage 11 objects remain: tables=' + stDown.presentTables.join(',') +
      ' indexes=' + stDown.presentIndexes.join(',') + ' columns=' + stDown.presentColumns.join(','));
  }
  const digestAfterDown = legacyDigest(copy);
  if (digestAfterDown === digestBefore) ok('down: existing column values unchanged');
  else fail('down: existing column values changed');
  const countsAfterDown = {};
  for (const t of COUNT_TABLES) countsAfterDown[t] = countRows(copy, t);
  if (JSON.stringify(countsAfterDown) === JSON.stringify(countsBefore)) ok('down: existing row counts unchanged');
  else fail('down: row counts changed');
  const integrity = copy.prepare('PRAGMA integrity_check;').get();
  if (integrity && Object.values(integrity)[0] === 'ok') ok('down: integrity_check = ok');
  else fail('down: integrity_check failed');
} finally {
  copy.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

console.log(failures === 0 ? '\nDRY-RUN PASSED (live DB not changed)' : '\nDRY-RUN FAILED (' + failures + ')');
process.exit(failures === 0 ? 0 : 1);
