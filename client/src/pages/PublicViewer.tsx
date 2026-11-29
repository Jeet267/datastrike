import { useCallback, useEffect, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { ApiError, api, errMsg, type PublicLinkMeta } from '../api';
import { formatCountdown, formatSize, parseCsv } from '../format';

const POLL_MS = 15_000;
const MAX_CSV_ROWS = 2000;

type Content = { kind: 'text'; text: string } | { kind: 'csv'; rows: string[][] } | { kind: 'pdf'; url: string };

/**
 * Session-less viewer for /s/:token. No app shell, no navigation, no download button.
 * The server decides validity on every request; this page only mirrors it:
 *  - a local countdown from server-computed `expiresInSeconds` (immune to client clock skew),
 *  - a poll every 15 s to catch early revocation,
 *  - on expiry or any 410/404 the content is removed from the DOM and the blob URL revoked.
 */
export function PublicViewer() {
  const { token = '' } = useParams();
  const [meta, setMeta] = useState<PublicLinkMeta | null>(null);
  const [content, setContent] = useState<Content | null>(null);
  const [expired, setExpired] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [remaining, setRemaining] = useState<number | null>(null);
  const deadline = useRef<number | null>(null); // performance.now() based
  const blobUrl = useRef<string | null>(null);
  const expiredRef = useRef(false);

  const expire = useCallback(() => {
    if (expiredRef.current) return;
    expiredRef.current = true;
    setExpired(true);
    setContent(null);
    setMeta(null);
    if (blobUrl.current) {
      URL.revokeObjectURL(blobUrl.current);
      blobUrl.current = null;
    }
  }, []);

  const isGone = (e: unknown) => e instanceof ApiError && (e.status === 410 || e.status === 404);

  const setDeadline = (secs: number) => {
    deadline.current = performance.now() + secs * 1000;
    setRemaining(secs);
    if (secs <= 0) expire();
  };

  const load = useCallback(async () => {
    setError(null);
    try {
      const m = await api.publicLink(token);
      if (expiredRef.current) return;
      setMeta(m);
      setDeadline(m.expiresInSeconds);
      const blob = await api.publicContent(token);
      if (expiredRef.current) return;
      if (m.type === 'pdf') {
        const url = URL.createObjectURL(new Blob([blob], { type: 'application/pdf' }));
        blobUrl.current = url;
        setContent({ kind: 'pdf', url });
      } else {
        const text = await blob.text();
        if (expiredRef.current) return;
        setContent(m.type === 'csv' ? { kind: 'csv', rows: parseCsv(text) } : { kind: 'text', text });
      }
    } catch (e) {
      if (isGone(e)) expire();
      else setError(errMsg(e));
    }
  }, [token, expire]);

  useEffect(() => {
    void load();
    return () => {
      if (blobUrl.current) URL.revokeObjectURL(blobUrl.current);
    };
  }, [load]);

  // Countdown tick.
  useEffect(() => {
    if (expired) return;
    const t = setInterval(() => {
      if (deadline.current === null) return;
      const secs = (deadline.current - performance.now()) / 1000;
      setRemaining(secs);
      if (secs <= 0) expire();
    }, 1000);
    return () => clearInterval(t);
  }, [expired, expire]);

  // Poll for early revocation; also re-syncs the countdown with the server.
  useEffect(() => {
    if (expired) return;
    const t = setInterval(async () => {
      try {
        const m = await api.publicLink(token);
        if (!expiredRef.current) {
          deadline.current = performance.now() + m.expiresInSeconds * 1000;
          if (m.expiresInSeconds <= 0) expire();
        }
      } catch (e) {
        if (isGone(e)) expire();
        // Network blips: keep showing; the local countdown still enforces the deadline.
      }
    }, POLL_MS);
    return () => clearInterval(t);
  }, [expired, token, expire]);

  if (expired) {
    return (
      <div className="public">
        <div className="public-expired" role="alert">
          <div className="expired-icon" aria-hidden>
            ⏱
          </div>
          <h1>This link has expired</h1>
          <p className="muted">The document is no longer available through this link. Ask the person who shared it for a new one.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="public">
      <header className="public-bar">
        <div className="public-title">
          <span className="brand-mark" aria-hidden>
            DS
          </span>
          <div>
            <strong>{meta?.filename ?? 'Shared document'}</strong>
            {meta && (
              <div className="muted small">
                {meta.type.toUpperCase()} · {formatSize(meta.size)} · view only
              </div>
            )}
          </div>
        </div>
        {remaining !== null && (
          <div className={`countdown ${remaining < 60 ? 'is-urgent' : ''}`} aria-live="off">
            <span className="muted small">Expires in</span> <strong>{formatCountdown(remaining)}</strong>
          </div>
        )}
      </header>

      <main className="public-body">
        {error ? (
          <div className="state state-error">
            <strong>Couldn't load this document.</strong>
            <span>{error}</span>
            <button className="btn btn-sm" onClick={() => void load()}>
              Try again
            </button>
          </div>
        ) : !content ? (
          <div className="state state-loading">
            <span className="spinner" aria-hidden />
            <span>Loading document…</span>
          </div>
        ) : content.kind === 'pdf' ? (
          <iframe className="pdf-frame" src={content.url} title={meta?.filename ?? 'Document'} />
        ) : content.kind === 'text' ? (
          <pre className="text-view">{content.text}</pre>
        ) : (
          <CsvTable rows={content.rows} />
        )}
      </main>
    </div>
  );
}

function CsvTable({ rows }: { rows: string[][] }) {
  if (rows.length === 0) return <div className="state state-empty">This file is empty.</div>;
  const [head = [], ...body] = rows;
  const shown = body.slice(0, MAX_CSV_ROWS);
  const cols = Math.max(head.length, ...shown.map((r) => r.length));
  const colIdx = Array.from({ length: cols }, (_, i) => i);
  return (
    <div className="csv-wrap">
      <table className="table csv-table">
        <thead>
          <tr>
            {colIdx.map((i) => (
              <th key={i}>{head[i] ?? ''}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {shown.map((r, i) => (
            <tr key={i}>
              {colIdx.map((j) => (
                <td key={j}>{r[j] ?? ''}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {body.length > MAX_CSV_ROWS && (
        <p className="muted small">
          Showing the first {MAX_CSV_ROWS} of {body.length} rows.
        </p>
      )}
    </div>
  );
}
