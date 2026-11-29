# DataStride Secure Document Workspace — Project Rules

## Stack
- TypeScript (strict) everywhere.
- /server: Express + Mongoose (MongoDB). /client: React + Vite.
- Tests: Vitest + Supertest + mongodb-memory-server. Single command: `npm test`.
- Files stored on local disk under /server/storage (gitignored).

## Authorization (most important)
- ALL access decisions live in ONE module: server/src/authz/policy.ts -> can(user, action, doc).
- Routes NEVER check roles inline. Every /api/docs/:id route uses a loadDocOr404(action) middleware.
- Every request reloads the user (role + groups) fresh from DB. Session/cookie holds only userId.
- If a user may not see a document -> respond 404 (never 403). Lists, search and counts use the same filter.
- Effective permission = max(direct grant, group grants), then CAPPED by role:
  - Viewer: max 'view', can never create/change/delete anything.
  - Editor: can share only with 'view' level.
  - Admin: everything.

## Documents
- Allowed: PDF, CSV, TXT only, max 5MB. Validate by content/magic bytes, not just extension.
- Upload: write to temp file -> validate -> $inc versionSeq -> rename into storage -> insert version row; delete temp file on any failure.
- Version numbers via atomic counter ($inc), never versions.length + 1.

## Working style
- Before big changes, show a plan first and wait for my approval.
- After any authz change, run `npm test` and show the result.
- No secrets in code. Use .env, and keep .env.example updated.
