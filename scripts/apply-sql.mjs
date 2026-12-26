import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

const sqlFile = process.argv[2];
if (!sqlFile) {
  console.error('Usage: node scripts/apply-sql.mjs <path-to-file.sql>');
  process.exit(1);
}
const dbPath = path.resolve(process.env.SCHOOLBACKDOOR_DB_PATH || 'data/schoolbackdoor.db');
if (!fs.existsSync(dbPath)) {
  console.error('Database file not found: ' + dbPath);
  process.exit(1);
}
const sqlPath = path.resolve(sqlFile);
if (!fs.existsSync(sqlPath)) {
  console.error('SQL file not found: ' + sqlPath);
  process.exit(1);
}
const sql = fs.readFileSync(sqlPath, 'utf8');
const db = new DatabaseSync(dbPath);
try {
  db.exec('PRAGMA busy_timeout = 10000;');
  db.exec(sql);
} finally {
  db.close();
}
console.log('Applied SQL: ' + sqlFile + ' -> ' + dbPath);
