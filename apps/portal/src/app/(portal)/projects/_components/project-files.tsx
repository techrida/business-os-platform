'use client';

import {
  PortalSharedDocumentSchema,
  type PortalDisplay,
  type PortalSharedDocument,
} from '@bos/contracts';
import { kathmanduDateString } from '@bos/locale';
import { useRef, useState } from 'react';

import { Alert } from '@/components/portal/alert';
import { Field } from '@/components/portal/field';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Select } from '@/components/ui/select';
import { displayFormat } from '@/lib/display';

import { DirectFileUpload, type UploadedFileItem } from './direct-file-upload';
import { PortalDialog } from './portal-dialog';
import { ProjectFilePreviewDialog } from './project-file-preview';
import { postProject, projectWriteKey } from './project-write';
import s from './project.module.css';

const kinds = {
  purchase_order: 'Purchase order',
  acceptance_evidence: 'Acceptance',
  change_request_file: 'Change request',
  uat_feedback: 'UAT feedback',
  deliverable: 'Deliverable',
  other: 'Other',
} satisfies Record<PortalSharedDocument['kind'], string>;

function ShareFile({
  projectId,
  close,
  onShared,
}: {
  projectId: string;
  close: () => void;
  onShared: (item: PortalSharedDocument) => void;
}) {
  const [kind, setKind] = useState('other');
  const [files, setFiles] = useState<UploadedFileItem[]>([]);
  const [uploading, setUploading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef(false);
  const [keyFor] = useState(projectWriteKey);
  const file = files[0];
  const ready = file?.status === 'clean';
  const base = `/api/projects/${projectId}`;
  async function share() {
    if (pending.current || uploading || !ready) return;
    pending.current = true;
    setSaving(true);
    setError('');
    try {
      const body = { kind, documentId: file.documentId };
      onShared(
        await postProject(base + '/documents', body, PortalSharedDocumentSchema, keyFor(body)),
      );
      close();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The file could not be shared.');
    } finally {
      pending.current = false;
      setSaving(false);
    }
  }
  return (
    <PortalDialog
      open
      closeOnOutsideClick={false}
      onClose={() => {
        if (!pending.current) close();
      }}
      title="Share file"
      footer={
        <>
          <Button variant="secondary" disabled={saving} onClick={close}>
            Cancel
          </Button>
          <Button disabled={saving || uploading || !ready} onClick={() => void share()}>
            {saving ? 'Sharing…' : 'Share file'}
          </Button>
        </>
      }
    >
      <div className={s.stack}>
        <Field label="File category">
          {(control) => (
            <Select
              {...control}
              disabled={saving}
              value={kind}
              onChange={(event) => setKind(event.target.value)}
              options={Object.entries(kinds).map(([value, label]) => ({ value, label }))}
            />
          )}
        </Field>
        <DirectFileUpload
          projectId={projectId}
          label="File"
          endpoint={base + '/files/project_shared_document/' + projectId}
          files={files}
          disabled={saving}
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

export function ProjectFiles({
  projectId,
  documents,
  display,
  canShare,
  onShared,
}: {
  projectId: string;
  documents: PortalSharedDocument[];
  display: PortalDisplay;
  canShare: boolean;
  onShared: (item: PortalSharedDocument) => void;
}) {
  const [open, setOpen] = useState(false);
  // Closed for good once its grant goes: a later refresh that restores the grant does not reopen it, empty.
  if (open && !canShare) setOpen(false);
  return (
    <div className={s.stack}>
      <div className={s.heading}>
        <h2>Files</h2>
        {canShare && (
          <Button activity="pt.projects.share" onClick={() => setOpen(true)}>
            Share file
          </Button>
        )}
      </div>
      {!documents.length && <EmptyState title="No shared files yet" headingLevel={3} />}
      {documents.map((doc) => {
        const url = `/api/projects/${projectId}/documents/${doc.documentId}`;
        return (
          <Card as="article" key={doc.id} className={s.record}>
            <div className={s.heading}>
              <h3>{doc.fileName}</h3>
              <Badge>{kinds[doc.kind]}</Badge>
            </div>
            <div className={s.heading}>
              <p className={s.secondary}>
                Shared by {doc.sharedBy === 'customer' ? 'Customer' : 'Team'} ·{' '}
                <time dateTime={doc.createdAt}>
                  {displayFormat(display).day(kathmanduDateString(new Date(doc.createdAt)))}
                </time>
              </p>
              <ProjectFilePreviewDialog
                name={doc.fileName}
                previewUrl={url + '/preview'}
                downloadUrl={url + '/download'}
                label="Preview"
              />
            </div>
          </Card>
        );
      })}
      {open && <ShareFile projectId={projectId} close={() => setOpen(false)} onShared={onShared} />}
    </div>
  );
}
