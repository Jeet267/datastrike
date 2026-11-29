import { useState, type FormEvent } from 'react';
import { api, errMsg } from '../api';
import { Modal } from '../ui';
import { FilePicker } from './FilePicker';

export function UploadDialog({ onClose, onUploaded }: { onClose: () => void; onUploaded: (filename: string) => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [checkError, setCheckError] = useState<string | null>(null);
  const [serverError, setServerError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!file || checkError) return;
    setBusy(true);
    setServerError(null);
    try {
      await api.uploadDoc(file);
      onUploaded(file.name);
    } catch (err) {
      // The server is the authority (e.g. content doesn't match the extension): show its message.
      setServerError(errMsg(err));
    } finally {
      setBusy(false);
    }
  }

  const error = checkError ?? serverError;

  return (
    <Modal title="Upload document" onClose={busy ? () => undefined : onClose}>
      <form onSubmit={submit}>
        <div className="modal-body">
          <FilePicker
            file={file}
            disabled={busy}
            onChange={(f, err) => {
              setFile(f);
              setCheckError(err);
              setServerError(null);
            }}
          />
          {error && (
            <div className="alert alert-error" role="alert">
              {error}
            </div>
          )}
        </div>
        <div className="modal-actions">
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button className="btn btn-primary" disabled={busy || !file || checkError !== null}>
            {busy ? 'Uploading…' : 'Upload'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
