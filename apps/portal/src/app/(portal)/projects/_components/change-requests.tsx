'use client';

import {
  PortalChangeRequestSchema,
  type PortalChangeRequest,
  type PortalDisplay,
} from '@bos/contracts';
import { useRef, useState } from 'react';

import { Alert } from '@/components/portal/alert';
import { Field, Input, Textarea } from '@/components/portal/field';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Tooltip } from '@/components/ui/tooltip';
import { displayFormat } from '@/lib/display';

import styles from './change-requests.module.css';
import { DirectFileUpload, type UploadedFileItem } from './direct-file-upload';
import { PortalDialog } from './portal-dialog';
import { postProject, projectWriteKey } from './project-write';

interface Props {
  projectId: string;
  requests: PortalChangeRequest[];
  canSubmitCr: boolean;
  canApproveCr: boolean;
  completed: boolean;
  display?: PortalDisplay;
  onChange: (updated: PortalChangeRequest) => void;
  notify: (message: string) => void;
}

const statuses = {
  submitted: ['Submitted', 'info'],
  under_review: ['Under review', 'info'],
  awaiting_your_approval: ['Needs approval', 'warning'],
  approved: ['Approved', 'success'],
  rejected: ['Rejected', 'error'],
  withdrawn: ['Withdrawn', 'neutral'],
} as const;

export function ChangeRequests({
  projectId,
  requests,
  onChange,
  canSubmitCr,
  canApproveCr,
  completed,
  notify,
  display,
}: Props) {
  const [open, setOpen] = useState<'submit' | PortalChangeRequest | null>(null);
  const { money } = displayFormat(display);
  return (
    <div className={styles.stack}>
      {canSubmitCr && !completed && (
        <Button aria-haspopup="dialog" onClick={() => setOpen('submit')}>
          Submit change request
        </Button>
      )}
      {requests.length === 0 && <EmptyState title="No change requests yet" headingLevel={3} />}
      {requests.map((cr) => {
        const [label, tone] = statuses[cr.status];
        return (
          <Card as="article" className={styles.request} key={cr.id}>
            <div className={styles.row}>
              <span className={styles.number}>{cr.number}</span>
              <Badge tone={tone}>{label}</Badge>
            </div>
            <h3>{cr.title}</h3>
            {cr.description && <p className={styles.description}>{cr.description}</p>}
            <dl className={styles.facts}>
              {cr.priced && cr.amount && cr.currency && (
                <div>
                  <dt>Price impact</dt>
                  <dd>
                    {money(cr.amount, cr.currency)}
                    {cr.amount.startsWith('-') ? ' reduction' : ''}
                  </dd>
                </div>
              )}
              {cr.timelineImpactDays !== null && (
                <div>
                  <dt>Timeline impact</dt>
                  <dd>
                    {cr.timelineImpactDays > 0 ? '+' : ''}
                    {cr.timelineImpactDays} {Math.abs(cr.timelineImpactDays) === 1 ? 'day' : 'days'}
                  </dd>
                </div>
              )}
            </dl>
            {cr.requiresSignedAddendum && <Badge tone="warning">Signed addendum required</Badge>}
            {cr.status === 'awaiting_your_approval' &&
              (canApproveCr ? (
                <Button
                  size="small"
                  variant="secondary"
                  aria-haspopup="dialog"
                  onClick={() => setOpen(cr)}
                >
                  Approve or reject
                </Button>
              ) : (
                <Tooltip content="Only a company administrator can approve or reject change requests.">
                  <Button size="small" variant="secondary" aria-disabled="true">
                    Approve or reject
                  </Button>
                </Tooltip>
              ))}
          </Card>
        );
      })}
      {open !== null && (
        <ChangeRequestDialog
          projectId={projectId}
          request={open === 'submit' ? null : open}
          onClose={() => setOpen(null)}
          onSaved={(updated) => {
            onChange(updated);
            notify(
              open === 'submit' ? 'Change request submitted.' : 'Change request decision recorded.',
            );
            setOpen(null);
          }}
        />
      )}
    </div>
  );
}

