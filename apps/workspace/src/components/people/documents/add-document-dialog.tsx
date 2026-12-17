'use client';

import type { EmployeeDocumentTypeDto, EmployeeDocumentVisibility } from '@bos/contracts';
import { ALLOWED_MIME, MAX_UPLOAD_BYTES } from '@bos/contracts/constants';
import { useRouter } from 'next/navigation';
import { useId, useRef, useState, type FormEvent } from 'react';

import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose } from '@/components/ui/dialog';
import { UploadGlyph } from '@/components/ui/evidence-upload';
import uploadStyles from '@/components/ui/evidence-upload.module.css';
import { Icon } from '@/components/ui/icon';
import type { SelectHandle } from '@/components/ui/select';
import { Stack } from '@/components/ui/stack';
import { toast } from '@/components/ui/toast';
import { formatBytes, guessMime } from '@/lib/kernel-ui';

import {
  defaultVisibilityFor,
  DocumentMetadataFields,
  parseVisibility,
  PICK_VISIBILITY,
} from './document-fields';

// The Add document dialog of an employee's Documents tab (P7 unit H07). A file is staged with its type, visibility and
// dates, then one Save creates the row and the kernel document and streams the bytes. Visibility and type belong to the
// atomic create body, so the bytes cannot start earlier. When a type is filed HR only by default and the caller may not
// file restricted documents, the visibility is left unselected: sharing is a deliberate choice, never a silent default.

const FILE_TYPES = 'PDF, PNG, JPEG, WebP, Word, Excel, PowerPoint or CSV';
const EMPTY_FILE = 'That file is empty.';
const NO_FILE = 'Choose a file to add.';
const LARGE_FILE = 'That file is larger than 25 MB.';
const WRONG_TYPE = `That file type is not accepted. Use ${FILE_TYPES}.`;
const UPLOAD_UNFINISHED =
  'The upload did not finish. Reload the page and check the list before trying again.';

export interface AddDocumentDialogProps {
  employeeId: string;
  types: readonly EmployeeDocumentTypeDto[];
  /** May file an HR-only document. Without it the HR-only choice is not offered. */
  canRestricted: boolean;
}

function activeTypesOf(types: readonly EmployeeDocumentTypeDto[]) {
  return types.filter((type) => type.status === 'active');
}

function uploadProblem(status: number): string {
  if (status === 413) return LARGE_FILE;
  if (status === 409) return 'This document type is retired. Choose another.';
  if (status === 403) return 'Your roles do not include this change.';
  return UPLOAD_UNFINISHED;
}

