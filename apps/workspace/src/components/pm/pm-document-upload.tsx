'use client';

import {
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from 'react';
import { previewHref, downloadHref } from '@/components/p2/crm/verification-file';
import { needsPolling, scanLabel } from '@/lib/kernel-ui';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { FilePreviewDialog } from '@/components/ui/file-preview-dialog';
import { Icon } from '@/components/ui/icon';
import { Tooltip } from '@/components/ui/tooltip';
import { useScannerWarm } from '@/components/ui/use-scanner-warm';
import { deletePmDocument, getPmDocument, PmClientError, uploadPmDocument } from './pm-client';
import type { PmUploadedFile } from './pm-types';
import styles from './pm-document-upload.module.css';

interface Props {
  projectId: string;
  ownerType: 'pm_work_item' | 'project_shared_document';
  ownerId: string;
  files: readonly PmUploadedFile[];
  onFilesChange: Dispatch<SetStateAction<PmUploadedFile[]>>;
  onUploadingChange?: (uploading: boolean) => void;
  disabled?: boolean;
  renderExtraActions?: (file: PmUploadedFile) => ReactNode;
}

function scanPending(status: string) {
  return status === 'pending' || needsPolling([status]);
}

function statusLabel(status: string) {
  return status === 'pending' ? { text: 'Scan pending', tone: 'wait' } : scanLabel(status);
}

function UploadedFileRow({
  projectId,
  file,
  onFilesChange,
  disabled,
  renderExtraActions,
}: Pick<Props, 'projectId' | 'onFilesChange' | 'disabled' | 'renderExtraActions'> & {
  file: PmUploadedFile;
}) {
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState('');
  const { documentId, status } = file;
  useEffect(() => {
    if (!scanPending(status)) return;
    let active = true;
    let timer = window.setTimeout(() => void poll(), 2500);
    async function poll() {
      try {
        const next = await getPmDocument(projectId, documentId);
        if (!active) return;
        setError('');
        onFilesChange((files) => files.map((f) => (f.documentId === documentId ? next : f)));
        if (!scanPending(next.status)) return;
      } catch (err) {
        if (!active) return;
        setError(err instanceof Error ? err.message : 'Could not check scan status.');
        if (err instanceof PmClientError && [401, 403, 404].includes(err.status)) return;
      }
      timer = window.setTimeout(() => void poll(), 2500);
    }
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [projectId, documentId, status, onFilesChange]);

  async function remove() {
    setRemoving(true);
    setError('');
    try {
      await deletePmDocument(projectId, documentId);
      onFilesChange((files) => files.filter((f) => f.documentId !== documentId));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not remove the file.');
      setRemoving(false);
    }
  }
  const scan = statusLabel(status);
  return (
    <li className={styles.row}>
      <span className={styles.filename}>{file.filename}</span>
      <Badge tone={scan.tone === 'good' ? 'success' : scan.tone === 'wait' ? 'pending' : 'error'}>
        {scan.text}
      </Badge>
      <FilePreviewDialog
        name={file.filename}
        mimeType={file.mimeType}
        previewUrl={previewHref(file)}
        downloadUrl={downloadHref(file)}
        trigger={
          <Button
            size="small"
            variant="secondary"
            disabled={status !== 'clean'}
            aria-label={`Preview ${file.filename}`}
          >
            Preview
          </Button>
        }
      />
      {renderExtraActions?.(file)}
      <Tooltip content={`Remove ${file.filename}`}>
        <Button
          size="small"
          variant="ghost"
          disabled={disabled || removing}
          aria-label={`Remove ${file.filename}`}
          onClick={() => void remove()}
        >
          <Icon name="x" size={16} />
        </Button>
      </Tooltip>
      {error && <span role="alert">{error}</span>}
    </li>
  );
}

export function PmDocumentUpload({ files, ownerType, ownerId, ...props }: Props) {
  useScannerWarm();
  const input = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const busy = useRef(false);

  async function upload(batch: File[]) {
    if (!batch.length || props.disabled || busy.current) return;
    busy.current = true;
    setUploading(true);
    setErrors([]);
    try {
      props.onUploadingChange?.(true);
      for (const file of batch) {
        try {
          const uploaded = await uploadPmDocument(props.projectId, ownerType, ownerId, file);
          props.onFilesChange((current) => [...current, uploaded]);
        } catch (err) {
          setErrors((current) => [
            ...current,
            file.name + ' — ' + (err instanceof Error ? err.message : 'Upload failed.'),
          ]);
        }
      }
    } finally {
      busy.current = false;
      setUploading(false);
      props.onUploadingChange?.(false);
    }
  }

  return (
    <section className={styles.upload} aria-label="Documents">
      <input
        hidden
        ref={input}
        type="file"
        multiple
        onChange={(e) => {
          const batch = Array.from(e.currentTarget.files ?? []);
          e.currentTarget.value = '';
          void upload(batch);
        }}
      />
      <button
        type="button"
        className={styles.drop}
        data-dragging={dragging}
        aria-disabled={props.disabled || uploading}
        onClick={() => {
          if (!props.disabled && !uploading) input.current?.click();
        }}
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(!props.disabled && !uploading);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          void upload(Array.from(e.dataTransfer.files));
        }}
      >
        {uploading ? 'Uploading files…' : 'Choose files or drop them here'}
      </button>
      {errors.length > 0 && (
        <div role="alert">
          {errors.map((error, i) => (
            <div key={i}>{error}</div>
          ))}
        </div>
      )}
      {files.length > 0 && (
        <ul className={styles.files}>
          {files.map((file) => (
            <UploadedFileRow key={file.documentId} file={file} {...props} />
          ))}
        </ul>
      )}
    </section>
  );
}
