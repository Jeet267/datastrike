# DataStride Secure Document Workspace

A web app where people upload, manage and share PDF, CSV and TXT documents according to their role and the permissions set on each document. Every access decision is made on the server, in one module (`server/src/authz/policy.ts`).

- **Stack:** TypeScript (strict) · React + Vite · Express · MongoDB (Mongoose) · files on local disk
- **Tests:** Vitest + Supertest + mongodb-memory-server, run with `npm test`
- **Design:** see [ARCHITECTURE.md](ARCHITECTURE.md) for the 10 design questions, diagrams, data model and threat model

---

## Demo credentials

All four accounts are created by `npm run seed` and share the same password.

| User | Username | Password | Role | Purpose |
|---|---|---|---|---|
| Alice | `alice` | `Password123!` | Admin | Full oversight of all documents and users |
| Bob | `bob` | `Password123!` | Editor | Adds and manages his own documents |
| Charlie | `charlie` | `Password123!` | Editor | Same as Bob; used to test separation between users |
| David | `david` | `Password123!` | Viewer | Sees only what others share with him |

These are demo credentials, not secrets. Usernames are case-insensitive. Running `npm run seed` again resets each user's role and password to these values.

---

## Quick start

### Prerequisites

- **Node.js 20 or newer** (developed on Node 24) and npm 10 or newer
- **MongoDB 7**, running locally. With Docker:
  ```bash
  docker run -d --name datastride-mongo -p 27017:27017 mongo:7
  # later sessions: docker start datastride-mongo
  ```

### Setup

```bash
npm install                 # installs both workspaces (server + client)
cp .env.example .env        # then set SESSION_SECRET to a long random string
npm run seed                # creates alice, bob, charlie, david (idempotent)
npm run dev                 # API on :4000 + client on :5173
```

Open **http://localhost:5173** and sign in with one of the demo accounts. The Vite dev server proxies `/api` to `http://localhost:4000`.

### Environment

All settings live in `.env` at the repo root. [`.env.example`](.env.example) is the template and contains no real secrets.

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `4000` | API port |
| `MONGO_URI` | `mongodb://localhost:27017/datastride` | MongoDB connection string |
| `SESSION_SECRET` | `change-me` | Secret for signing the session cookie. **Change it.** |
| `STORAGE_DIR` | `./storage` | Where uploaded files go. Relative paths resolve against `/server`, giving `server/storage/` (gitignored). |

### Scripts (run from the repo root)

| Command | What it does |
|---|---|
| `npm run dev` | Starts the API (`tsx watch`) and the client (Vite) together |
| `npm run seed` | Upserts the four demo users |
| `npm test` | Runs the full server test suite |
| `npm run typecheck` | Runs `tsc --noEmit` on server and client |

---

## Tests

```bash
npm test
```

There are **758 tests in 5 files**, and they need no running MongoDB: each file starts its own in-memory instance. The first run downloads a `mongod` binary, which takes a minute.

