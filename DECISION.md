# Decision notes

## 1. Key technical decisions

- **Express + React (Vite) over Next.js.** I come from a Java/Spring backend, so Express middleware maps cleanly to filters. It also lets me prove "no route can forget authz" by registering every document route through one helper (`docRoute`) and testing the router stack.
- **One policy module.** All access decisions live in `server/src/authz/policy.ts` (`can`, `visibleDocsFilter`, `allowedActions`). Routes never compare roles. The client only renders `allowedActions` from the server.
- **User reloaded from the DB on every request.** The session stores only `userId`, so role changes and group removals apply on the very next request. I rejected putting the role in a token or the session.
- **Deny = 404, not 403.** An invisible document is indistinguishable from a missing one in lists, search, counts and direct requests.
- **Grants embedded in the document** with a multikey index on `grants.principalId`. "Docs I can see" is one indexed query, and restore is exact because soft delete never touches grants. Trade-off: the 16 MB doc limit; large audiences go through groups.
- **Atomic version counter (`$inc`)** for simultaneous uploads, never `versions.length + 1`.
- **Janitor job instead of a Mongo TTL index** for the 7-day purge, because a TTL index would delete the row but leave files on disk.
- **"View only" links** mean no edit, no share, no browsing and no access after expiry. They do not prevent copies (screenshots, devtools), because that would be DRM, which a browser can't enforce.
- **Scope cut.** With ~2 hours, I kept an MVP and marked the rest "designed only" in ARCHITECTURE.md (pending-row recovery, connect-mongo, rate limiting, CSP sandbox).

## 2. AI output I corrected or rejected

- **Design too big for the timebox.** Claude's first ARCHITECTURE.md was about twice the requested length and included recovery states, rate limiting, etc. I made it split MVP vs designed only.
- **CSP sandbox on PDF content.** I removed it from the PDF path because Chrome's built-in PDF viewer often refuses to render in a sandbox.
- **DECISIONS.md.** Claude offered to write it; I refused, because these notes should be mine.
- **Upload order mismatch.** After the scope change, Claude itself flagged that CLAUDE.md still described the old order; I updated CLAUDE.md.
- **`next()` bug in `models/Document.ts`.** The `pre('validate')` hook called `next()` without declaring it, so the first document save would throw. The tests didn't catch it because no test saved a document yet. I asked for a fix plus a test. (Spotted while reviewing the step-1 output with a separate Claude planning chat.)
- **Missing indexes (caught by Claude itself).** `syncIndexes()` only built indexes for imported models; Claude found and fixed this in step 1.
- **API shape mismatch.** The client session noticed `/api/me` returned `{user:{id}}` instead of the agreed `{_id,...}`; I had the server aligned to the contract.
- **Overclaims in ARCHITECTURE.md.** Before submitting I grep-checked every security claim against the code. Rate limiting and a CSP sandbox were described as done but were not built, so I marked them "designed only". The last-admin guard and RFC 5987 filenames were listed as "designed only" but were actually built, so I moved them back.

## 3. How I verified

- `npm test`: 758 tests (Vitest + Supertest + mongodb-memory-server). They cover the role × action matrix, guessed ids returning 404, concurrent version uploads, role change on the next request, group removal, trash/restore/purge, and link expiry/revocation.
- A route-inventory test that fails if any `/api/docs/:id` route skips `loadDocOr404`.
- curl checks of login/logout/session behaviour after step 1.
- Manual browser checks of the main flows (see screenshots/).
- A final grep pass comparing ARCHITECTURE.md claims to the code.

## Process note

