'use client';

import { PortalSharedDocumentSchema, type PortalSharedDocument } from '@bos/contracts';
import { useRef, useState } from 'react';

import { Alert } from '@/components/portal/alert';
import { Button } from '@/components/ui/button';

import {
  DirectFileUpload,
  type UploadedFileItem,
} from '../../projects/_components/direct-file-upload';
import { PortalDialog } from '../../projects/_components/portal-dialog';

export function EvidenceDialog({
  projectId,
  projectName,
  onClose,
  onPublished,
}: {
  projectId: string;
  projectName: string;
  onClose: () => void;
  onPublished: (doc: PortalSharedDocument) => void;
}) {
  const [files, setFiles] = useState<UploadedFileItem[]>([]);
  const [uploading, setUploading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef(false);
  const attempt = useRef<{ documentId: string; key: string } | null>(null);
  const file = files[0];
  const ready = file && (file.status === 'clean' || file.status === 'quarantined');
  const base = `/api/projects/${projectId}`;
  function close() {
    if (!pending.current) onClose();
  }
  async function publish() {
    if (!ready || uploading || pending.current) return;
    pending.current = true;
    setSaving(true);
    setError('');
    try {
      if (attempt.current?.documentId !== file.documentId)
        attempt.current = { documentId: file.documentId, key: crypto.randomUUID() };
      const response = await fetch(`${base}/documents`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': attempt.current.key },
        body: JSON.stringify({ documentId: file.documentId, kind: 'acceptance_evidence' }),
      });
      const body: unknown = await response.json();
      if (!response.ok) {
        setError(
          body && typeof body === 'object' && 'error' in body && typeof body.error === 'string'
            ? body.error
            : 'Could not share the file.',
        );
        return;
      }
      onPublished(PortalSharedDocumentSchema.parse(body));
    } catch {
      setError('Could not confirm that the evidence was shared. Try again.');
    } finally {
      pending.current = false;
      setSaving(false);
    }
  }
  return (
    <PortalDialog
      open
      closeOnOutsideClick={false}
      onClose={close}
      title="Upload evidence"
      description={`Share delivery evidence for ${projectName}.`}
      footer={
        <>
          <Button variant="secondary" disabled={saving} onClick={close}>
            Cancel
          </Button>
          <Button disabled={!ready || uploading || saving} onClick={() => void publish()}>
            {saving ? 'Sharing…' : 'Share evidence'}
          </Button>
        </>
      }
    >
      <DirectFileUpload
        endpoint={`${base}/files/project_shared_document/${projectId}`}
        label="Delivery evidence"
        files={files}
        onChange={setFiles}
        onBusyChange={setUploading}
        disabled={saving}
      />
      {error && (
        <Alert tone="error" role="alert">
          {error}
        </Alert>
      )}
    </PortalDialog>
  );
}
