# Schoolbackdoor

Independent student social networking platform for FUTA campus updates, communities, location pins, polls, and 72-hour ephemeral messaging.

## Prerequisites

- **Node.js `>=22.14.0`** (uses Node's built-in `node:sqlite`)

## Getting Started

1. Install dependencies:
   ```bash
   npm ci
   ```
2. Configure environment variables (optional for local development):
   Copy `.env.example` to `.env` and fill in secrets (`ADMIN_PASSWORD`, `MODERATOR_PASSWORD`, `STAFF_PASSWORD`, `SESSION_SECRET`, `REALTIME_TICKET_SECRET`, `SCHOOLBACKDOOR_BACKUP_KEY`).
3. Start the development server (Express API + Vite middleware on port `3000`):
   ```bash
   npm run dev
   ```
4. Build and run in production:
   ```bash
   npm run build
   NODE_ENV=production npm start
   ```

## Staff Provisioning

Fresh installs never seed default privileged passwords. Provision `@THEBACKDOOR`, `@campus_mod`, and `@futachronicle` either via environment variables or interactively with:

```bash
npm run provision:staff
```

## Verification & Tests

```bash
npm run lint          # TypeScript check (client)
npx tsc -p tsconfig.server.json --noEmit  # TypeScript check (server)
npm run verify:db     # Read-only SQLite schema, index & foreign key check
npm run test:backend  # Full backend, moderation, security & realtime suite
npm run test:identity # Device identity authentication suite
npx tsx server/test/mentions.test.ts      # Mentions & tagging suite
```