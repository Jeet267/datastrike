import { useState } from 'react';
import { api, errMsg, type Doc } from '../api';
import { useUi } from '../ui';

/** Row actions. Every button is driven by the server's `allowedActions`; nothing is inferred from role. */
export function DocActions({ doc, onOpen, onChanged }: { doc: Doc; onOpen: () => void; onChanged: () => void }) {
  const { toast, confirm } = useUi();
  const [busy, setBusy] = useState<string | null>(null);
  const can = (a: Doc['allowedActions'][number]) => doc.allowedActions.includes(a);

  async function run(key: string, fn: () => Promise<void>, success?: string) {
    setBusy(key);
    try {
      await fn();
      if (success) toast(success, 'success');
      onChanged();
    } catch (e) {
      toast(errMsg(e));
      // A 404 means access changed under us — refresh so the row disappears.
      onChanged();
    } finally {
      setBusy(null);
    }
  }

  const hasDetails = can('listVersions') || can('share') || can('listLinks');

  return (
    <div className="row-actions">
      {can('download') && (
        <button
          className="btn btn-sm"
          disabled={busy !== null}
          onClick={async () => {
            setBusy('dl');
            try {
              await api.downloadDoc(doc._id, doc.filename);
            } catch (e) {
              toast(errMsg(e));
            } finally {
              setBusy(null);
            }
          }}
        >
          {busy === 'dl' ? 'Downloading…' : 'Download'}
        </button>
      )}
      {hasDetails && (
        <button className="btn btn-sm" onClick={onOpen}>
          {can('share') ? 'Manage' : 'Versions'}
        </button>
      )}
      {doc.state === 'active' && can('delete') && (
        <button
          className="btn btn-sm btn-danger-ghost"
          disabled={busy !== null}
          onClick={async () => {
            const ok = await confirm({
              title: 'Move to trash?',
              message: (
                <>
                  <strong>{doc.filename}</strong> will be moved to the trash. People it is shared with will see that it was deleted.
                  It can be restored for 7 days.
                </>
              ),
              confirmLabel: 'Move to trash',
              danger: true,
            });
            if (ok) await run('del', () => api.deleteDoc(doc._id), `Moved ${doc.filename} to trash`);
          }}
        >
          Delete
        </button>
      )}
      {doc.state === 'trashed' && can('restore') && (
        <button className="btn btn-sm" disabled={busy !== null} onClick={() => void run('restore', () => api.restoreDoc(doc._id), `Restored ${doc.filename}`)}>
          Restore
        </button>
      )}
    </div>
  );
}
