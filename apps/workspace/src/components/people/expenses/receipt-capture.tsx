'use client';

import { useEffect, useRef, useState } from 'react';

import type { FileView } from '@/components/p2/crm/verification-file';
import { CameraCapture } from '@/components/ui/camera-capture';
import { useDocumentScan } from '@/components/ui/use-document-scan';

import styles from './expenses.module.css';

export interface ReceiptCaptureProps {
  claimId: string | null;
  /** Creates the draft when claimId is null; null on failure (the form shows why). */
  ensureClaim: () => Promise<string | null>;
  documentIds: readonly string[];
  onChange: (documentIds: string[]) => void;
  disabled?: boolean | undefined;
}

interface Upload {
  endpoint: string;
  view: FileView;
}

const FAILED = new Set(['infected', 'rejected', 'scan_failed']);
const NOT_PASSED = 'This file did not pass the check. Take the photo again.';

/** Photographs a receipt, uploads it to the claim and follows its file check. */
export function ReceiptCapture({
  claimId,
  ensureClaim,
  documentIds,
  onChange,
  disabled,
}: ReceiptCaptureProps) {
  const [uploads, setUploads] = useState<Upload[]>([]);
  const [error, setError] = useState<string | null>(null);
  // An upload outlives the render that started it; it must add to the ids and call the handler of now.
  const latest = useRef({ documentIds, onChange });
  useEffect(() => {
    latest.current = { documentIds, onChange };
  });

  async function upload(file: File) {
    setError(null);
    const id = claimId ?? (await ensureClaim());
    if (id === null) return;
    const endpoint = `/api/expenses/claims/${id}/receipts`;
    const res = await fetch(endpoint, {
      method: 'POST',
      body: file,
      headers: { 'content-type': file.type, 'x-file-name': encodeURIComponent(file.name) },
    });
    const body = (await res.json().catch(() => null)) as {
      error?: { message?: string };
      message?: string;
    } | null;
    if (!res.ok) {
      setError(
        body?.error?.message ?? body?.message ?? 'The receipt could not be uploaded. Try again.',
      );
      return;
    }
    const view = body as unknown as FileView;
    setUploads((list) => [...list, { endpoint, view }]);
    latest.current.onChange([...latest.current.documentIds, view.documentId]);
  }

  function drop(documentId: string) {
    latest.current.onChange(latest.current.documentIds.filter((d) => d !== documentId));
  }

  const fresh = new Set(uploads.map((u) => u.view.documentId));
  const saved = documentIds.filter((d) => !fresh.has(d));
  return (
    <div className={styles.receipt}>
      <CameraCapture
        label="Receipt"
        facing="environment"
        allowFilePick
        onCapture={upload}
        disabled={disabled}
      />
      {error ? (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      ) : null}
      {saved.length > 0 || uploads.length > 0 ? (
        <ul className={styles.receipts}>
          {saved.map((documentId) => (
            <li key={documentId}>Receipt added</li>
          ))}
          {uploads.map((u) => (
            <UploadedReceipt key={u.view.documentId} upload={u} onFailed={drop} />
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function UploadedReceipt({
  upload,
  onFailed,
}: {
  upload: Upload;
  onFailed: (documentId: string) => void;
}) {
  const scan = useDocumentScan(upload.endpoint, upload.view, true);
  const status = scan.file?.status ?? upload.view.status;
  const failed = FAILED.has(status);
  const reported = useRef(false);
  useEffect(() => {
    if (!failed || reported.current) return;
    reported.current = true;
    onFailed(upload.view.documentId);
  }, [failed, onFailed, upload.view.documentId]);
  const text = status === 'clean' ? 'Receipt added' : failed ? NOT_PASSED : 'Checking file';
  return (
    <li>
      <span className={styles.fileName}>{upload.view.filename}</span> {text}
    </li>
  );
}
