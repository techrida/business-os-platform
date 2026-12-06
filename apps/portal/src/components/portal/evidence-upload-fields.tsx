'use client';

import type { EvidenceKind } from '@bos/contracts';
import { useEffect, useState } from 'react';

import {
  DirectFileUpload,
  isProcessing,
  type UploadedFileItem,
} from '@/app/(portal)/projects/_components/direct-file-upload';
import { DatePicker } from '@/components/ui/date-picker';

import styles from './evidence-upload-fields.module.css';
import { Field, Input } from './field';

// The documents the company needs with an acceptance (C28): one block per kind, each with its files, number and date.
// Files upload as they are chosen and the form waits until each scan says clean; the hidden `evidence` field carries
// the result to the server action.

export const EVIDENCE_LABEL: Record<EvidenceKind, string> = {
  purchase_order: 'Purchase order',
  contract: 'Signed contract',
  signed_quote: 'Signed quotation',
};

export interface EvidenceDraft {
  kind: EvidenceKind;
  files: UploadedFileItem[];
  reference: string;
  date: string;
}

/** The JSON the server action reads from the hidden `evidence` field: kinds with at least one file. */
export function evidenceJson(drafts: readonly EvidenceDraft[]): string {
  return JSON.stringify(
    drafts
      .filter((d) => d.files.length > 0)
      .map((d) => ({
        kind: d.kind,
        documentIds: d.files.map((f) => f.documentId),
        ...(d.reference.trim() ? { reference: d.reference.trim() } : {}),
        ...(d.date ? { date: d.date } : {}),
      })),
  );
}

/** True while a file is uploading or its scan has not finished, or a file was rejected: the form must wait. */
export function evidenceBlocked(drafts: readonly EvidenceDraft[], uploading: boolean): boolean {
  return (
    uploading || drafts.some((d) => d.files.some((f) => isProcessing(f) || f.status !== 'clean'))
  );
}

/** `Checking the file...` while any file's scan runs, else empty. */
export function scanStatusText(drafts: readonly EvidenceDraft[]): string {
  return drafts.some((d) => d.files.some(isProcessing)) ? 'Checking the file...' : '';
}

export function EvidenceUploadFields({
  quotationId,
  kinds,
  error,
  disabled,
  onBlockedChange,
}: {
  quotationId: string;
  /** The kinds the company needs (`view.evidenceNeeded`), in that order. */
  kinds: readonly EvidenceKind[];
  error?: string | undefined;
  disabled?: boolean;
  onBlockedChange: (blocked: boolean) => void;
}) {
  const [drafts, setDrafts] = useState<EvidenceDraft[]>(() =>
    kinds.map((kind) => ({ kind, files: [], reference: '', date: '' })),
  );
  // One flag per kind: each upload field reports its own busy state, so one finishing never unblocks another.
  const [busyKinds, setBusyKinds] = useState<ReadonlySet<EvidenceKind>>(() => new Set());
  const uploading = busyKinds.size > 0;
  const setBusy = (kind: EvidenceKind, busy: boolean) =>
    setBusyKinds((current) => {
      if (current.has(kind) === busy) return current;
      const next = new Set(current);
      if (busy) next.add(kind);
      else next.delete(kind);
      return next;
    });

  useEffect(() => {
    onBlockedChange(evidenceBlocked(drafts, uploading));
  }, [drafts, uploading, onBlockedChange]);

  const update = (kind: EvidenceKind, change: Partial<EvidenceDraft>) =>
    setDrafts((list) => list.map((d) => (d.kind === kind ? { ...d, ...change } : d)));
  const endpoint = `/api/quotations/${encodeURIComponent(quotationId)}/evidence-files`;

  return (
    <fieldset className={styles.group}>
      <legend className={styles.legend}>Documents we need</legend>
      <p className={styles.hint}>Upload them now, or our team will ask you for them later.</p>
      {drafts.map((d) => (
        <div key={d.kind} className={styles.kind}>
          <h3 className={styles.kindTitle}>{EVIDENCE_LABEL[d.kind]}</h3>
          <DirectFileUpload
            projectId={quotationId}
            statusBase={endpoint}
            endpoint={endpoint}
            label="File"
            optional
            multiple
            maxFiles={5}
            accept="application/pdf,image/png,image/jpeg"
            files={d.files}
            onChange={(files) => update(d.kind, { files })}
            onBusyChange={(busy) => setBusy(d.kind, busy)}
            disabled={disabled === true}
          />
          <Field label="Number" optional>
            {(control) => (
              <Input
                name={`evidence-${d.kind}-reference`}
                maxLength={80}
                value={d.reference}
                onChange={(e) => update(d.kind, { reference: e.target.value })}
                disabled={disabled}
                {...control}
              />
            )}
          </Field>
          <Field label="Date" optional>
            {(control) => (
              <DatePicker
                {...control}
                name={`evidence-${d.kind}-date`}
                value={d.date}
                onChange={(date) => update(d.kind, { date })}
                disabled={disabled}
              />
            )}
          </Field>
        </div>
      ))}
      <input type="hidden" name="evidence" value={evidenceJson(drafts)} />
      {error ? (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      ) : null}
      <p role="status" className={styles.status}>
        {scanStatusText(drafts)}
      </p>
    </fieldset>
  );
}