function ChangeRequestDialog({
  projectId,
  request,
  onSaved,
  onClose,
}: {
  projectId: string;
  request: PortalChangeRequest | null;
  onSaved: (updated: PortalChangeRequest) => void;
  onClose: () => void;
}) {
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [reason, setReason] = useState('');
  const [decision, setDecision] = useState<'approve' | 'reject'>('approve');
  const [comment, setComment] = useState('');
  const [files, setFiles] = useState<UploadedFileItem[]>([]);
  const [uploading, setUploading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef(false);
  const [writeKey] = useState(projectWriteKey);
  const project = `/api/projects/${projectId}`;
  const endpoint = `${project}/change-requests`;
  const validFiles = files.every(
    (file) => file.status === 'clean' || file.status === 'quarantined',
  );
  const canSubmit = request
    ? decision === 'reject'
      ? Boolean(comment.trim())
      : validFiles && (!request.requiresSignedAddendum || files.length > 0)
    : validFiles && Boolean(title.trim() && description.trim() && reason.trim());
  const close = () => {
    if (!pending.current) onClose();
  };

  async function save() {
    if (!canSubmit || uploading || pending.current) return;
    pending.current = true;
    setSaving(true);
    setError('');
    try {
      if (request) {
        const updated = await postProject(
          `${endpoint}/${request.id}/decision`,
          {
            expectedVersion: request.version,
            decision,
            comment: comment.trim(),
            signedAddendumDocumentId:
              decision === 'approve' ? (files[0]?.documentId ?? null) : null,
          },
          PortalChangeRequestSchema,
        );
        onSaved(updated);
      } else {
        const body = {
          title: title.trim(),
          description: description.trim(),
          reason: reason.trim(),
          documentIds: files.map((file) => file.documentId),
        };
        onSaved(await postProject(endpoint, body, PortalChangeRequestSchema, writeKey(body)));
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The change request could not be saved.');
    } finally {
      pending.current = false;
      setSaving(false);
    }
  }

  return (
    <PortalDialog
      open
      onClose={close}
      title={request ? 'Approve or reject change request' : 'Submit change request'}
      description={request ? `${request.number} · ${request.title}` : undefined}
      footer={
        <>
          <Button variant="secondary" onClick={close} disabled={saving}>
            Cancel
          </Button>
          <Button disabled={!canSubmit || uploading || saving} onClick={() => void save()}>
            {saving ? 'Saving…' : request ? 'Record decision' : 'Submit request'}
          </Button>
        </>
      }
    >
      <div className={styles.form}>
        {request ? (
          <>
            <div className={styles.row} role="group" aria-label="Decision">
              {(['approve', 'reject'] as const).map((value) => (
                <Button
                  key={value}
                  variant={decision === value ? 'primary' : 'secondary'}
                  aria-pressed={decision === value}
                  disabled={saving || uploading}
                  onClick={() => {
                    setDecision(value);
                    setError('');
                  }}
                >
                  {value === 'approve' ? 'Approve' : 'Reject'}
                </Button>
              ))}
            </div>
            <Field
              label={decision === 'reject' ? 'Rejection reason' : 'Comment'}
              optional={decision === 'approve'}
            >
              {(control) => (
                <Textarea
                  {...control}
                  required={decision === 'reject'}
                  disabled={saving}
                  maxLength={5000}
                  value={comment}
                  onChange={(e) => setComment(e.target.value)}
                />
              )}
            </Field>
            {decision === 'approve' && (
              <DirectFileUpload
                endpoint={`${project}/files/change_request/${request.id}`}
                label="Signed PO or addendum"
                optional={!request.requiresSignedAddendum}
                {...(request.requiresSignedAddendum && {
                  hint: 'Required because the price change exceeds NPR 100,000 equivalent.',
                })}
                files={files}
                onChange={setFiles}
                onBusyChange={setUploading}
                disabled={saving}
              />
            )}
          </>
        ) : (
          <>
            <Field label="Title">
              {(control) => (
                <Input
                  {...control}
                  required
                  maxLength={200}
                  disabled={saving}
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                />
              )}
            </Field>
            <Field label="Description">
              {(control) => (
                <Textarea
                  {...control}
                  required
                  maxLength={20000}
                  disabled={saving}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                />
              )}
            </Field>
            <Field label="Business justification">
              {(control) => (
                <Textarea
                  {...control}
                  required
                  maxLength={5000}
                  disabled={saving}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                />
              )}
            </Field>
            <DirectFileUpload
              endpoint={`${project}/files/project_shared_document/${projectId}`}
              label="Supporting files"
              multiple
              optional
              maxFiles={20}
              files={files}
              onChange={setFiles}
              onBusyChange={setUploading}
              disabled={saving}
            />
          </>
        )}
        {error && (
          <Alert tone="error" role="alert">
            {error}
          </Alert>
        )}
      </div>
    </PortalDialog>
  );
}
