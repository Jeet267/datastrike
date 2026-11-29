import { useCallback, useEffect, useState } from 'react';
import { api, errMsg, type Doc } from '../api';
import { formatDate, formatSize } from '../format';
import { Empty, ErrorState, Spinner, TypeBadge, useUi } from '../ui';
import { DocDrawer } from '../components/DocDrawer';

export function TrashPage() {
  const { toast, confirm } = useUi();
  const [docs, setDocs] = useState<Doc[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      setDocs(await api.listTrash());
    } catch (e) {
      setError(errMsg(e));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function act(id: string, fn: () => Promise<void>, success: string) {
    setBusy(id);
    try {
      await fn();
      toast(success, 'success');
    } catch (e) {
      toast(errMsg(e));
    } finally {
      setBusy(null);
      void load();
    }
  }

  const openDoc = docs?.find((d) => d._id === openId) ?? null;

  return (
    <section>
      <div className="page-head">
        <div>
          <h1>Trash</h1>
          <p className="muted">Deleted documents are kept for 7 days, then removed permanently.</p>
        </div>
      </div>

      {error ? (
        <ErrorState message={error} onRetry={() => void load()} />
      ) : docs === null ? (
        <Spinner />
      ) : docs.length === 0 ? (
        <Empty title="Trash is empty">Documents you delete will appear here.</Empty>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Name</th>
                <th>Type</th>
                <th className="num">Size</th>
                <th>Deleted</th>
                <th>Removed for good</th>
                <th className="actions-col">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {docs.map((d) => {
                const can = (a: Doc['allowedActions'][number]) => d.allowedActions.includes(a);
                return (
                  <tr key={d._id}>
                    <td data-label="Name">
                      {can('listVersions') ? (
                        <button className="link-btn filename" onClick={() => setOpenId(d._id)}>
                          {d.filename}
                        </button>
                      ) : (
                        <span className="filename">{d.filename}</span>
                      )}
                      {d.ownerName && <div className="muted small">Owner: {d.ownerName}</div>}
                    </td>
                    <td data-label="Type">
                      <TypeBadge type={d.type} />
                    </td>
                    <td data-label="Size" className="num">
                      {formatSize(d.size)}
                    </td>
                    <td data-label="Deleted">
                      {formatDate(d.deletedAt)}
                      <div className="muted small">by {d.deletedByName ?? d.deletedBy ?? '—'}</div>
                    </td>
                    <td data-label="Removed for good">{formatDate(d.purgeAt)}</td>
                    <td className="actions-col">
                      <div className="row-actions">
                        {can('download') && (
                          <button
                            className="btn btn-sm"
                            onClick={() => void api.downloadDoc(d._id, d.filename).catch((e: unknown) => toast(errMsg(e)))}
                          >
                            Download
                          </button>
                        )}
                        {can('restore') && (
                          <button className="btn btn-sm btn-primary" disabled={busy !== null} onClick={() => void act(d._id, () => api.restoreDoc(d._id), `Restored ${d.filename}`)}>
                            Restore
                          </button>
                        )}
                        {can('purge') && (
                          <button
                            className="btn btn-sm btn-danger"
                            disabled={busy !== null}
                            onClick={async () => {
                              const ok = await confirm({
                                title: 'Delete forever?',
                                message: (
                                  <>
                                    <strong>{d.filename}</strong>, all its versions and its links will be permanently deleted. This cannot be undone.
                                  </>
                                ),
                                confirmLabel: 'Delete forever',
                                danger: true,
                              });
                              if (ok) await act(d._id, () => api.purgeDoc(d._id), `Permanently deleted ${d.filename}`);
                            }}
                          >
                            Delete forever
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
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
