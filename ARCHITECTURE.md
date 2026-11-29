# ARCHITECTURE — DataStride Secure Document Workspace

> Status: **written before implementation; updated at the end so every claim matches the code (grep-verified).** Sections marked *Decision* are choices where the brief leaves room; items marked *designed only* are not built.

Stack (fixed by CLAUDE.md): TypeScript strict, React + Vite client, Express + Mongoose server, MongoDB, files on local disk under `server/storage/`, tests with Vitest + Supertest + mongodb-memory-server (`npm test`).

---

## Implementation scope

This document describes the full design. With about 2 hours left, only the MVP below gets built. Everything under "Designed only" stays documented but is built only if time remains.

**MVP (build now)**

- Models: `users`, `groups`, `documents` (with embedded grants), `versions`, `sharelinks`.
- Session holding only `userId`, plus `loadUser` on every request.
- `authz/policy.ts`, the `docRoute` helper and `loadDocOr404`.
- Upload: temp file → `$inc` version number → rename into `objects/`.
  - A version row is inserted **only after the rename succeeds**.
  - On any failure the temp file is deleted.
  - A brand-new document's row is likewise inserted only after its first file is in place.
- Version history and downloads of earlier versions.
- Sharing with role caps, enforced both when a grant is made and when access is checked.
- Trash, restore and permanent delete (purge).
  - A janitor purges documents 7 days after deletion.
  - Purge order: files first, then the version, link and document rows.
  - Delete, restore and purge are **conditional state updates**:
    - delete: `{_id, state:'active'}` → `trashed`
    - restore: `{_id, state:'trashed'}` → `active`
    - purge claim: `{_id, state:'trashed'}` → `purging`, used only as a lock value

    A restore and a purge therefore can't both win. The janitor also picks up any document left in `purging` and finishes it, which is safe because every purge step is idempotent.
  - Orphan sweep: the janitor also deletes files in `objects/` that are older than 1 hour and have no version row. A crash between the rename and the row insert therefore can't leave an unreferenced file behind (brief 5.5).
- Share links: the token is stored as a hash, invalid links return 410, and the viewer polls for expiry.
- Role-change API and group admin APIs.
- The full test matrix (§3), plus tests for trash, links, group removal and role changes.

**Designed only (not built unless time remains)**

- The `uploading` document state. The MVP inserts a new document's row only after its first file is in place.
- `pending` version rows and their recovery (§7). The MVP has no pending rows: the row is inserted after the rename, and the orphan sweep (MVP) covers a crash in between.
- Sweeping stale temp files left by a crashed process (`tmp/` older than 1 hour).
- `connect-mongo`. The MVP uses the default in-memory session store (see §9).
- Rate limiting.
- CSP `sandbox` on content responses.

---

## 1. Main parts and request flow

**Parts**

| Part | Responsibility |
|---|---|
| React client (`/client`) | Login, document list/search/filter, upload, version history, sharing dialog, trash tab, link management, public link viewer (`/s/:token`). Holds **no** authorization logic — it only hides buttons the server says are unavailable (`allowedActions` on each document). |
| Express API (`/server`) | Session auth, per-request user reload, the authz policy, document/version/share/link/group/user routes, upload pipeline, download streaming. |
| `authz/policy.ts` | The only place that decides access: `can(user, action, doc)` and `visibleDocsFilter(user)`. |
| MongoDB | Users, groups, documents (with embedded grants), versions, share links, sessions. |
| Local disk `server/storage/` | `tmp/` for in-flight uploads, `objects/<docId>/<versionId>` for committed version files. Never addressed by user-supplied names. |
| Janitor job (in-process interval) | Purges trash older than 7 days, finishes interrupted purges, and deletes orphan files (the MVP has no pending rows). |

**Request flow — authenticated download of a document version**

```mermaid
flowchart LR
    B["Browser (React)"] -->|"GET /api/docs/:id/versions/:n/download<br/>cookie: sid"| E["Express"]
    E --> S["session middleware<br/>sid -> userId only<br/>(memory store in MVP)"]
    S --> U["loadUser<br/>reload role + groupIds<br/>from users collection"]
    U -->|"no user"| R401["401"]
    U --> L["loadDocOr404('download')"]
    L -->|"findById docs"| M[("MongoDB")]
    L --> P{"policy.can(user,<br/>'download', doc)"}
    P -->|"false / not found /<br/>bad id"| R404["404 Not Found"]
    P -->|"true"| H["route handler"]
    H -->|"find version {docId, n}"| M
    H -->|"createReadStream(<br/>objects/docId/versionId)"| D[("Local disk<br/>server/storage")]
    D -->|"stream bytes<br/>Content-Disposition: attachment<br/>nosniff, no-store"| B
```

