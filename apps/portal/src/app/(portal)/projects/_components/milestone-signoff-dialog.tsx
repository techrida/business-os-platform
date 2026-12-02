'use client';

import { PortalProjectMilestoneSchema, type PortalProjectMilestone } from '@bos/contracts';
import { useRef, useState } from 'react';

import { Alert } from '@/components/portal/alert';
import { Button } from '@/components/ui/button';

import { DirectFileUpload, type UploadedFileItem } from './direct-file-upload';
import styles from './milestone-signoff-dialog.module.css';
import { PortalDialog } from './portal-dialog';

interface Props {
  projectId: string;
  projectName: string;
  milestone: PortalProjectMilestone;
  open: boolean;
  onClose: () => void;
  onSignedOff: (updated: PortalProjectMilestone) => void;
}

export function MilestoneSignoffDialog({ open, ...props }: Props) {
  return open ? <SignoffForm key={`${props.projectId}/${props.milestone.id}`} {...props} /> : null;
}

function SignoffForm({
  projectId,
  projectName,
  milestone,
  onClose,
  onSignedOff,
}: Omit<Props, 'open'>) {
  const [files, setFiles] = useState<UploadedFileItem[]>([]);
  const [uploading, setUploading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef(false);
  const evidence = files[0];
  // Processing can finish after the upload response. The sign-off endpoint checks the current version.
  const canSubmit = evidence && (evidence.status === 'clean' || evidence.status === 'quarantined');
  const project = `/api/projects/${encodeURIComponent(projectId)}`;

  function close() {
    if (!pending.current) onClose();
  }

  async function confirm() {
    if (pending.current || uploading || !canSubmit) return;
    pending.current = true;
    setSaving(true);
    setError('');
    try {
      const response = await fetch(
        `${project}/milestones/${encodeURIComponent(milestone.id)}/sign-off`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ signoffDocumentId: evidence.documentId }),
        },
      );
      const body: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        setError(
          body && typeof body === 'object' && 'error' in body && typeof body.error === 'string'
            ? body.error
            : 'The milestone could not be signed off.',
        );
        return;
      }
      const updated = PortalProjectMilestoneSchema.parse(body);
      onSignedOff(updated);
      onClose();
    } catch {
      setError('We could not confirm the sign-off. Check the milestone before trying again.');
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
      title="Sign off milestone"
      description={`Confirm that you accept “${milestone.title}” for ${projectName}.`}
      footer={
        <>
          <Button variant="secondary" onClick={close} disabled={saving}>
            Cancel
          </Button>
          <Button disabled={saving || uploading || !canSubmit} onClick={() => void confirm()}>
            {saving ? 'Signing off…' : 'Sign off milestone'}
          </Button>
        </>
      }
    >
      <div className={styles.form}>
        <DirectFileUpload
          endpoint={`${project}/files/project_shared_document/${encodeURIComponent(projectId)}`}
          label="Sign-off evidence"
          hint="Attach the document that records your acceptance."
          disabled={saving}
          files={files}
          onChange={setFiles}
          onBusyChange={setUploading}
        />
        {error && (
          <Alert tone="error" role="alert">
            {error}
          </Alert>
        )}
      </div>
    </PortalDialog>
  );
}