| File | What it proves |
|---|---|
| `policy.unit.test.ts` | **Every role × every action**: 3 roles × 8 relationships (owner, another editor's document, direct view/edit, group view/edit, direct view + group edit, no access) × 2 states × 14 actions. The expected results are a hand-written table, not derived from `policy.ts`. It also covers role caps, 404 vs 409, sharing limits and the admin-only actions. |
| `visibility.db.test.ts` | For every user, the documents in their list (and the count) are exactly the ones `can()` allows. It also checks that a type filter never widens results, and that guessed ids, random ids and other people's ids all get the identical 404. A role change and a group removal both take effect on the very next request. |
| `docs.flow.test.ts` | End to end over HTTP:<ul><li>upload validation (bad type, fake PDF, binary or non-UTF-8 text, 6 MB → 413, viewer → 403)</li><li>two concurrent version uploads (distinct numbers, every file referenced, nothing left in `tmp`)</li><li>Charlie guessing Bob's ids on 9 endpoints</li><li>role change with the same cookie, group removal → 404, sharing caps</li><li>trash stub vs content, restore keeps grants and versions, restore and purge can't both win</li><li>the janitor purging after 7 days and removing orphan files</li><li>links: OK, then 410 after expiry, after revoke and after the creator is demoted; a token can't reach other documents</li></ul> |
| `routeInventory.test.ts` | Walks the real Express app. It fails if any `/docs/:id` route skips `loadUser` → `loadDocOr404(action)`, if any other private route skips `loadUser`, if an admin route skips `requireAction`, or if a public route isn't GET-only behind `loadLinkOr410`. It also checks each route is bound to the right action. |
| `auth.test.ts` | Login, logout, `/api/me` shape, identical 401 for a wrong password and an unknown user, a deleted user's session, idempotent seed |

As a sanity check on the tests themselves, I put two deliberate bugs into the policy. Letting grantees see trashed content made 13 tests fail. Removing the viewer role cap made 22 fail.

---

## How authorization works (short version)

1. The session cookie (`sid`, httpOnly, SameSite=Lax) holds **only the `userId`**. `loadUser` reloads the role and `groupIds` from MongoDB **on every request**, so role and group changes apply on the user's next action, even mid-session.
2. Every `/api/docs/:id/*` route is registered through `docRoute(router, method, path, action, handler)`. That function always inserts `loadUser` → `loadDocOr404(action)`, and `action` is a required, typed argument. The route inventory test fails if a route bypasses it.
3. `policy.can(user, action, doc)` works out the level:
   - **owner** if the user owns the document;
   - otherwise the most generous of their **direct grant and group grants**;
   - otherwise **none**.

   It then caps the level by role: a Viewer is capped at view, an Editor can share at view level only, and an Admin can do everything.
4. A document the user may not see is **invisible**. Lists, search and counts all go through the policy module's filters, and direct requests get one identical `404 {"error":"Document not found"}`.
5. Public links use a separate, session-less chain (`loadLinkOr410`). It re-checks expiry, revocation, the document's state and the link creator's current rights on every request.

Full detail is in [ARCHITECTURE.md §3](ARCHITECTURE.md#3-deciding-every-request).

---

## Features

| Brief | Implementation |
|---|---|
| 4.1 Upload / download, metadata, searchable and filterable list | `POST /api/docs` validates by **content**: PDF must start with `%PDF-`; TXT/CSV must be valid UTF-8 with no NUL bytes. The limit is 5 MB (413), and errors have clear messages. The list supports `?q=` (filename, escaped) and `?type=`. Every document in a response carries `allowedActions`, and the UI shows only those buttons. |
| 4.2 Sharing | Owners and admins grant and revoke access for a user or a group. Editors can grant view only. A viewer can never be given direct edit; a group can be given edit, but viewers in it are capped at view. |
| 4.3 Versions | `POST /api/docs/:id/versions` keeps every version. The history shows who uploaded each version, when, and its size, and any version can be downloaded. The same rules apply to every version. |
| 5.1 Soft delete and restore | Delete moves the document to the trash (state change only). Grantees see a stub: name, who deleted it, and when. Owners and admins can view, restore or permanently delete. The janitor purges after 7 days. Restore brings back versions and sharing exactly, because nothing was touched. |
| 5.2 Temporary view-only link | TTL of 15 min, 1 h or 24 h. The token is 256 bits, and only its SHA-256 hash is stored. Owners and admins can list active links and revoke one. The viewer counts down from the expiry time the server sends, polls every 15 s to catch a revocation, and on expiry removes the content and shows "link expired". |
| 5.3 Role changes take effect immediately | The user is reloaded on every request. The admin page changes roles (`PATCH /api/users/:id/role`). |
| 5.4 Groups | Admins create and delete groups and manage members. Access is the most generous of direct and group grants, still capped by role. Membership is stored only on the user, so removing someone cuts their access on the next request. |
| 5.5 Simultaneous uploads | Steps: temp file → validate → atomic `$inc versionSeq` → rename into storage → insert the version row. Concurrent uploads get distinct numbers, and the "current" version only moves to a higher number. The janitor removes unreferenced files older than 1 hour. |
| 5.6 Automated authorization tests | See [Tests](#tests). |

### Temporary links: what "view only" means here

**Enforced:**
- the link opens one document, read-only, with no app navigation;
- no edit, share, browse or version access;
- no download button in our UI;
- responses are sent `inline` with `Cache-Control: no-store`, `X-Content-Type-Options: nosniff` and `Referrer-Policy: no-referrer`;
- every request after expiry or revocation gets 410.

**Not prevented, deliberately:** a recipient who has the document open can still keep a copy, through screenshots, printing, the browser PDF viewer's save button, or devtools. A browser can't stop that without DRM. So "view only" here means *no changes, no sharing, no browsing, and no access after expiry*, not *no copies*. PDFs render in the browser's built-in viewer, which may offer save and print.

---

## API

All routes are under `/api`. Responses are JSON unless they're a file download.

| Method | Path | Who |
|---|---|---|
| POST | `/login`, `/logout` | anyone |
| GET | `/me` | signed in. Returns `{_id, username, displayName, role}` |
| GET | `/docs?q=&type=` | signed in (filtered by policy) |
| POST | `/docs` (multipart field `file`) | admin, editor |
| GET | `/docs/:id`, `/docs/:id/download` | can view |
| GET | `/docs/:id/versions`, `/docs/:id/versions/:n/download` | can view |
| POST | `/docs/:id/versions` (multipart `file`) | owner, admin, edit grant |
| POST | `/docs/:id/grants` `{principalType, principalId, level}` | owner (view only), admin |
| DELETE | `/docs/:id/grants/:principalId` | owner, admin |
| DELETE | `/docs/:id` | owner, admin |
| POST | `/docs/:id/restore` | owner, admin |
| DELETE | `/docs/:id/purge` | owner, admin |
| GET | `/trash` | owner's own trashed docs; admin: all |
| POST | `/docs/:id/links` `{ttl: '15m'\|'1h'\|'24h'}` | owner, admin |
| GET | `/docs/:id/links` | owner, admin |
| DELETE | `/docs/:id/links/:linkId` | owner, admin |
| GET | `/public/links/:token`, `/public/links/:token/content` | anyone holding the token |
| GET | `/users` | signed in |
| PATCH | `/users/:id/role` | admin |
| GET, POST | `/groups` | admin |
| DELETE | `/groups/:id` | admin |
| POST | `/groups/:id/members` `{userId}` | admin |
| DELETE | `/groups/:id/members/:userId` | admin |

**Status codes:**

| Code | When |
|---|---|
| 401 | Not signed in |
| 403 | A global action the role can't do, e.g. a viewer uploading or an editor using an admin route |
| 404 | The document doesn't exist **or** you may not see it (always the same body) |
| 409 | An owner or admin asks for an action that doesn't fit the document's state, e.g. uploading to a trashed document ("Restore it first") |
| 400 / 413 | Validation errors / file too large |
| 410 | A link that is expired, revoked, unknown, or whose document or creator no longer qualifies |

---

## Project layout

```
.
├── ARCHITECTURE.md        design doc: 10 questions, diagrams, data model, threat model
├── CLAUDE.md              project rules given to the AI assistant
├── BRIEF.md               the assessment brief
├── ai-history/            exported AI conversation(s)
├── .env.example           settings template (no secrets)
├── client/                React + Vite
│   └── src/
│       ├── api.ts         typed API client (no access decisions)
│       ├── auth.tsx       session context
│       ├── pages/         Login, Documents, Trash, Admin, PublicViewer (/s/:token)
│       └── components/    DocActions, DocDrawer (versions, sharing, links), UploadDialog …
└── server/
    ├── src/
    │   ├── authz/policy.ts          ALL access decisions (pure functions)
    │   ├── middleware/              loadUser, loadDocOr404, loadLinkOr410, requireAction
    │   ├── routes/                  docRoute helper, docs, admin, auth, public, serialize
    │   ├── services/                document create/version/purge, name lookup
    │   ├── storage/                 paths, upload validation, file streaming
    │   ├── jobs/janitor.ts          trash purge, stuck-purge recovery, orphan sweep
    │   ├── models/                  User, Group, Document (embedded grants), Version, ShareLink
    │   ├── app.ts / index.ts        app factory (used by tests) / entry point
    │   └── seed.ts
    ├── test/                        see "Tests"
    └── storage/                     uploaded files (gitignored): tmp/, objects/<docId>/<versionId>
```

---

## Assumptions

The brief is silent on these points, so I made the following decisions. Each is also reflected in the code and tests.

1. **What "manage own documents" covers:** uploading new versions, sharing at view level, deleting, restoring, purging and creating links, all on documents the editor owns.
2. **Only owners and admins** can share, delete, restore, purge or create links. An **edit** grant means "can upload new versions", plus view and download.
3. **Owners can revoke any grant on their document,** including edit grants an admin added (brief §4.2: "…and take it away again").
4. **Viewers and grants:** a direct **edit** grant to a viewer is rejected (400). A group may hold edit; viewers in it are capped at view when access is checked.
5. **Demoted owners:** an owner demoted to viewer keeps ownership but is capped at view. Their share links stop working, because each link re-checks its creator's rights.
6. **Refused requests:** a refused request is a **404** identical to "doesn't exist". The one exception is an owner or admin asking for an action that only fits the other state (upload to a trashed document, restore an active one), which gets **409**. They can already see the document, so nothing leaks.
7. **Where trashed documents appear:** in grantees' normal list as a marked stub (name, deleted by, deleted when). Every other request from a grantee gets 404. Owners and admins see trashed documents in a separate **Trash** view, with full access.
8. **The trash countdown:** 7 days counted from deletion. Restoring cancels it, and deleting again starts a new 7 days.
9. **Links while a document is trashed:** they are blocked, not revoked. After a restore, links that haven't expired work again (sharing "exactly as it was"); their clocks kept running in the meantime. Sharing changes and link revocation are refused while trashed (409 for owners and admins).
10. **A link always shows the current version.** TTL options are 15 min, 1 h and 24 h.
11. **A new version must have the same file type** as the document.
12. **Version numbers** are unique and increasing. A failed upload can leave a gap.
13. **There is always at least one admin.** Demoting the last admin is refused (409).
14. **Usernames are case-insensitive.** Filenames are for display only; files on disk are named by server-generated ids.

---

## Known limitations

An honest list of what is incomplete or not handled:

- **Editors can't share with groups from the UI.** `GET /api/groups` is admin-only, so the share dialog shows "No groups yet" for editors. The server does accept group grants from editors at view level.
- **Sessions are kept in memory** (express-session's default store). A server restart signs everyone out, and the app can't run as several copies behind a load balancer without `connect-mongo` or Redis ([ARCHITECTURE §9](ARCHITECTURE.md#9-several-copies-behind-a-load-balancer)).
- **No rate limiting** on login or on the public link endpoints. Brute-forcing a link isn't practical (256-bit tokens), but login is only protected by bcrypt's cost.
- **No CSP `sandbox` header** on link content.
- **Revocation lag:** an open link viewer notices a revocation within up to **15 seconds** (polling). Expiry itself is enforced on time, and the server refuses all requests immediately after revocation.
- **Crash recovery is partial.** Two gaps remain:
  - A crash between moving the file and inserting its version row leaves an orphan file. The janitor removes it after 1 hour.
  - Temp files left in `tmp/` by a crashed process are not swept.

  The `uploading` state and pending version rows from ARCHITECTURE §7 are designed but not built.
- **Search** uses a case-insensitive substring match. It is fast only because it runs inside the user's already-narrowed visible set. Lists are capped at 200 rows, with no pagination.
- **CSRF protection** relies on `SameSite=Lax` cookies and JSON or multipart request bodies. There is no CSRF token.
- **A malicious admin** is not defended against; admins are trusted. There's no malware scanning of uploads.
- **Client tests:** there are no automated UI tests. The client typechecks cleanly but was verified by hand only.
- **Not built:** Docker files (bonus), the audit log, the CSV inspector service and S3-compatible storage (optional extras).

---

## Threat model

See [ARCHITECTURE.md → Threat model](ARCHITECTURE.md#threat-model). In short:
- **Defended:** id guessing and IDOR, privilege escalation through sharing, stale privileges after role or group changes, malicious uploads, path traversal, and share-link brute force or leakage.
- **Partly defended:** login brute force.
- **Accepted:** a recipient forwarding a valid link, copies made while viewing, and the trusted admin.

---

## AI-assisted development

The complete AI conversation is exported to [`ai-history/`](ai-history/). Key decisions, AI output I corrected or rejected, and how I verified the work are recorded in `DECISIONS.md`.