export function AddDocumentDialog({ employeeId, types, canRestricted }: AddDocumentDialogProps) {
  const router = useRouter();
  const activeTypes = activeTypesOf(types);
  const firstType = activeTypes[0];
  const [open, setOpen] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [docTypeId, setDocTypeId] = useState(firstType?.id ?? '');
  const [visibility, setVisibility] = useState<EmployeeDocumentVisibility | ''>(
    defaultVisibilityFor(firstType, canRestricted),
  );
  const [visibilityTouched, setVisibilityTouched] = useState(false);
  const [issuedOn, setIssuedOn] = useState('');
  const [expiresOn, setExpiresOn] = useState('');
  const [problem, setProblem] = useState('');
  const [fileProblem, setFileProblem] = useState('');
  const [uploading, setUploading] = useState(false);
  const [over, setOver] = useState(false);
  const inFlight = useRef(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const removeRef = useRef<HTMLButtonElement>(null);
  const typeRef = useRef<SelectHandle>(null);
  const visibilityRef = useRef<SelectHandle>(null);
  const formId = useId();
  const fileLabelId = useId();
  const fileProblemId = useId();

  function reset() {
    const first = activeTypes[0];
    setFile(null);
    setDocTypeId(first?.id ?? '');
    setVisibility(defaultVisibilityFor(first, canRestricted));
    setVisibilityTouched(false);
    setIssuedOn('');
    setExpiresOn('');
    setProblem('');
    setFileProblem('');
    setUploading(false);
    setOver(false);
    inFlight.current = false;
    if (fileInputRef.current) fileInputRef.current.value = '';
  }

  function changeOpen(next: boolean) {
    if (next) reset();
    setOpen(next);
  }

  function chooseType(nextId: string) {
    setDocTypeId(nextId);
    setProblem('');
    const next = activeTypes.find((type) => type.id === nextId);
    if (!next) return;
    if (!next.tracksExpiry) setExpiresOn('');
    // An explicit choice wins; otherwise the new type's default fills in, or clears itself when it is not allowed.
    if (!visibilityTouched) setVisibility(defaultVisibilityFor(next, canRestricted));
  }

  function chooseVisibility(next: string) {
    setVisibility(parseVisibility(next));
    setVisibilityTouched(true);
    setProblem('');
  }

  function stage(selected: File) {
    setFileProblem('');
    setProblem('');
    if (selected.size === 0) return setFileProblem(EMPTY_FILE);
    if (selected.size > MAX_UPLOAD_BYTES) return setFileProblem(LARGE_FILE);
    const mime = guessMime(selected.name, selected.type);
    if (!(ALLOWED_MIME as readonly string[]).includes(mime)) return setFileProblem(WRONG_TYPE);
    const focusWasHere = document.activeElement === fileInputRef.current;
    setFile(selected);
    if (focusWasHere) requestAnimationFrame(() => removeRef.current?.focus());
  }

  function clearFile() {
    setFile(null);
    setFileProblem('');
    requestAnimationFrame(() => fileInputRef.current?.focus());
  }

  async function upload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current) return;
    setProblem('');
    setFileProblem('');
    if (!file) {
      setFileProblem(NO_FILE);
      fileInputRef.current?.focus();
      return;
    }
    if (docTypeId === '') {
      setProblem('Choose a document type.');
      typeRef.current?.focus();
      return;
    }
    if (visibility === '') {
      setProblem('Choose who can see this file.');
      visibilityRef.current?.focus();
      return;
    }
    const query = new URLSearchParams({ docTypeId, visibility });
    if (issuedOn !== '') query.set('issuedOn', issuedOn);
    if (expiresOn !== '') query.set('expiresOn', expiresOn);
    inFlight.current = true;
    setUploading(true);
    try {
      const response = await fetch(
        `/api/people/employees/${encodeURIComponent(employeeId)}/documents?${query.toString()}`,
        {
          method: 'POST',
          headers: {
            'content-type': guessMime(file.name, file.type),
            'x-file-name': encodeURIComponent(file.name),
          },
          body: file,
        },
      );
      if (!response.ok) {
        setProblem(uploadProblem(response.status));
        return;
      }
      toast.success('Document added.');
      router.refresh();
      setOpen(false);
    } catch {
      setProblem(UPLOAD_UNFINISHED);
    } finally {
      inFlight.current = false;
      setUploading(false);
    }
  }

  const blockReason = !file
    ? NO_FILE
    : docTypeId === ''
      ? 'Choose a document type.'
      : visibility === ''
        ? `${PICK_VISIBILITY}.`
        : undefined;

  return (
    <Dialog
      trigger={
        <Button
          disabledReason={
            activeTypes.length === 0 ? 'Add a document type before adding a document.' : undefined
          }
        >
          Add document
        </Button>
      }
      open={open}
      onOpenChange={changeOpen}
      title="Add document"
      size="medium"
      locked={uploading}
      closeOnOutsideClick={false}
      footer={
        <>
          <DialogClose asChild>
            <Button variant="secondary" disabled={uploading}>
              Cancel
            </Button>
          </DialogClose>
          <Button
            type="submit"
            form={formId}
            disabled={uploading}
            disabledReason={blockReason}
            aria-busy={uploading || undefined}
          >
            {uploading ? 'Saving…' : 'Save'}
          </Button>
        </>
      }
    >
      <form
        id={formId}
        noValidate
        aria-label="Add document"
        aria-busy={uploading || undefined}
        onSubmit={(event) => {
          void upload(event);
        }}
      >
        <Stack gap="medium">
          {problem ? (
            <Alert tone="error" role="alert">
              {problem}
            </Alert>
          ) : null}

          <div className={uploadStyles.root} role="group" aria-labelledby={fileLabelId}>
            <div className={uploadStyles.labelRow}>
              <span id={fileLabelId} className={uploadStyles.label}>
                File
              </span>
            </div>
            {file ? (
              <div className={uploadStyles.chip}>
                <span className={uploadStyles.chipIcon} aria-hidden="true">
                  <Icon name="file-text" size={20} />
                </span>
                <span className={uploadStyles.chipText}>
                  <span className={uploadStyles.chipName}>{file.name}</span>
                  <span className={uploadStyles.chipMeta}>
                    <span>{formatBytes(file.size)}</span>
                    <span>Waiting to save</span>
                  </span>
                </span>
                <Button
                  ref={removeRef}
                  variant="ghost"
                  size="small"
                  className={uploadStyles.action}
                  disabled={uploading}
                  aria-label={`Remove ${file.name}`}
                  onClick={clearFile}
                >
                  <Icon name="x" size={16} />
                  <span className={uploadStyles.actionText}>Remove</span>
                </Button>
              </div>
            ) : (
              <label
                className={uploadStyles.drop}
                data-over={over ? 'true' : undefined}
                data-disabled={uploading ? 'true' : undefined}
                data-invalid={fileProblem ? 'true' : undefined}
                onDragOver={(event) => {
                  if (!event.dataTransfer.types.includes('Files')) return;
                  event.preventDefault();
                  event.dataTransfer.dropEffect = 'copy';
                  setOver(true);
                }}
                onDragLeave={(event) => {
                  if (
                    !(event.relatedTarget instanceof Node) ||
                    !event.currentTarget.contains(event.relatedTarget)
                  ) {
                    setOver(false);
                  }
                }}
                onDrop={(event) => {
                  event.preventDefault();
                  setOver(false);
                  const dropped = event.dataTransfer.files;
                  if (dropped.length === 1 && dropped[0]) stage(dropped[0]);
                  else if (dropped.length > 1) setFileProblem('Drop one file at a time.');
                }}
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  accept={ALLOWED_MIME.join(',')}
                  className="sr-only"
                  disabled={uploading}
                  aria-labelledby={fileLabelId}
                  aria-describedby={fileProblem ? fileProblemId : undefined}
                  aria-invalid={fileProblem ? true : undefined}
                  onChange={(event) => {
                    const selected = event.target.files?.[0];
                    event.target.value = '';
                    if (selected) stage(selected);
                  }}
                />
                <span className={uploadStyles.dropIcon} aria-hidden="true">
                  <UploadGlyph />
                </span>
                <span className={uploadStyles.dropText}>
                  <span className={uploadStyles.dropTitle}>Drop a file here or choose one</span>
                  <span className={uploadStyles.dropHint}>
                    {FILE_TYPES}, up to {formatBytes(MAX_UPLOAD_BYTES)}.
                  </span>
                </span>
              </label>
            )}
            {fileProblem ? (
              <span id={fileProblemId} className={uploadStyles.error} role="alert">
                {fileProblem}
              </span>
            ) : null}
          </div>

          <DocumentMetadataFields
            types={activeTypes}
            docTypeId={docTypeId}
            onChooseType={chooseType}
            visibility={visibility}
            onChooseVisibility={chooseVisibility}
            canRestricted={canRestricted}
            issuedOn={issuedOn}
            onIssuedOnChange={setIssuedOn}
            expiresOn={expiresOn}
            onExpiresOnChange={setExpiresOn}
            disabled={uploading}
            typeRef={typeRef}
            visibilityRef={visibilityRef}
          />
        </Stack>
      </form>
    </Dialog>
  );
}
