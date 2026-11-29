import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { ApiError, api, errMsg, type Action, type Doc, type Grant, type Group, type Level, type ShareLink, type Ttl, type User, type Version } from '../api';
import { useAuth } from '../auth';
import { formatDate, formatSize, precheckFile } from '../format';
import { Drawer, Empty, ErrorState, Spinner, TypeBadge, useUi } from '../ui';
import { FilePicker } from './FilePicker';

type Tab = 'versions' | 'sharing' | 'links';

interface Props {
  doc: Doc;
  onClose: () => void;
  /** Something changed (new version, grants…): refresh the list. */
  onChanged: () => void;
  /** Access was lost (404): close and refresh. */
  onGone: () => void;
}

export function DocDrawer({ doc, onClose, onChanged, onGone }: Props) {
  const { toast } = useUi();
  const can = useCallback((a: Action) => doc.allowedActions.includes(a), [doc.allowedActions]);

  const tabs = useMemo(() => {
    const t: Array<{ key: Tab; label: string }> = [];
    if (can('listVersions')) t.push({ key: 'versions', label: 'Versions' });
    if (can('share')) t.push({ key: 'sharing', label: 'Sharing' });
    if (can('listLinks') || can('createLink')) t.push({ key: 'links', label: 'Links' });
    return t;
  }, [can]);

  const [tab, setTab] = useState<Tab | undefined>(tabs[0]?.key);
  const active = tabs.some((t) => t.key === tab) ? tab : tabs[0]?.key;

  /** Shared error handler: 404 means our access disappeared (role/group change, deletion). */
  const handleError = useCallback(
    (e: unknown) => {
      if (e instanceof ApiError && e.status === 404) {
        toast('This document is no longer available to you.');
        onGone();
        return;
      }
      toast(errMsg(e));
    },
    [toast, onGone],
  );

  return (
    <Drawer
      title={doc.filename}
      onClose={onClose}
      subtitle={
        <>
          <TypeBadge type={doc.type} /> {formatSize(doc.size)} · {doc.ownerName ? `Owner: ${doc.ownerName} · ` : ''}Updated {formatDate(doc.updatedAt)}
          {doc.state === 'trashed' && <span className="badge badge-muted"> In trash</span>}
        </>
      }
    >
      {tabs.length > 1 && (
        <div className="tabs" role="tablist">
          {tabs.map((t) => (
            <button key={t.key} role="tab" aria-selected={active === t.key} className={`tab ${active === t.key ? 'is-active' : ''}`} onClick={() => setTab(t.key)}>
              {t.label}
            </button>
          ))}
        </div>
      )}
      {tabs.length === 0 && <Empty title="Nothing to manage">You can download this document from the list.</Empty>}
      {active === 'versions' && <VersionsPanel doc={doc} can={can} onChanged={onChanged} onError={handleError} />}
      {active === 'sharing' && <SharePanel doc={doc} can={can} onError={handleError} />}
      {active === 'links' && <LinksPanel doc={doc} can={can} onError={handleError} />}
    </Drawer>
  );
}

interface PanelProps {
  doc: Doc;
  can: (a: Action) => boolean;
  onError: (e: unknown) => void;
}

// ---------------------------------------------------------------- Versions

