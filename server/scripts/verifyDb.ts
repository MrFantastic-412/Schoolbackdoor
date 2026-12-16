/**
 * Verifies SQLite schema tables, migrated columns, indexes, WAL mode, and foreign-key integrity.
 *
 * Usage:
 *   npm run verify:db            # Read-only verification (safe for production inspection)
 *   npm run verify:db -- --apply # Applies idempotent initDatabase() migrations, then verifies
 */
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import { DB_FILE, initDatabase, checkpointDatabase } from '../db/database.js';
import { verifyDatabaseSchema } from '../db/verifySchema.js';

const shouldApply = process.argv.includes('--apply') || process.argv.includes('--migrate');

function main() {
  if (!shouldApply && !fs.existsSync(DB_FILE)) {
    console.error(`Database file does not exist at ${DB_FILE}. Run with --apply to initialize schema.`);
    process.exit(1);
  }

  let report;
  if (shouldApply) {
    initDatabase();
    checkpointDatabase();
    const conn = new DatabaseSync(DB_FILE);
    conn.exec('PRAGMA foreign_keys = ON;');
    try {
      report = verifyDatabaseSchema(conn, { includeForeignKeyScan: true });
    } finally {
      conn.close();
    }
  } else {
    const conn = new DatabaseSync(DB_FILE, { readOnly: true });
    conn.exec('PRAGMA foreign_keys = ON;');
    try {
      report = verifyDatabaseSchema(conn, { includeForeignKeyScan: true });
    } finally {
      conn.close();
    }
  }

  console.log(
    JSON.stringify(
      {
        mode: shouldApply ? 'apply-and-verify' : 'read-only-verify',
        ...report,
      },
      null,
      2
    )
  );

  if (!report.ok) {
    process.exit(1);
  }
}

main();
