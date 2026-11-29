// Typed wrapper around the server API. The client makes NO access decisions:
// it only reflects `allowedActions` and the server's responses.

export type Role = 'admin' | 'editor' | 'viewer';
export type DocType = 'pdf' | 'csv' | 'txt';
export type DocState = 'active' | 'trashed';
export type Level = 'view' | 'edit';
export type Ttl = '15m' | '1h' | '24h';

export type Action =
  | 'view'
  | 'download'
  | 'listVersions'
  | 'downloadVersion'
  | 'uploadVersion'
  | 'share'
  | 'unshare'
  | 'delete'
  | 'restore'
  | 'purge'
  | 'createLink'
  | 'listLinks'
  | 'revokeLink'
  | 'seeTrashStub';

export interface Me {
  _id: string;
  username: string;
  displayName: string;
  role: Role;
}

export interface Grant {
  principalType: 'user' | 'group';
  principalId: string;
  principalName?: string;
  level: Level;
}

export interface Doc {
  _id: string;
  filename: string;
  type: DocType;
  size: number;
  ownerId: string;
  ownerName?: string;
  createdAt: string;
  updatedAt: string;
  state: DocState;
  deletedBy?: string;
  deletedByName?: string;
  deletedAt?: string;
  purgeAt?: string;
  grants?: Grant[];
  allowedActions: Action[];
}

export interface Version {
  number: number;
  size: number;
  uploadedBy: string;
  uploadedByName?: string;
  createdAt: string;
}

export interface ShareLink {
  _id: string;
  createdAt: string;
  expiresAt: string;
  createdBy?: string;
  createdByName?: string;
}

export interface CreatedLink {
  url: string;
  expiresAt: string;
}

export interface PublicLinkMeta {
  filename: string;
  type: DocType;
  size: number;
  expiresInSeconds: number;
}

export interface User {
  _id: string;
  username: string;
  displayName: string;
  role: Role;
  groupIds?: string[];
}

export interface Group {
  _id: string;
  name: string;
  memberIds?: string[];
}

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

// ---- 401 hook: AuthProvider registers a handler that redirects to /login ----
let onUnauthorized: (() => void) | null = null;
export function setUnauthorizedHandler(fn: (() => void) | null): void {
  onUnauthorized = fn;
}

// ---- Response normalisation ----
// The server is being built in parallel. These helpers accept both `{_id}` and `{id}`
// and both bare arrays and `{key: [...]}` envelopes, so small shape drift doesn't break the UI.
type Json = Record<string, unknown>;

function isObj(v: unknown): v is Json {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function withId<T>(v: unknown): T {
  if (isObj(v) && v._id === undefined && v.id !== undefined) return { ...v, _id: v.id } as T;
  return v as T;
}

function asList<T>(raw: unknown): T[] {
  let arr: unknown[] = [];
  if (Array.isArray(raw)) arr = raw;
  else if (isObj(raw)) {
    const found = Object.values(raw).find(Array.isArray);
    if (found) arr = found;
  }
  return arr.map((x) => withId<T>(x));
}

function asOne<T>(raw: unknown, ...keys: string[]): T {
  if (isObj(raw)) {
    for (const k of keys) {
      const inner = raw[k];
      if (isObj(inner)) return withId<T>(inner);
    }
  }
  return withId<T>(raw);
}

// ---- Core request ----
interface ReqOpts {
  method?: string;
  body?: unknown;
  /** Don't trigger the global 401 redirect (login, /me probe, public link routes). */
  noAuthRedirect?: boolean;
}

async function errorMessage(res: Response): Promise<string> {
  try {
    const data: unknown = await res.json();
    if (isObj(data) && typeof data.error === 'string') return data.error;
  } catch {
    /* not JSON */
  }
  if (res.status === 404) return 'Not found.';
  if (res.status === 410) return 'This link has expired or is no longer available.';
  if (res.status === 413) return 'File is too large (max 5 MB).';
  return `Request failed (${res.status}).`;
}

async function raw(path: string, opts: ReqOpts = {}): Promise<Response> {
  const init: RequestInit = { method: opts.method ?? 'GET', credentials: 'include', headers: {} };
  if (opts.body instanceof FormData) {
    init.body = opts.body;
  } else if (opts.body !== undefined) {
    init.body = JSON.stringify(opts.body);
    (init.headers as Record<string, string>)['Content-Type'] = 'application/json';
  }

  let res: Response;
  try {
    res = await fetch(path, init);
  } catch {
    throw new ApiError(0, 'Cannot reach the server. Check your connection and try again.');
  }

  if (!res.ok) {
    const message = await errorMessage(res);
    if (res.status === 401 && !opts.noAuthRedirect) onUnauthorized?.();
    throw new ApiError(res.status, message);
  }
  return res;
}

async function json(path: string, opts: ReqOpts = {}): Promise<unknown> {
  const res = await raw(path, opts);
  if (res.status === 204) return null;
  const text = await res.text();
  return text ? (JSON.parse(text) as unknown) : null;
}

function filenameFrom(res: Response, fallback: string): string {
  const cd = res.headers.get('Content-Disposition') ?? '';
  const star = /filename\*=UTF-8''([^;]+)/i.exec(cd);
  if (star?.[1]) {
    try {
      return decodeURIComponent(star[1]);
    } catch {
      /* fall through */
    }
  }
  const plain = /filename="?([^";]+)"?/i.exec(cd);
  return plain?.[1] ?? fallback;
}

