import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');
const outDir = path.join(rootDir, 'api', '_server');
const outFile = path.join(outDir, 'app.mjs');

fs.mkdirSync(outDir, { recursive: true });

await build({
  entryPoints: [path.join(rootDir, 'server', 'app.ts')],
  outfile: outFile,
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node22',
  packages: 'external',
  sourcemap: false,
  logLevel: 'info',
});

// Copy schema.sql alongside app.mjs so database.ts resolves it via __dbDirname on Vercel
fs.copyFileSync(
  path.join(rootDir, 'server', 'db', 'schema.sql'),
  path.join(outDir, 'schema.sql')
);

console.log('[build-server] Built Node 22 ESM serverless bundle -> api/_server/app.mjs');