function VersionsPanel({ doc, can, onChanged, onError }: PanelProps & { onChanged: () => void }) {
  const { toast } = useUi();
  const [versions, setVersions] = useState<Version[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [downloading, setDownloading] = useState<number | null>(null);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      const v = await api.listVersions(doc._id);
      setVersions([...v].sort((a, b) => b.number - a.number));
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) onError(e);
      else setLoadError(errMsg(e));
    }
  }, [doc._id, onError]);

  useEffect(() => {
    void load();
  }, [load]);

  async function upload(e: FormEvent) {
    e.preventDefault();
    if (!file) return;
    const pre = precheckFile(file, doc.type);
    if (pre) {
      setFileError(pre);
      return;
    }
    setUploading(true);
    setFileError(null);
    try {
      await api.uploadVersion(doc._id, file);
      toast(`Uploaded a new version of ${doc.filename}`, 'success');
      setFile(null);
      onChanged();
      await load();
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) onError(err);
      else setFileError(errMsg(err));
    } finally {
      setUploading(false);
    }
  }

  const latest = versions?.[0]?.number;
  const canDownloadOld = can('downloadVersion');

  return (
    <div className="panel">
      {can('uploadVersion') && doc.state === 'active' && (
        <form className="card" onSubmit={upload}>
          <h3>Upload a new version</h3>
          <p className="muted small">Earlier versions are kept. The file must be a {doc.type.toUpperCase()}.</p>
          <FilePicker
            file={file}
            mustBeType={doc.type}
            disabled={uploading}
            onChange={(f, err) => {
              setFile(f);
              setFileError(err);
            }}
          />
          {fileError && (
            <div className="alert alert-error" role="alert">
              {fileError}
            </div>
          )}
          <div className="card-actions">
            <button className="btn btn-primary btn-sm" disabled={!file || uploading || precheckFile(file, doc.type) !== null}>
              {uploading ? 'Uploading…' : 'Upload version'}
            </button>
          </div>
        </form>
      )}

      <h3>Version history</h3>
      {loadError ? (
        <ErrorState message={loadError} onRetry={() => void load()} />
      ) : versions === null ? (
        <Spinner />
      ) : versions.length === 0 ? (
        <Empty title="No versions" />
      ) : (
        <ul className="list">
          {versions.map((v) => (
            <li key={v.number} className="list-item">
              <div className="list-main">
                <div>
                  <strong>Version {v.number}</strong> {v.number === latest && <span className="badge badge-accent">Current</span>}
                </div>
                <div className="muted small">
                  {v.uploadedByName ?? v.uploadedBy} · {formatDate(v.createdAt)} · {formatSize(v.size)}
                </div>
              </div>
              {canDownloadOld && (
                <button
                  className="btn btn-sm"
                  disabled={downloading !== null}
                  onClick={async () => {
                    setDownloading(v.number);
                    try {
                      await api.downloadVersion(doc._id, v.number, doc.filename);
                    } catch (e) {
                      onError(e);
                    } finally {
                      setDownloading(null);
                    }
                  }}
                >
                  {downloading === v.number ? 'Downloading…' : 'Download'}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- Sharing

function SharePanel({ doc, can, onError }: PanelProps) {
  const { me } = useAuth();
  const { toast } = useUi();
  const [grants, setGrants] = useState<Grant[] | null>(null);
  const [users, setUsers] = useState<User[]>([]);
  const [groups, setGroups] = useState<Group[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [principalType, setPrincipalType] = useState<'user' | 'group'>('user');
  const [principalId, setPrincipalId] = useState('');
  const [level, setLevel] = useState<Level>('view');
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      const [d, u, g] = await Promise.all([
        api.getDoc(doc._id),
        api.listUsers().catch(() => [] as User[]),
        api.listGroups().catch(() => [] as Group[]),
      ]);
      setGrants(d.grants ?? []);
      setUsers(u);
      setGroups(g);
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) onError(e);
      else setLoadError(errMsg(e));
    }
  }, [doc._id, onError]);

  useEffect(() => {
    void load();
  }, [load]);

  // UX hint only — the server enforces both caps when the grant is made AND when it is used.
  const isEditorSharer = me?.role === 'editor';
  const target = principalType === 'user' ? users.find((u) => u._id === principalId) : undefined;
  const editDisabledReason = isEditorSharer
    ? 'Editors can only give view access.'
    : target?.role === 'viewer'
      ? 'Viewers can only be given view access.'
      : null;
  const effectiveLevel: Level = editDisabledReason ? 'view' : level;

  const nameOf = (g: Grant): string => {
    if (g.principalName) return g.principalName;
    if (g.principalType === 'group') return groups.find((x) => x._id === g.principalId)?.name ?? 'Unknown group';
    const u = users.find((x) => x._id === g.principalId);
    return u ? u.displayName : 'Unknown user';
  };

  const grantedIds = new Set((grants ?? []).map((g) => g.principalId));
  const userOptions = users.filter((u) => u._id !== doc.ownerId);
  const options = principalType === 'user' ? userOptions.map((u) => ({ id: u._id, label: `${u.displayName} (${u.role})` })) : groups.map((g) => ({ id: g._id, label: g.name }));

  async function add(e: FormEvent) {
    e.preventDefault();
    if (!principalId) {
      setFormError(`Choose a ${principalType} to share with.`);
      return;
    }
    setBusy(true);
    setFormError(null);
    try {
      await api.addGrant(doc._id, { principalType, principalId, level: effectiveLevel });
      toast(grantedIds.has(principalId) ? 'Access updated' : 'Shared', 'success');
      setPrincipalId('');
      setLevel('view');
      await load();
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) onError(err);
      else setFormError(errMsg(err));
    } finally {
      setBusy(false);
    }
  }

  async function remove(g: Grant) {
    try {
      await api.removeGrant(doc._id, g.principalId);
      toast(`Removed access for ${nameOf(g)}`, 'success');
      await load();
    } catch (e) {
      onError(e);
    }
  }

  if (loadError) return <ErrorState message={loadError} onRetry={() => void load()} />;
  if (grants === null) return <Spinner />;

  return (
    <div className="panel">
      {doc.state === 'active' ? (
        <form className="card" onSubmit={add}>
          <h3>Share with</h3>
          <div className="segmented" role="radiogroup" aria-label="Share with a user or group">
            {(['user', 'group'] as const).map((t) => (
              <button
                type="button"
                key={t}
                role="radio"
                aria-checked={principalType === t}
                className={principalType === t ? 'is-active' : ''}
                onClick={() => {
                  setPrincipalType(t);
                  setPrincipalId('');
                  setFormError(null);
                }}
              >
                {t === 'user' ? 'Person' : 'Group'}
              </button>
            ))}
          </div>
          <div className="form-row">
            <select aria-label={principalType === 'user' ? 'Person' : 'Group'} value={principalId} onChange={(e) => setPrincipalId(e.target.value)}>
              <option value="">{principalType === 'user' ? 'Choose a person…' : 'Choose a group…'}</option>
              {options.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.label}
                  {grantedIds.has(o.id) ? ' — already shared' : ''}
                </option>
              ))}
            </select>
            <select aria-label="Access level" value={effectiveLevel} onChange={(e) => setLevel(e.target.value as Level)}>
              <option value="view">Can view</option>
              <option value="edit" disabled={editDisabledReason !== null}>
                Can edit
              </option>
            </select>
            <button className="btn btn-primary btn-sm" disabled={busy}>
              {busy ? 'Sharing…' : 'Share'}
            </button>
          </div>
          {editDisabledReason && <p className="muted small">{editDisabledReason}</p>}
          {principalType === 'group' && !isEditorSharer && level === 'edit' && (
            <p className="muted small">Viewers in the group will still only be able to view.</p>
          )}
          {options.length === 0 && <p className="muted small">{principalType === 'user' ? 'No people available.' : 'No groups yet. An admin can create groups.'}</p>}
          {formError && (
            <div className="alert alert-error" role="alert">
              {formError}
            </div>
          )}
        </form>
      ) : (
        <div className="alert alert-info">Sharing can't be changed while the document is in the trash. Restore it first.</div>
      )}

      <h3>Who has access</h3>
      {grants.length === 0 ? (
        <Empty title="Not shared yet">Only the owner{me?.role === 'admin' ? ' and admins' : ''} can see this document.</Empty>
      ) : (
        <ul className="list">
          {grants.map((g) => (
            <li key={g.principalId} className="list-item">
              <div className="list-main">
                <div>
                  <strong>{nameOf(g)}</strong> {g.principalType === 'group' && <span className="badge badge-muted">Group</span>}
                </div>
                <div className="muted small">{g.level === 'edit' ? 'Can edit' : 'Can view'}</div>
              </div>
              {can('unshare') && doc.state === 'active' && (
                <button className="btn btn-sm btn-danger-ghost" onClick={() => void remove(g)}>
                  Remove
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- Links

const TTLS: Array<{ value: Ttl; label: string }> = [
  { value: '15m', label: '15 minutes' },
  { value: '1h', label: '1 hour' },
  { value: '24h', label: '24 hours' },
];

function absoluteUrl(url: string): string {
  return url.startsWith('/') ? `${window.location.origin}${url}` : url;
}

function LinksPanel({ doc, can, onError }: PanelProps) {
  const { toast, confirm } = useUi();
  const [links, setLinks] = useState<ShareLink[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [ttl, setTtl] = useState<Ttl>('1h');
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<{ url: string; expiresAt: string } | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const load = useCallback(async () => {
    if (!can('listLinks')) {
      setLinks([]);
      return;
    }
    setLoadError(null);
    try {
      setLinks(await api.listLinks(doc._id));
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) onError(e);
      else setLoadError(errMsg(e));
    }
  }, [doc._id, can, onError]);

  useEffect(() => {
    void load();
  }, [load]);

  // Tick so "expires in" labels stay current and expired links drop off.
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(t);
  }, []);

  async function create() {
    setCreating(true);
    try {
      const l = await api.createLink(doc._id, ttl);
      setCreated({ url: absoluteUrl(l.url), expiresAt: l.expiresAt });
      await load();
    } catch (e) {
      onError(e);
    } finally {
      setCreating(false);
    }
  }

  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      toast('Link copied', 'success');
    } catch {
      toast('Could not copy automatically. Select the link and copy it manually.');
    }
  }

  async function revoke(l: ShareLink) {
    const ok = await confirm({
      title: 'Revoke link?',
      message: 'Anyone using this link will lose access within a few seconds.',
      confirmLabel: 'Revoke',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.revokeLink(doc._id, l._id);
      toast('Link revoked', 'success');
      await load();
    } catch (e) {
      onError(e);
    }
  }

  const activeLinks = (links ?? []).filter((l) => new Date(l.expiresAt).getTime() > now);

  return (
    <div className="panel">
      {can('createLink') && doc.state === 'active' && (
        <div className="card">
          <h3>Create a view-only link</h3>
          <p className="muted small">
            Anyone with the link can view the current version without signing in, until it expires. They cannot edit, share or browse other documents.
            Viewers can still take screenshots or save what they see.
          </p>
          <div className="form-row">
            <select aria-label="Link duration" value={ttl} onChange={(e) => setTtl(e.target.value as Ttl)}>
              {TTLS.map((t) => (
                <option key={t.value} value={t.value}>
                  Expires after {t.label}
                </option>
              ))}
            </select>
            <button className="btn btn-primary btn-sm" disabled={creating} onClick={() => void create()}>
              {creating ? 'Creating…' : 'Create link'}
            </button>
          </div>
          {created && (
            <div className="created-link">
              <div className="small">This link is shown only once. Copy it now.</div>
              <div className="form-row">
                <input readOnly value={created.url} onFocus={(e) => e.target.select()} aria-label="New link" />
                <button className="btn btn-sm" onClick={() => void copy(created.url)}>
                  Copy
                </button>
              </div>
              <div className="muted small">Expires {formatDate(created.expiresAt)}</div>
            </div>
          )}
        </div>
      )}
      {doc.state !== 'active' && <div className="alert alert-info">Links don't work while the document is in the trash.</div>}

      <h3>Active links</h3>
      {loadError ? (
        <ErrorState message={loadError} onRetry={() => void load()} />
      ) : links === null ? (
        <Spinner />
      ) : activeLinks.length === 0 ? (
        <Empty title="No active links" />
      ) : (
        <ul className="list">
          {activeLinks.map((l) => (
            <li key={l._id} className="list-item">
              <div className="list-main">
                <div>
                  <strong>Expires {formatDate(l.expiresAt)}</strong> <span className="muted small">({relative(new Date(l.expiresAt).getTime() - now)})</span>
                </div>
                <div className="muted small">
                  Created {formatDate(l.createdAt)}
                  {l.createdByName || l.createdBy ? ` by ${l.createdByName ?? l.createdBy}` : ''}
                </div>
              </div>
              {can('revokeLink') && (
                <button className="btn btn-sm btn-danger-ghost" onClick={() => void revoke(l)}>
                  Revoke
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function relative(ms: number): string {
  const m = Math.round(ms / 60000);
  if (m < 1) return 'less than a minute left';
  if (m < 60) return `${m} min left`;
  const h = Math.floor(m / 60);
  return `${h} h ${m % 60} min left`;
}