Every `/api/docs/:id/*` request follows this path. List/search requests skip `loadDocOr404` and instead pass `visibleDocsFilter(user)` from the same policy module straight into the Mongo query. Public link requests (`/api/public/links/:token/*`) use a separate, session-less chain: `loadLinkOr410` → policy check → stream (see §4).

---

## 2. Data model

### 2.1 Collections

| Collection | Fields | Indexes | Notes |
|---|---|---|---|
| `users` | `_id`, `username` (unique, lowercase), `displayName`, `passwordHash` (bcrypt), `role: 'admin'\|'editor'\|'viewer'`, `groupIds: ObjectId[]`, `createdAt`, `updatedAt` | `{username:1}` unique; `{groupIds:1}` (multikey, for "members of group") | `groupIds` is the **single source of truth** for membership. |
| `groups` | `_id`, `name` (unique), `createdBy`, `createdAt` | `{name:1}` unique | Name only; membership lives on users. |
| `documents` | `_id`, `filename`, `filenameLower`, `ownerId`, `type: 'pdf'\|'csv'\|'txt'`, `state: 'uploading'\|'active'\|'trashed'\|'purging'`, `versionSeq` (atomic counter), `current: {versionId, number, size, uploadedBy, uploadedAt}`, `grants: [{principalType: 'user'\|'group', principalId, level: 'view'\|'edit', grantedBy, grantedAt}]`, `deletedAt`, `deletedBy`, `purgeAt`, `createdAt`, `updatedAt` | see 2.3 | `size`/`updatedAt` reflect the current version. |
| `versions` | `_id`, `docId`, `number`, `storageKey`, `size`, `sha256`, `uploadedBy`, `status: 'pending'\|'committed'`, `createdAt` | `{docId:1, number:1}` unique; `{status:1, createdAt:1}` partial on `pending` | Separate collection: history is unbounded and only read on the history view. |
| `sharelinks` | `_id`, `docId`, `tokenHash` (SHA-256 of token), `createdBy`, `createdAt`, `expiresAt`, `revokedAt` | `{tokenHash:1}` unique; `{docId:1, expiresAt:-1}`; TTL on `expiresAt` + 7 days (housekeeping only) | Raw token is shown once, never stored. |
| `sessions` | express-session MemoryStore in the MVP; `connect-mongo` in the full design | — | Contains only `userId`. |

### 2.2 Grants: embedded vs separate collection

*Decision: embed grants in the document.*

| | Embedded `documents.grants[]` (chosen) | Separate `grants` collection |
|---|---|---|
| Single-document check (`can`) | One `findById` gives doc + all grants — no second query, no race between reading the doc and reading its grants. | Needs a second query per request. |
| "Docs visible to me" list | One query on one collection with a multikey index (below). | Needs `$lookup` or a two-step query (find grant docIds → `$in` on documents); pagination, sort and counts get harder and slower. |
| Atomicity | Grant/revoke is an atomic single-document update (`$push` guarded by `grants.principalId: {$ne: p}`, `$pull`, or positional `$set`). | Atomic per grant row, but doc + grants are not updated together without a transaction. |
| Soft delete / restore | Grants travel with the doc; trashing only flips `state`, so restore is exact by construction. | Same if never touched, but it is easy for a cascade to delete them. |
| Weakness | Array is bounded by the 16 MB doc limit; a doc shared with thousands of individuals is unwieldy. | Scales to huge ACLs; easy per-grant audit trail. |

The weakness doesn't apply at this scale. Large audiences are expected to go through **groups**: one grant entry covers any number of members. If per-document ACLs ever grew past a few hundred entries, I would move to a separate collection with `{principalId:1, docId:1}`.

### 2.3 Finding the documents a person may see, fast

`visibleDocsFilter(user)` (in `policy.ts`) returns:

