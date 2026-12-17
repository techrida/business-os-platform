'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';

import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Icon } from '@/components/ui/icon';

import formStyles from '../../payments/new/payment-form.module.css';
import { PROOF_ACCEPT, proofProblem } from '../../payments/new/proof-rules';
import { MAX_PAYOUT_PROOFS } from '../payouts/_lib/model';

/**
 * Calls `onGone` once this note leaves the page for good, which happens when its dialog closes. The call waits a
 * tick, so the mount, unmount and mount again of React's development checks does not count as leaving.
 */
export function DoneNote({ text, onGone }: { text: string; onGone: () => void }): ReactNode {
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => {
    clearTimeout(timer.current);
    return () => {
      timer.current = setTimeout(onGone, 0);
    };
  }, [onGone]);
  return <p role="status">{text}</p>;
}

export interface PayoutProofPickerProps {
  endpoint: string;
  ownerHeaderName: string;
  ownerId: string;
  optional?: boolean | undefined;
  pending: boolean;
  error?: string | undefined;
  onUploadingChange: (uploading: boolean) => void;
}

export function PayoutProofPicker({
  endpoint,
  ownerHeaderName,
  ownerId,
  optional,
  pending,
  error,
  onUploadingChange,
}: PayoutProofPickerProps): ReactNode {
  const [proofs, setProofs] = useState<{ documentId: string; filename: string }[]>([]);
  const [uploading, setUploading] = useState(0);
  const [uploadProblems, setUploadProblems] = useState<string[]>([]);
  const picker = useRef<HTMLInputElement>(null);
  const uploadBusy = useRef(false);

  useEffect(() => {
    onUploadingChange(uploading > 0);
  }, [uploading, onUploadingChange]);

  async function addFiles(files: FileList | null) {
    if (files === null || uploadBusy.current) return;
    uploadBusy.current = true;
    const picked = [...files];
    const room = MAX_PAYOUT_PROOFS - proofs.length;
    const found: string[] = [];
    const accepted = picked.slice(0, Math.max(room, 0));
    if (picked.length > accepted.length)
      found.push(`You can add up to ${MAX_PAYOUT_PROOFS} files.`);
    for (const file of accepted) {
      const problem = proofProblem(file);
      if (problem !== null) {
        found.push(problem);
        continue;
      }
      setUploading((count) => count + 1);
      try {
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: {
            'content-type': file.type,
            'x-file-name': encodeURIComponent(file.name),
            [ownerHeaderName]: ownerId,
            'idempotency-key': crypto.randomUUID(),
          },
          body: file,
        });
        const body = (await res.json().catch(() => null)) as {
          documentId?: string;
          error?: { message?: string };
        } | null;
        if (res.ok && typeof body?.documentId === 'string') {
          const documentId = body.documentId;
          setProofs((list) => [...list, { documentId, filename: file.name }]);
        } else {
          found.push(`${file.name}: ${body?.error?.message ?? 'the upload failed. Try again.'}`);
        }
      } catch {
        found.push(`${file.name}: the upload failed. Check the connection and try again.`);
      } finally {
        setUploading((count) => count - 1);
      }
    }
    uploadBusy.current = false;
    setUploadProblems(found);
    if (picker.current) picker.current.value = '';
  }

  return (
    <>
      {proofs.map((proof) => (
        <input
          key={proof.documentId}
          type="hidden"
          name="proofDocumentIds"
          value={proof.documentId}
        />
      ))}
      <Field
        label="Proof"
        {...(optional ? { optional } : {})}
        hint={`A bank slip or receipt, as a PDF or a picture, up to ${MAX_PAYOUT_PROOFS} files.`}
        error={error}
      >
        {(control) => (
          <div className={formStyles.drop}>
            <Icon name="file-text" size={24} />
            <span>Choose files</span>
            <input
              {...control}
              ref={picker}
              type="file"
              multiple
              accept={PROOF_ACCEPT}
              disabled={pending || proofs.length >= MAX_PAYOUT_PROOFS}
              onChange={(event) => void addFiles(event.target.files)}
            />
          </div>
        )}
      </Field>
      <p className={formStyles.status} role="status">
        {uploading > 0 ? `Uploading ${uploading} ${uploading === 1 ? 'file' : 'files'}…` : ''}
      </p>
      {uploadProblems.length > 0 ? (
        <Alert tone="error" role="alert">
          {uploadProblems.join(' ')}
        </Alert>
      ) : null}
      {proofs.length > 0 ? (
        <ul className={formStyles.proofs} aria-label="Uploaded proof">
          {proofs.map((proof) => (
            <li key={proof.documentId}>
              <span>{proof.filename}</span>
              <Button
                type="button"
                variant="ghost"
                size="small"
                aria-label={`Remove ${proof.filename}`}
                onClick={() =>
                  setProofs((list) => list.filter((item) => item.documentId !== proof.documentId))
                }
              >
                <Icon name="x" size={18} />
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
    </>
  );
}