/** Fetch a file and hand it to the browser as a download. Errors surface as ApiError (toast), not a JSON page. */
async function download(path: string, fallbackName: string): Promise<void> {
  const res = await raw(path);
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filenameFrom(res, fallbackName);
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

function fileForm(file: File): FormData {
  const fd = new FormData();
  fd.append('file', file);
  return fd;
}

const enc = encodeURIComponent;

export const api = {
  // Auth
  async login(username: string, password: string): Promise<Me> {
    return asOne<Me>(await json('/api/login', { method: 'POST', body: { username, password }, noAuthRedirect: true }), 'user');
  },
  async logout(): Promise<void> {
    await json('/api/logout', { method: 'POST', noAuthRedirect: true });
  },
  /** Returns null when not signed in (401). */
  async me(): Promise<Me | null> {
    try {
      return asOne<Me>(await json('/api/me', { noAuthRedirect: true }), 'user');
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) return null;
      throw e;
    }
  },

  // Documents
  async listDocs(params: { q?: string; type?: DocType | '' } = {}): Promise<Doc[]> {
    const qs = new URLSearchParams();
    if (params.q) qs.set('q', params.q);
    if (params.type) qs.set('type', params.type);
    const s = qs.toString();
    return asList<Doc>(await json(`/api/docs${s ? `?${s}` : ''}`));
  },
  async getDoc(id: string): Promise<Doc> {
    return asOne<Doc>(await json(`/api/docs/${enc(id)}`), 'doc', 'document');
  },
  async uploadDoc(file: File): Promise<Doc> {
    return asOne<Doc>(await json('/api/docs', { method: 'POST', body: fileForm(file) }), 'doc', 'document');
  },
  downloadDoc(id: string, filename: string): Promise<void> {
    return download(`/api/docs/${enc(id)}/download`, filename);
  },
  async deleteDoc(id: string): Promise<void> {
    await json(`/api/docs/${enc(id)}`, { method: 'DELETE' });
  },
  async restoreDoc(id: string): Promise<void> {
    await json(`/api/docs/${enc(id)}/restore`, { method: 'POST' });
  },
  async purgeDoc(id: string): Promise<void> {
    await json(`/api/docs/${enc(id)}/purge`, { method: 'DELETE' });
  },
  async listTrash(): Promise<Doc[]> {
    return asList<Doc>(await json('/api/trash'));
  },

  // Versions
  async listVersions(id: string): Promise<Version[]> {
    return asList<Version>(await json(`/api/docs/${enc(id)}/versions`));
  },
  downloadVersion(id: string, n: number, filename: string): Promise<void> {
    return download(`/api/docs/${enc(id)}/versions/${n}/download`, filename);
  },
  async uploadVersion(id: string, file: File): Promise<void> {
    await json(`/api/docs/${enc(id)}/versions`, { method: 'POST', body: fileForm(file) });
  },

  // Sharing
  async addGrant(id: string, grant: { principalType: 'user' | 'group'; principalId: string; level: Level }): Promise<void> {
    await json(`/api/docs/${enc(id)}/grants`, { method: 'POST', body: grant });
  },
  async removeGrant(id: string, principalId: string): Promise<void> {
    await json(`/api/docs/${enc(id)}/grants/${enc(principalId)}`, { method: 'DELETE' });
  },

  // Links
  async createLink(id: string, ttl: Ttl): Promise<CreatedLink> {
    return asOne<CreatedLink>(await json(`/api/docs/${enc(id)}/links`, { method: 'POST', body: { ttl } }), 'link');
  },
  async listLinks(id: string): Promise<ShareLink[]> {
    return asList<ShareLink>(await json(`/api/docs/${enc(id)}/links`));
  },
  async revokeLink(id: string, linkId: string): Promise<void> {
    await json(`/api/docs/${enc(id)}/links/${enc(linkId)}`, { method: 'DELETE' });
  },

  // Public (no session)
  async publicLink(token: string): Promise<PublicLinkMeta> {
    return asOne<PublicLinkMeta>(await json(`/api/public/links/${enc(token)}`, { noAuthRedirect: true }), 'link');
  },
  async publicContent(token: string): Promise<Blob> {
    const res = await raw(`/api/public/links/${enc(token)}/content`, { noAuthRedirect: true });
    return res.blob();
  },

  // Users & groups
  async listUsers(): Promise<User[]> {
    return asList<User>(await json('/api/users'));
  },
  async setRole(userId: string, role: Role): Promise<void> {
    await json(`/api/users/${enc(userId)}/role`, { method: 'PATCH', body: { role } });
  },
  async listGroups(): Promise<Group[]> {
    return asList<Group>(await json('/api/groups'));
  },
  async createGroup(name: string): Promise<void> {
    await json('/api/groups', { method: 'POST', body: { name } });
  },
  async deleteGroup(id: string): Promise<void> {
    await json(`/api/groups/${enc(id)}`, { method: 'DELETE' });
  },
  async addMember(groupId: string, userId: string): Promise<void> {
    await json(`/api/groups/${enc(groupId)}/members`, { method: 'POST', body: { userId } });
  },
  async removeMember(groupId: string, userId: string): Promise<void> {
    await json(`/api/groups/${enc(groupId)}/members/${enc(userId)}`, { method: 'DELETE' });
  },
};

export function errMsg(e: unknown): string {
  if (e instanceof ApiError) return e.message;
  if (e instanceof Error) return e.message;
  return 'Something went wrong.';
}