- **Admin:** `{ state: {$in: ['active','trashed']} }`
- **Everyone else:**
  ```
  { state: {$in: ['active','trashed']},
    $or: [ { ownerId: user._id },
           { 'grants.principalId': { $in: [user._id, ...user.groupIds] } } ] }
  ```
  plus optional `type` equality and `filenameLower` regex (escaped user input), sorted by `updatedAt desc`, paginated.

User and group ids are both ObjectIds and so never collide, which means `principalType` is not needed in the filter. It is stored only for display.

Indexes on `documents`:

1. `{ ownerId:1, state:1, updatedAt:-1 }`: the "mine" branch.
2. `{ 'grants.principalId':1, state:1, updatedAt:-1 }`: multikey, the "shared with me / my groups" branch.
3. `{ state:1, updatedAt:-1 }`: admin list.
4. `{ state:1, purgeAt:1 }` partial on `state:'trashed'`: janitor.

MongoDB plans each `$or` branch separately on its own index and merge-sorts the results by `updatedAt`. Cost therefore grows with **the number of documents the person can see**, not with the total in the system. `count` uses the identical filter, so counts can never reveal hidden documents.

Search caveat: a prefix search on `filenameLower` uses the index. A substring search scans only the user's already-narrowed visible set. That is acceptable here; at larger scale I would use Atlas Search or a text index.

The list response projects each row through the policy. A trashed document seen by a non-owner grantee is reduced to `{filename, type, deletedBy, deletedAt}` (see §5).

---

## 3. Deciding every request

**Where:** `server/src/authz/policy.ts` is the only file that knows the rules. It exports:

- `can(user, action, doc): boolean`
- `effectiveLevel(user, doc)`
- `visibleDocsFilter(user)`
- `allowedActions(user, doc)`: sent to the client so the UI shows the right buttons.

Actions: `view`, `download`, `listVersions`, `downloadVersion`, `uploadVersion`, `share`, `unshare`, `delete`, `restore`, `purge`, `createLink`, `listLinks`, `revokeLink`, `seeTrashStub`. User/group admin actions (`manageUsers`, `manageGroups`) and `createDocument` take no document.

**Algorithm**

1. `base` = `'owner'` if `doc.ownerId == user._id`; otherwise the highest grant level among grants whose `principalId` is `user._id` or one of `user.groupIds` (`edit` > `view`); otherwise `none`.
2. Cap by role:
   - **Admin:** everything, on every document in any state.
   - **Editor:** `owner`, `edit` and `view` are kept as they are.
   - **Viewer:** anything above `view` is capped to `view`. This includes documents the viewer owns, e.g. after a demotion.
3. Map level + `doc.state` → actions:

| Effective (after cap) | active doc | trashed doc |
|---|---|---|
| owner (editor) | all document actions; `share` with level `view` only | view/download content & versions, `restore`, `purge` |
| edit | view, download, versions, `uploadVersion` | `seeTrashStub` only |
| view | view, download, versions | `seeTrashStub` only |
| none | nothing → **404** | nothing → **404** |

`purging` documents are invisible to everyone, admins included (the `uploading` state is designed only).

**How no route can forget it**

