'use client';

import {
  ALLOWED_MIME,
  MAX_UPLOAD_BYTES,
  CreateChangeRequestBodySchema,
  WithdrawChangeRequestBodySchema,
  requiresSignedAddendum,
  changeDirection,
} from '@bos/contracts';
import { useRouter } from 'next/navigation';
import { useId, useRef, useState, type ReactNode } from 'react';
import { PmDocumentUpload } from '@/components/pm/pm-document-upload';
import type { PmUploadedFile } from '@/components/pm/pm-types';
import type { FileView } from '@/components/p2/crm/verification-file';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Textarea } from '@/components/ui/field';
import { Select } from '@/components/ui/select';
import { toast } from '@/components/ui/toast';
import { Tooltip } from '@/components/ui/tooltip';
import { sendFile } from '@/components/ui/send-file';
import { useDocumentScan } from '@/components/ui/use-document-scan';
import { guessMime, scanLabel } from '@/lib/kernel-ui';
import type { VisibleChangeRequest } from '../types';
import { writeChangeRequest } from '../actions';
import styles from './change-requests.module.css';

function ActionDialog({
  label,
  title = label,
  confirm,
  valid,
  children,
  onConfirm,
  destructive = false,
  onOpen,
}: {
  label: string;
  title?: string;
  confirm: string;
  valid: boolean;
  children: ReactNode;
  onConfirm: () => Promise<{ error?: string }>;
  destructive?: boolean;
  onOpen?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  async function run() {
    if (!valid || busy) return;
    setBusy(true);
    try {
      const result = await onConfirm();
      if (result.error) toast.error(result.error);
      else setOpen(false);
    } catch {
      toast.error('The change could not be saved. Try again.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog
      title={title}
      tone={destructive ? 'destructive' : 'default'}
      open={open}
      onOpenChange={(next) => {
        if (next) onOpen?.();
        setOpen(next);
      }}
      locked={busy}
      closeOnOutsideClick={false}
      trigger={<Button variant={destructive ? 'secondary' : 'primary'}>{label}</Button>}
      footer={
        <>
          <Button variant="secondary" disabled={busy} onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Tooltip content={!valid ? 'Complete the required fields first.' : null}>
            <span tabIndex={!valid ? 0 : undefined}>
              <Button disabled={!valid || busy} onClick={() => void run()}>
                {busy ? 'Saving…' : confirm}
              </Button>
            </span>
          </Tooltip>
        </>
      }
    >
      <div className={styles.stack}>{children}</div>
    </Dialog>
  );
}

export function CreateDialog({ projectId, canUpload }: { projectId: string; canUpload: boolean }) {
  const router = useRouter();
  const [idempotencyKey, setIdempotencyKey] = useState('');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [reason, setReason] = useState('');
  const [files, setFiles] = useState<PmUploadedFile[]>([]);
  const [uploading, setUploading] = useState(false);
  const parsed = CreateChangeRequestBodySchema.safeParse({
    projectId,
    title,
    description,
    reason,
    documentIds: files.map((file) => file.documentId),
  });
  return (
    <ActionDialog
      label="New change request"
      onOpen={() => setIdempotencyKey(crypto.randomUUID())}
      confirm="Create request"
      valid={parsed.success && !uploading && files.every((file) => file.status === 'clean')}
      onConfirm={async () => {
        if (!parsed.success) return { error: 'Complete the required fields.' };
        const result = await writeChangeRequest(
          projectId,
          'create',
          null,
          parsed.data,
          idempotencyKey,
        );
        if (!result.error && result.id) {
          toast.success('Change request created.');
          setTitle('');
          setDescription('');
          setReason('');
          setFiles([]);
          router.push(`/projects/${projectId}/change-requests/${result.id}`);
          router.refresh();
        }
        return result;
      }}
    >
      <Field label="Title" error={!title.trim() ? 'Required.' : undefined}>
        {(control) => (
          <Input
            {...control}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            maxLength={200}
          />
        )}
      </Field>
      <Field label="Description" error={!description.trim() ? 'Required.' : undefined}>
        {(control) => (
          <Textarea
            {...control}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            maxLength={20000}
            rows={4}
          />
        )}
      </Field>
      <Field label="Reason" error={!reason.trim() ? 'Required.' : undefined}>
        {(control) => (
          <Textarea
            {...control}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            maxLength={5000}
            rows={3}
          />
        )}
      </Field>
      <div>
        <h4>
          Attachments <span className={styles.muted}>Optional</span>
        </h4>
        {canUpload ? (
          <PmDocumentUpload
            projectId={projectId}
            ownerType="project_shared_document"
            ownerId={projectId}
            files={files}
            onFilesChange={setFiles}
            onUploadingChange={setUploading}
          />
        ) : (
          <p className={styles.muted}>Document upload permission is required to add attachments.</p>
        )}
      </div>
    </ActionDialog>
  );
}

function AddendumUpload({
  crId,
  file,
  onChange,
}: {
  crId: string;
  file: FileView | null;
  onChange: (file: FileView | null) => void;
}) {
  const label = useId();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const endpoint = `/api/change-requests/${crId}/addendum`;
  async function upload(selected: File) {
    setError('');
    const mime = guessMime(selected.name, selected.type);
    if (
      !selected.size ||
      selected.size > MAX_UPLOAD_BYTES ||
      !(ALLOWED_MIME as readonly string[]).includes(mime)
    ) {
      setError('Choose a non-empty supported document of up to 25 MB.');
      return;
    }
    setBusy(true);
    try {
      const response = await sendFile(
        endpoint,
        selected,
        { 'content-type': mime, 'x-file-name': encodeURIComponent(selected.name) },
        () => {},
      ).done;
      if (response.status !== 201) {
        const body = response.body as { error?: { message?: string } } | null;
        setError(body?.error?.message ?? 'Upload failed. Try again.');
      } else onChange(response.body as FileView);
    } catch {
      setError('Upload failed. Try again.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <section role="group" aria-labelledby={label} className={styles.stack}>
      <strong id={label}>Signed addendum document</strong>
      {file ? (
        <div className={styles.actions}>
          <span>
            {file.filename} · {scanLabel(file.status).text}
          </span>
          <Button variant="secondary" size="small" onClick={() => onChange(null)}>
            Choose another file
          </Button>
        </div>
      ) : (
        <div>
          <input
            ref={input}
            type="file"
            accept={ALLOWED_MIME.join(',')}
            hidden
            onChange={(e) => {
              const selected = e.currentTarget.files?.[0];
              if (selected) void upload(selected);
            }}
          />
          <Button variant="secondary" disabled={busy} onClick={() => input.current?.click()}>
            {busy ? 'Uploading…' : 'Choose signed addendum'}
          </Button>
          <p className={styles.muted}>
            Required. The document must pass its security scan before submission.
          </p>
        </div>
      )}
      {error && (
        <Alert tone="error" role="alert">
          {error}
        </Alert>
      )}
    </section>
  );
}

export function SubmitDialog({ request }: { request: VisibleChangeRequest }) {
  const router = useRouter();
  const [staged, setStaged] = useState<FileView | null>(null);
  const needs = request.nprEquivalent !== null && requiresSignedAddendum(request.nprEquivalent);
  const scan = useDocumentScan(`/api/change-requests/${request.id}/addendum`, staged, needs);
  const file = scan.file;
  const ready = !needs || file?.status === 'clean';
  return (
    <ActionDialog
      label="Submit for approval"
      confirm="Confirm submission"
      valid={ready}
      onConfirm={async () => {
        const result = await writeChangeRequest(request.projectId, 'submit', request.id, {
          expectedVersion: request.version,
          ...(needs && file ? { signedAddendumDocumentId: file.documentId } : {}),
        });
        if (!result.error) {
          toast.success('Submitted for approval.');
          router.refresh();
        }
        return result;
      }}
    >
      <p>Send the saved impact assessment for internal approval?</p>
      {needs && (
        <>
          <AddendumUpload crId={request.id} file={file} onChange={setStaged} />
          {scan.stalled && (
            <Button variant="secondary" onClick={scan.retry}>
              Check scan again
            </Button>
          )}
        </>
      )}
    </ActionDialog>
  );
}

export function WithdrawDialog({ request }: { request: VisibleChangeRequest }) {
  const router = useRouter();
  const [reason, setReason] = useState('');
  const parsed = WithdrawChangeRequestBodySchema.safeParse({
    expectedVersion: request.version,
    reason,
  });
  return (
    <ActionDialog
      label="Withdraw"
      title="Withdraw change request"
      confirm="Confirm withdrawal"
      destructive
      valid={parsed.success}
      onConfirm={async () => {
        if (!parsed.success) return { error: 'Enter a reason for withdrawing.' };
        const result = await writeChangeRequest(
          request.projectId,
          'withdraw',
          request.id,
          parsed.data,
        );
        if (!result.error) {
          toast.success('Change request withdrawn.');
          router.refresh();
        }
        return result;
      }}
    >
      <p>This ends the request and cancels any pending internal approval.</p>
      <Field label="Reason" error={!reason.trim() ? 'Required.' : undefined}>
        {(control) => (
          <Textarea
            {...control}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            rows={3}
            maxLength={2000}
          />
        )}
      </Field>
    </ActionDialog>
  );
}

export function ApplyDialog({
  request,
  taxOptions = [],
}: {
  request: VisibleChangeRequest;
  taxOptions?: { value: string; label: string }[];
}) {
  const router = useRouter();
  const descope =
    request.nprEquivalent !== null && changeDirection(request.nprEquivalent) === 'descope';
  const [mode, setMode] = useState('reduce_planned_lines');
  const [taxCodeId, setTaxCodeId] = useState('');
  const needsTax = taxOptions.length > 1;
  return (
    <ActionDialog
      label="Apply"
      title="Apply change request"
      confirm="Confirm application"
      valid={!needsTax || !!taxCodeId}
      onConfirm={async () => {
        const result = await writeChangeRequest(request.projectId, 'apply', request.id, {
          expectedVersion: request.version,
          ...(descope ? { descopeMode: mode } : {}),
          ...(needsTax ? { taxCodeId } : {}),
        });
        if (!result.error) {
          toast.success('Change request applied.');
          router.refresh();
        }
        return result;
      }}
    >
      <p>
        Apply the approved change to the project plan, budget and sales order, where applicable?
      </p>
      {needsTax && (
        <Field label="Sales order tax code" error={!taxCodeId ? 'Required.' : undefined}>
          {(control) => (
            <Select
              {...control}
              options={taxOptions}
              value={taxCodeId}
              onChange={(e) => setTaxCodeId(e.target.value)}
              placeholder="Select tax code"
            />
          )}
        </Field>
      )}
      {descope && (
        <Field label="Descope billing">
          {(control) => (
            <Select
              {...control}
              value={mode}
              onChange={(e) => setMode(e.target.value)}
              options={[
                { value: 'reduce_planned_lines', label: 'Reduce planned billing lines' },
                { value: 'credit_note', label: 'Issue a credit note' },
              ]}
            />
          )}
        </Field>
      )}
    </ActionDialog>
  );
}
