import { useCallback, useEffect, useRef, useState } from 'react';
import { api, errMsg, type Doc, type DocType } from '../api';
import { useAuth } from '../auth';
import { formatDate, formatSize } from '../format';
import { Empty, ErrorState, Spinner, TypeBadge, useDebounced, useUi } from '../ui';
import { UploadDialog } from '../components/UploadDialog';
import { DocDrawer } from '../components/DocDrawer';
import { DocActions } from '../components/DocActions';

const TYPES: Array<{ value: DocType | ''; label: string }> = [
  { value: '', label: 'All types' },
  { value: 'pdf', label: 'PDF' },
  { value: 'csv', label: 'CSV' },
  { value: 'txt', label: 'TXT' },
];

export function DocumentsPage() {
  const { me } = useAuth();
  const { toast } = useUi();
  const [q, setQ] = useState('');
  const [type, setType] = useState<DocType | ''>('');
  const debouncedQ = useDebounced(q.trim(), 300);

  const [docs, setDocs] = useState<Doc[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [showUpload, setShowUpload] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const reqSeq = useRef(0);

  const load = useCallback(async () => {
    const seq = ++reqSeq.current;
    setLoading(true);
    setError(null);
    try {
      const list = await api.listDocs({ q: debouncedQ, type });
      if (seq === reqSeq.current) setDocs(list);
    } catch (e) {
      if (seq === reqSeq.current) setError(errMsg(e));
    } finally {
      if (seq === reqSeq.current) setLoading(false);
    }
  }, [debouncedQ, type]);

  useEffect(() => {
    void load();
  }, [load]);

  const canUpload = me?.role === 'admin' || me?.role === 'editor';
  const filtered = debouncedQ !== '' || type !== '';
  const openDoc = docs?.find((d) => d._id === openId) ?? null;

  return (
    <section>
      <div className="page-head">
        <div>
          <h1>Documents</h1>
          <p className="muted">
            {docs && !loading ? `${docs.length} document${docs.length === 1 ? '' : 's'}` : ' '}
          </p>
        </div>
        {canUpload && (
          <button className="btn btn-primary" onClick={() => setShowUpload(true)}>
            Upload document
          </button>
        )}
      </div>

      <div className="toolbar">
        <input
          className="search"
          type="search"
          placeholder="Search by filename…"
          aria-label="Search by filename"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <select aria-label="Filter by type" value={type} onChange={(e) => setType(e.target.value as DocType | '')}>
          {TYPES.map((t) => (
            <option key={t.value} value={t.value}>
              {t.label}
            </option>
          ))}
        </select>
      </div>

      {error ? (
        <ErrorState message={error} onRetry={() => void load()} />
      ) : docs === null ? (
        <Spinner />
      ) : docs.length === 0 ? (
        filtered ? (
          <Empty title="No matching documents">Try a different search or file type.</Empty>
        ) : (
          <Empty title="No documents yet">
            {canUpload ? 'Upload a PDF, CSV or TXT file to get started.' : 'Documents shared with you will appear here.'}
          </Empty>
        )
      ) : (
        <div className={`table-wrap ${loading ? 'is-refreshing' : ''}`}>
          <table className="table">
            <thead>
              <tr>
                <th>Name</th>
                <th>Owner</th>
                <th>Type</th>
                <th className="num">Size</th>
                <th>Updated</th>
                <th className="actions-col">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {docs.map((d) =>
                d.state === 'trashed' && !d.allowedActions.includes('view') ? (
                  <tr key={d._id} className="row-trashed">
                    <td data-label="Name">
                      <span className="filename">{d.filename}</span>
                      <div className="small">
                        Deleted by {d.deletedByName ?? d.deletedBy ?? 'someone'} on {formatDate(d.deletedAt)}
                      </div>
                    </td>
                    <td data-label="Owner">{d.ownerName ?? '—'}</td>
                    <td data-label="Type">
                      <TypeBadge type={d.type} />
                    </td>
                    <td data-label="Size" className="num">
                      {d.size ? formatSize(d.size) : '—'}
                    </td>
                    <td data-label="Updated">{formatDate(d.updatedAt)}</td>
                    <td className="actions-col">
                      <span className="badge badge-muted">In trash</span>
                    </td>
                  </tr>
                ) : (
                  <tr key={d._id} className={d.state === 'trashed' ? 'row-trashed' : ''}>
                    <td data-label="Name">
                      <button className="link-btn filename" onClick={() => setOpenId(d._id)} title="Open details">
                        {d.filename}
                      </button>
                      {d.state === 'trashed' && (
                        <div className="small">
                          In trash · deleted by {d.deletedByName ?? d.deletedBy ?? 'someone'} on {formatDate(d.deletedAt)}
                        </div>
                      )}
                    </td>
                    <td data-label="Owner">{d.ownerName ?? '—'}</td>
                    <td data-label="Type">
                      <TypeBadge type={d.type} />
                    </td>
                    <td data-label="Size" className="num">
                      {formatSize(d.size)}
                    </td>
                    <td data-label="Updated">{formatDate(d.updatedAt)}</td>
                    <td className="actions-col">
                      <DocActions doc={d} onOpen={() => setOpenId(d._id)} onChanged={() => void load()} />
                    </td>
                  </tr>
                ),
              )}
            </tbody>
          </table>
        </div>
      )}

      {showUpload && (
        <UploadDialog
          onClose={() => setShowUpload(false)}
          onUploaded={(name) => {
            setShowUpload(false);
            toast(`Uploaded ${name}`, 'success');
            void load();
          }}
        />
      )}

      {openDoc && (
        <DocDrawer
          doc={openDoc}
          onClose={() => setOpenId(null)}
          onChanged={() => void load()}
          onGone={() => {
            setOpenId(null);
            void load();
          }}
        />
      )}
    </section>
  );
}
