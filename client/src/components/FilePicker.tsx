import { useRef, useState, type DragEvent } from 'react';
import type { DocType } from '../api';
import { formatSize, precheckFile } from '../format';

/** File input + drop zone with a friendly client-side pre-check. The server re-validates by content. */
export function FilePicker({
  file,
  onChange,
  mustBeType,
  disabled,
}: {
  file: File | null;
  onChange: (file: File | null, error: string | null) => void;
  mustBeType?: DocType;
  disabled?: boolean;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);

  function pick(f: File | undefined) {
    if (!f) return;
    onChange(f, precheckFile(f, mustBeType));
  }

  function onDrop(e: DragEvent) {
    e.preventDefault();
    setOver(false);
    if (!disabled) pick(e.dataTransfer.files[0]);
  }

  const accept = mustBeType ? `.${mustBeType}` : '.pdf,.csv,.txt';

  return (
    <div
      className={`dropzone ${over ? 'is-over' : ''} ${disabled ? 'is-disabled' : ''}`}
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={onDrop}
      onClick={() => !disabled && inputRef.current?.click()}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && !disabled && inputRef.current?.click()}
    >
      <input
        ref={inputRef}
        type="file"
        accept={accept}
        hidden
        disabled={disabled}
        onChange={(e) => {
          pick(e.target.files?.[0]);
          e.target.value = '';
        }}
      />
      {file ? (
        <div>
          <strong>{file.name}</strong>
          <div className="muted small">{formatSize(file.size)} · click to choose another file</div>
        </div>
      ) : (
        <div>
          <strong>Choose a file</strong> or drag it here
          <div className="muted small">{mustBeType ? `${mustBeType.toUpperCase()} only` : 'PDF, CSV or TXT'} · up to 5 MB</div>
        </div>
      )}
    </div>
  );
}