- All `/api/docs/:id/*` routes are registered through one helper: `docRoute(method, path, action, handler)`. It always inserts `loadUser` → `loadDocOr404(action)` and hands the handler an already-authorized `req.doc`. Because `action` is a required, typed parameter, a route cannot be registered without one.
- `loadDocOr404` returns the same 404 body for "invalid ObjectId", "no such doc" and "not allowed". IDs cannot be probed by error type.
- List, search and count routes can only obtain their filter from `visibleDocsFilter`.
- **Route inventory test:** walks the Express router stack and fails if any `/api/docs/:id` route lacks `loadDocOr404`.
- **Matrix tests:** every role × every action × {own doc, other's doc, shared-view, shared-edit, via-group, trashed, guessed random id}. There is also a consistency test: for every user and doc, `doc ∈ list(user)` ⇔ `can(user,'view',doc) || can(user,'seeTrashStub',doc)`.
- Non-document admin routes use `requireAction('manageUsers')`, which also delegates to `policy.ts`. Roles are never compared inline.

---

## 4. Temporary view-only link: full life

**Creation:**
- Request: `POST /api/docs/:id/links {ttl: '15m'|'1h'|'24h'}`, action `createLink` (owner or admin). The TTL comes from a fixed allow-list.
- The server generates 32 random bytes (`crypto.randomBytes`), base64url-encoded, and stores only `sha256(token)` along with `expiresAt = now + ttl`.
- The full URL `/s/<token>` is returned **once**.
- `GET /api/docs/:id/links` lists active links with creator, created and expiry times, and the last 4 characters of the token's hash for identification. The token itself is not shown.

**Use:**
- The recipient opens `/s/<token>`. The SPA renders a minimal viewer route with no workspace shell, navigation or session.
- It calls:
  - `GET /api/public/links/:token`, which returns `{filename, type, size, expiresInSeconds}` (remaining time is computed by the server, so client clock skew does not matter).
  - `GET /api/public/links/:token/content`, which returns the **current version** inline.
- Every public request runs `loadLinkOr410`. It hashes the token, looks it up, and requires all of the following:
  - the link is not revoked;
  - `now < expiresAt`;
  - the document state is `active`;
  - **the link's creator can still `createLink` on the doc**, re-evaluated through `policy.ts`. A creator who is demoted or removed from the doc takes their links down with them.
- Any failure returns **410** with a single message: "This link has expired or is no longer available." Expired, revoked and unknown tokens are deliberately indistinguishable.
- Public routes accept only GET and expose nothing else: no listing, no versions, no other documents, no write endpoints. The token is scoped to one `docId`.

**Expiry while viewing:**
- The viewer sets a local timer from `expiresInSeconds`. It also polls `GET /api/public/links/:token` every 15 s to catch early revocation.
- On timer fire or a 410 response, it **removes the content from the DOM**, revokes the blob URL, and shows "Link expired".
- The server refuses all further requests from that moment on.

**Early ending:** `DELETE /api/docs/:id/links/:linkId` (action `revokeLink`) sets `revokedAt`. It takes effect on the server immediately and in open viewers within ≤ 15 s.

**How strict "view only" is** (*Decision*):
- Enforced:
  - read-only, single-document scope;
  - no download button in our UI;
  - `Content-Disposition: inline`, `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`;
  - CSP `sandbox`: *designed only* (not built).
- TXT/CSV render as text or a table from fetched data. PDF renders in the browser's built-in viewer inside an iframe, with **no sandbox** on either the response or the iframe. Chrome's built-in PDF viewer often refuses to render inside a sandbox. The PDF path keeps `nosniff`, `inline` and `no-store`. Cross-browser rendering not verified (known limitation).
- **Accepted:** the person viewing already has the bytes. They can screenshot, print, use the PDF viewer's save button, or use devtools. Preventing copies is DRM, and that is not achievable in a browser. "View only" here means *no edit, no share, no browsing, and no access after expiry*, not "no copy". Next step: pdf.js canvas rendering with a watermark (§10).

**What could go wrong, and what is accepted:**
- **Forwarding:** the link is a bearer token, so anyone holding it can view the document. Accepted; short TTLs and revocation are the mitigation.
- **Token leakage via logs or Referer:** the server has no request logging, so tokens are never logged, and responses send `no-referrer`.
- **Brute force:** 256-bit tokens make guessing infeasible. Rate limiting is *designed only*.
- **A download in flight at expiry:** a stream that already started may finish (≤ 5 MB). Accepted.
- **Revocation lag:** up to 15 s in an open viewer. Accepted; server-sent events could remove it later.

---

## 5. Full life of a deleted document

```mermaid
stateDiagram-v2
    [*] --> active: POST /api/docs (file renamed into objects/, then doc + version rows inserted)
    active --> active: new version / share / unshare / links
    active --> trashed: DELETE (owner or admin)<br/>set deletedAt, deletedBy, purgeAt = now + 7d
    trashed --> active: restore (owner or admin)<br/>unset deletedAt, deletedBy, purgeAt
    trashed --> purging: purge now OR janitor once purgeAt has passed
    purging --> [*]: files unlinked, then versions, links, doc rows removed
```

| Aspect | While **trashed** | After **restore** | On **purge** |
|---|---|---|---|
| Files on disk | Untouched | Same files | Deleted (first step, see §7) |
| Versions | Untouched; owner/admin can list & download | Identical history | Rows deleted |
| Grants | **Untouched** (never deleted on soft delete) | Exactly as before | Gone with the doc row |
| Grantees (view/edit) | See a stub in their list: filename, type, "deleted by X on Y". Any other request returns 404. | Full access as before | Doc disappears |
| Owner/admin | Trash tab: view content, restore, purge now | Normal | — |
| Share links | Not revoked, but `loadLinkOr410` refuses them because state ≠ active | Links that have not yet expired work again (*Decision*: "sharing exactly as it was"). Their clocks kept running while the document was trashed. | Rows deleted |
| New versions / sharing changes | Refused | Allowed | — |

**Transitions are atomic and conditional:**
- delete: `{_id, state:'active'}`
- restore: `{_id, state:'trashed'}`
- purge claim: `{_id, state:'trashed'}` → `purging`

A restore racing a purge (or two janitor runs) therefore cannot both succeed.

The 7-day auto-purge is done by the **janitor**, not a Mongo TTL index. A TTL index would delete the row but leave the files and version rows orphaned on disk.

---

## 6. Role and group changes for people already signed in

- The session cookie maps to a server-side session holding **only `userId`**. `loadUser` re-reads `role` and `groupIds` from `users` on **every** API request (one indexed `_id` lookup). Nothing about permissions is cached in the session, a JWT or the client.
- **Role change** (`PATCH /api/users/:id/role`, admin only) updates `users.role`. The target's very next request is evaluated with the new role.
  - An Editor demoted to Viewer instantly loses upload, delete and share, even on documents they own, because the cap applies at evaluation time. Their existing links also stop working.
  - Stored `edit` grants on a user later demoted to Viewer are not rewritten. They are simply capped to `view`.
- **Group removal** (`DELETE /api/groups/:gid/members/:uid`) runs `$pull` on that user's `groupIds`. Group grants reference only the group id; membership is **never copied into grants**. From the user's next request, `$in: [user._id, ...groupIds]` no longer matches that group's grants, so lists, counts, search and direct requests all change at once.
- **Long requests:** an upload authorized before a demotion re-checks `can(user,'uploadVersion',doc)` (reloading the user) just before committing. A demoted user's in-flight upload is therefore discarded rather than committed.
- **UI:** the client refetches `/api/me` and the list on navigation and after any 401/404. Stale buttons may show briefly, but the server is authoritative, and a stale button only produces a 404 or an error toast.
- **Guard:** admins cannot demote the last remaining admin, including themselves.

---

## 7. Failures halfway through

> **MVP implements temp -> validate -> $inc -> rename -> insert row; pending rows are designed only.**

**Upload of a new version (as built in the MVP):**

1. Stream to `storage/tmp/<uuid>` with a 5 MB limit; abort above it.
2. Validate content: PDF must start with `%PDF-`; TXT/CSV must be UTF-8 with no NUL bytes. The type comes from validation, not the client's MIME type. A new version must match the document's type.
3. `findOneAndUpdate({_id, state:'active'}, {$inc:{versionSeq:1}})` gives version number `n`. This is atomic, so concurrent uploads always get different numbers.
4. Re-load the user and document and re-check `can(user,'uploadVersion',doc)`, since a role or grant may have changed during the upload.
5. Rename `tmp/<uuid>` to `objects/<docId>/<versionId>` (atomic on the same filesystem).
6. Insert the version row, then `updateOne({_id, 'current.number': {$lt: n}}, {$set: {current, updatedAt}})`, so the highest number wins whichever upload finishes first.

**Simultaneous uploads (5.5):** both get distinct `n`, both files get unique paths, both rows are inserted, and `current` ends as the larger number. No file is lost or overwritten (covered by a test).

| Failure point | Effect | Handling |
|---|---|---|
| Invalid size/type or client disconnect (1–2) | Temp file only | Deleted in `finally`; clear 400/413 message |
| Crash after 3 | Version number burned | Accepted: numbers stay unique and increasing but may have a gap |
| Crash after 5, before 6 | File in `objects/` without a row | Janitor orphan sweep deletes unreferenced files older than 1 h |
| Crashed process leaves temp files | Files in `tmp/` | *Designed only:* sweep `tmp/` older than 1 h |

*Designed only:* `pending` version rows and an invisible `uploading` document state for stronger recovery.

**Permanent delete:**
1. Claim `trashed → purging`. The doc is now invisible to everyone, and restore is no longer possible.
2. Unlink every version file (ENOENT is treated as success, so the step is idempotent).
3. Delete `versions`, `sharelinks`, then the doc row.

If the process crashes midway, the janitor resumes any doc left in `purging`. Deleting files *before* the rows that reference them means a crash can never leave unreferenced files. The worst case is a `purging` row whose files are already gone, and that row is invisible and retried.

**Orphan sweep:** the janitor also lists `objects/` and removes files that no version row references and that are older than 1 h. This is the safety net for bugs.

---

## 8. Running on AWS for real

- **Files:** a private S3 bucket (Block Public Access, SSE-KMS, versioning on, lifecycle rule expiring `tmp/` after 1 day). Each version is its own object key; the storage layer is a `Storage` interface, so local disk is swapped for an S3 implementation.
- **Data:** MongoDB Atlas, reached over AWS PrivateLink (or DocumentDB if Atlas isn't allowed, after checking feature parity for the queries above). Automated backups and point-in-time restore.
- **Private downloads:**
  - The server authorizes through `policy.ts` and then either streams from S3 or returns a **pre-signed GET URL valid for about 60 s**. The bucket is never public.
  - Temporary links work the same way: the link is checked on every request, and pre-signed URLs are short-lived so expiry still bites.
  - CloudFront with signed URLs is an option if traffic grows.
- **Secrets:**
  - The session secret and DB URI live in AWS Secrets Manager / SSM Parameter Store and are injected into ECS task environment variables at start-up.
  - S3 access comes from the **IAM task role**, so there are no static AWS keys.
  - Nothing is baked into images, and `.env.example` documents names only.
- **Deploy:**
  - GitHub Actions (OIDC to AWS, no long-lived keys) runs tests, builds the image, pushes it to ECR, and deploys to **ECS Fargate** behind an **ALB** with HTTPS (ACM) across 2+ AZs.
  - The React build is served from S3 + CloudFront, or by the API container.
  - The janitor runs as an EventBridge-scheduled ECS task.
  - Logs and alarms go to CloudWatch; AWS WAF sits on the ALB with rate limiting for `/api/public/*`.

---

## 9. Several copies behind a load balancer

| What breaks | Why | Fix |
|---|---|---|
| Sessions | The MVP uses the default in-memory session store, which is per process: a user logged in on A is logged out on B, and every restart logs everyone out | Switch to `connect-mongo` (or Redis), already in the full design. Any instance can then serve any request. Sticky sessions are only a stopgap. |
| Files | Each instance has its own local disk; a version uploaded to A is missing on B | S3 (or shared EFS). Temp files stay instance-local, which is fine because one request runs on one instance. |
| Janitor runs N times | Each instance runs its own interval | Transitions are already atomic and idempotent, so duplicates are harmless but wasteful. Run it as a single scheduled task, or take a Mongo lease lock (`locks` doc with `expiresAt`). |
| Rate limiting | Per-process counters are multiplied by N | Redis-backed limiter or WAF |
| Seeding on start-up | Several instances seed at once | Seed as a one-off job, with upserts on unique `username` |
| Upload concurrency | — | Still correct: the counter is in MongoDB, not in process memory |
| Link expiry / role changes | — | Still correct: every request reads from the DB, no local cache. If a cache is added later, invalidate it via Redis pub/sub or keep its TTL in seconds. |

---

## 10. Deliberately left out / next

**Left out (timebox):**
- registration, password reset and SSO (out of scope);
- document rename and ownership transfer;
- content (full-text) search;
- virus/malware scanning;
- account lockout and login rate limiting;
- pdf.js rendering for links;
- real-time push of revocations (polling instead);
- multi-tenant orgs.

Optional extras (audit log, CSV inspector service, local S3 via MinIO, Docker) come only after the core works. Docker is the first of these because it carries bonus points.

**Next:**
1. Audit log (an `events` collection plus an admin view).
2. Docker Compose (app + Mongo + seed) with one command.
3. MinIO through the `Storage` interface.
4. A CSV inspector microservice with a timeout and a "service unavailable" state.
5. pdf.js viewer with a watermark for links.
6. SSE for instant link revocation.
7. ClamAV scanning.
8. Per-grant expiry.

---

## Hard cases (explicit decisions)

1. **Direct `view` plus group `edit`:** the user gets `edit` (the maximum), still capped by role.
2. **A Viewer granted `edit` via a group:** the grant is allowed, since groups contain mixed roles, but is capped to `view` when evaluated. A *direct* `edit` grant to a Viewer is rejected with 400 "Viewers can only be given view access".
3. **An Editor (owner) trying to share `edit`:** 400. The editor can see the doc, so a 400 leaks nothing.
4. **A non-owner Editor with `edit`:** can upload versions, but cannot share, delete, restore or create links (*Decision*: the brief gives sharing and deletion to "owners and admins").
5. **Owner demoted to Viewer:** remains `ownerId` but is capped to view. Their links die. An admin can still manage the document.
6. **Guessing ids:** an invalid ObjectId, a random ObjectId and someone else's doc all return the identical 404 body.
7. **Trashed doc, grantee requests content or versions:** 404. The grantee only gets the list stub (*Decision*: consistent with the "deny = 404" rule).
8. **Uploading a version to a trashed doc:** 404 for grantees, 409 for the owner or an admin ("restore first").
9. **Restore and purge racing:** conditional state transitions mean exactly one wins.
10. **Deleting a group:** its id is pulled from members' `groupIds`. Grants that point at it match nobody and are cleaned lazily.
11. **Grant revoked mid-download:** a stream that already started finishes. The next request returns 404.
12. **Owner sharing with themselves or duplicating a grant:** a self-share is a no-op (400). A duplicate updates the existing level in place.
13. **Filename:** stored for display only. On disk the file is named by its id, so path traversal is impossible. The download header uses RFC 5987 `filename*` encoding.

---

## Assumptions (where the brief is silent)

- "Manage own documents" means upload versions, share at view level, delete, restore, purge and create links, all on documents the editor owns.
- Only owners and admins can share, delete, restore, purge or create links. An `edit` grant means "can upload new versions" (plus view and download).
- Editors may share with groups (view only). Only admins create groups and manage membership.
- A share link always shows the **current** version, never older versions.
- Link TTL options are 15 min, 1 h and 24 h.
- Trash keeps documents for 7 days counted from deletion. Restoring cancels the countdown, and deleting again starts a new 7 days.
- Trashed documents appear in grantees' normal list as a marked stub, and in a separate Trash tab for owners and admins.
- A new version must have the same file type as the document.
- Version numbers are unique and increasing but may have gaps after a failed upload.
- Demo passwords are not secrets. They are documented in the README and read by the seed script from `.env` (with `.env.example` defaults).
- Admins cannot demote the last admin.
- Usernames are case-insensitive.

---

## Threat model

1. **ID guessing / IDOR** on documents, versions or links. *Defended:* every doc route goes through `loadDocOr404`; versions are looked up by `{docId, number}` under an already-authorized doc; the 404 is uniform.
2. **Privilege escalation through sharing** (Editor grants `edit`, Viewer gets `edit`, tampered `level`). *Defended:* the role cap is applied at grant time **and** at evaluation time.
3. **Stale privileges after a role or group change.** *Defended:* the user is reloaded on every request and nothing is cached in the session.
4. **Malicious uploads** (renamed executable, HTML or SVG for XSS, zip bombs, oversized files). *Defended:* magic-byte and UTF-8 validation, a 5 MB streaming limit, the server sets its own Content-Type, `nosniff`, downloads use `attachment`. A CSP sandbox is designed only.
5. **Path traversal through the filename.** *Defended:* storage keys are generated server-side.
6. **Share-link abuse** (brute force, leakage, reuse after expiry). *Defended:* 256-bit token stored as a hash, server-side expiry and revocation on every request, no-referrer, no logging of tokens. *Accepted:* forwarding a valid link, and copies made by the recipient while it is valid.
7. **CSRF and session theft.** *Defended:* httpOnly + SameSite=Lax cookie (Secure in production), session regenerated on login, state-changing routes accept only JSON or multipart from same-site requests.
8. **Login brute force.** *Partly defended:* bcrypt only; rate limiting is designed only. *Accepted:* no lockout or MFA, because the brief excludes account features.
9. **Not handled:** malware scanning of file contents, a malicious admin (admins are trusted by definition), timing side channels between "exists" and "not allowed" 404s, and DoS (no rate limiting in the MVP).
