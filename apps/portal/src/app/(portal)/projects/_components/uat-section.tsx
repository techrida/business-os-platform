'use client';

import { PortalUatSessionSchema, type PortalDisplay, type PortalUatSession } from '@bos/contracts';
import { kathmanduDateString } from '@bos/locale';
import { useRouter } from 'next/navigation';
import { useId, useRef, useState, type FormEvent } from 'react';
import { z } from 'zod';

import { Alert } from '@/components/portal/alert';
import { Field, Textarea } from '@/components/portal/field';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Select } from '@/components/ui/select';
import { displayFormat } from '@/lib/display';

import { DirectFileUpload, isProcessing, type UploadedFileItem } from './direct-file-upload';
import { PortalDialog } from './portal-dialog';
import { ProjectFilePreviewDialog } from './project-file-preview';
import { postProject, projectWriteKey } from './project-write';
import styles from './uat.module.css';

const observationResponse = PortalUatSessionSchema.or(
  z.object({ saved: z.literal(true), session: z.null() }),
);

const packageLabels = {
  draft: 'Draft',
  sent_to_customer: 'Sent',
  accepted: 'Accepted',
  accepted_with_observations: 'With notes',
  rejected: 'Rejected',
};
const severityLabels = {
  critical: 'Critical',
  major: 'Major',
  minor: 'Minor',
  cosmetic: 'Cosmetic',
};
const severityTones = {
  critical: 'error',
  major: 'warning',
  minor: 'neutral',
  cosmetic: 'neutral',
} as const;
const observationLabels = { open: 'Open', fixed: 'Fixed', waived: 'Waived', closed: 'Closed' };
const decisionLabels = {
  accept: 'Accept',
  accept_with_observations: 'Accept with Observations',
  reject: 'Reject',
};
type Decision = keyof typeof decisionLabels;
type DialogMode = 'observe' | 'decide';

interface Props {
  projectId: string;
  sessions: PortalUatSession[];
  onChange: (session: PortalUatSession) => void;
  completed: boolean;
  canSignOff: boolean;
  /** Holds `portal.project.comment`, which the observation route needs. */
  canObserve: boolean;
  notify: (message: string) => void;
  display: PortalDisplay;
}

export function UatSection({
  projectId,
  sessions,
  canSignOff,
  canObserve,
  completed,
  display,
  ...actions
}: Props) {
  const [open, setOpen] = useState<{ id: string; mode: DialogMode } | null>(null);
  const openSession = open === null ? undefined : sessions.find((s) => s.id === open.id);
  const openAllowed =
    openSession?.status === 'sent_to_customer' &&
    !completed &&
    (open?.mode === 'observe' ? canObserve : canSignOff);
  // Closed for good once its grant goes: a later refresh that restores the grant does not reopen it, empty.
  if (open !== null && !openAllowed) setOpen(null);
  const { day } = displayFormat(display);
  if (!sessions.length) return <EmptyState title="No UAT packages yet" headingLevel={3} />;

  return (
    <div className={styles.stack}>
      {sessions.map((session) => {
        const awaiting = session.status === 'sent_to_customer' && !completed;
        return (
          <Card as="article" key={session.id} className={styles.stack}>
            <header className={styles.head}>
              <div>
                <div className={styles.line}>
                  <h3>{session.title}</h3>
                  <Badge>{packageLabels[session.status]}</Badge>
                </div>
                {session.milestoneTitle && (
                  <p className={styles.detail}>Milestone: {session.milestoneTitle}</p>
                )}
                {session.sentAt && (
                  <p className={styles.detail}>
                    Sent{' '}
                    <time dateTime={session.sentAt}>
                      {day(kathmanduDateString(new Date(session.sentAt)))}
                    </time>
                  </p>
                )}
              </div>
              {awaiting && (canObserve || canSignOff) && (
                <div className={styles.line}>
                  {canObserve && (
                    <Button
                      variant="secondary"
                      onClick={() => setOpen({ id: session.id, mode: 'observe' })}
                    >
                      Add observation
                    </Button>
                  )}
                  {canSignOff && (
                    <Button onClick={() => setOpen({ id: session.id, mode: 'decide' })}>
                      Record UAT decision
                    </Button>
                  )}
                </div>
              )}
            </header>
            {session.testCases.length > 0 && (
              <section>
                <h4>Test cases</h4>
                <ol className={styles.cases}>
                  {session.testCases.map((item) => (
                    <li key={item.id}>
                      <strong>{item.title}</strong>
                      {item.steps && <p className={styles.detail}>Steps: {item.steps}</p>}
                      {item.expectedResult && (
                        <p className={styles.detail}>Expected result: {item.expectedResult}</p>
                      )}
                    </li>
                  ))}
                </ol>
              </section>
            )}
            {session.observations.length > 0 && (
              <section>
                <h4>Observations</h4>
                <ul className={styles.entries}>
                  {session.observations.map((item) => (
                    <li key={item.id}>
                      <p className={styles.description}>{item.description}</p>
                      <div className={styles.line}>
                        <Badge tone={severityTones[item.severity]}>
                          {severityLabels[item.severity]}
                        </Badge>
                        <Badge>{observationLabels[item.status]}</Badge>
                      </div>
                    </li>
                  ))}
                </ul>
              </section>
            )}
            {session.documents.length > 0 && (
              <section>
                <h4>Package files</h4>
                <ul className={styles.entries}>
                  {session.documents.map((file) => {
                    const url = `/api/projects/${projectId}/documents/${file.documentId}`;
                    return (
                      <li key={file.documentId} className={styles.file}>
                        <span className={styles.line}>
                          <span>{file.fileName}</span>
                          {!file.scanned && <Badge>Not scanned</Badge>}
                        </span>
                        <ProjectFilePreviewDialog
                          name={file.fileName}
                          previewUrl={url + '/preview'}
                          downloadUrl={url + '/download'}
                          label="Preview"
                          ariaLabel={`Preview ${file.fileName}`}
                        />
                      </li>
                    );
                  })}
                </ul>
              </section>
            )}
            {open?.id === session.id && (
              <UatDialog
                key={open.mode}
                session={session}
                mode={open.mode}
                onClose={() => setOpen(null)}
                projectId={projectId}
                {...actions}
              />
            )}
          </Card>
        );
      })}
    </div>
  );
}

type Row = {
  key: string;
  testCaseId: string;
  severity: 'critical' | 'major' | 'minor';
  description: string;
};
const newRow = (): Row => ({
  key: crypto.randomUUID(),
  testCaseId: '',
  severity: 'minor',
  description: '',
});

function ObservationFields({
  row,
  cases,
  onChange,
}: {
  row: Row;
  cases: PortalUatSession['testCases'];
  onChange: (row: Row) => void;
}) {
  return (
    <>
      <Field label="Severity">
        {(control) => (
          <Select
            {...control}
            required
            value={row.severity}
            onChange={(e) => onChange({ ...row, severity: e.target.value as Row['severity'] })}
          >
            <option value="critical">Critical</option>
            <option value="major">Major</option>
            <option value="minor">Minor</option>
          </Select>
        )}
      </Field>
      {cases.length > 0 && (
        <Field label="Test case" optional>
          {(control) => (
            <Select
              {...control}
              value={row.testCaseId}
              onChange={(e) => onChange({ ...row, testCaseId: e.target.value })}
            >
              <option value="">No linked test case</option>
              {cases.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.title}
                </option>
              ))}
            </Select>
          )}
        </Field>
      )}
      <Field label="Description">
        {(control) => (
          <Textarea
            {...control}
            value={row.description}
            required
            maxLength={10000}
            onChange={(e) => onChange({ ...row, description: e.target.value })}
          />
        )}
      </Field>
    </>
  );
}

function UatDialog({
  projectId,
  session,
  mode,
  onClose,
  onChange,
  notify,
}: Pick<Props, 'projectId' | 'onChange' | 'notify'> & {
  session: PortalUatSession;
  mode: DialogMode;
  onClose: () => void;
}) {
  const router = useRouter();
  const formId = useId();
  const observing = mode === 'observe';
  const [decision, setDecision] = useState<Decision>('accept');
  const [rows, setRows] = useState<Row[]>(() => (observing ? [newRow()] : []));
  const [comment, setComment] = useState('');
  const [files, setFiles] = useState<UploadedFileItem[]>([]);
  const [uploading, setUploading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef(false);
  const [observationKey] = useState(projectWriteKey);
  const [reviewedVersion] = useState(session.version);
  const changedSinceOpen = !observing && session.version !== reviewedVersion;
  const base = `/api/projects/${projectId}`;
  const endpoint = `${base}/uat/${session.id}`;
  const needsObservation = !observing && decision !== 'accept' && session.observations.length === 0;
  const commentRequired = !observing && decision === 'reject' && !rows.length;
  const processing = files.some(isProcessing);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (pending.current || uploading || processing) return;
    setError('');
    if (changedSinceOpen) {
      return setError(
        'This UAT package changed while you were reviewing it. Close this dialog and review the latest version.',
      );
    }
    if (needsObservation && !rows.length) {
      return setError(
        decision === 'reject'
          ? 'Add an observation before rejecting.'
          : 'Add an observation before accepting with observations.',
      );
    }
    if (rows.some((row) => !row.description.trim())) return setError('Describe each observation.');
    if (commentRequired && !comment.trim())
      return setError('Explain the rejection or add an observation.');
    if (files.some((file) => file.status !== 'clean'))
      return setError('Remove or replace the rejected file.');
    const observations = rows.map((row) => ({
      testCaseId: row.testCaseId || null,
      severity: row.severity,
      description: row.description.trim(),
    }));
    pending.current = true;
    setSaving(true);
    try {
      if (observing) {
        const body = { ...observations[0], documentIds: files.map((file) => file.documentId) };
        const updated = await postProject(
          `${endpoint}/observations`,
          body,
          observationResponse,
          observationKey(body),
        );
        if ('saved' in updated) {
          notify('Observation saved, but the list could not be reloaded.');
        } else {
          onChange(updated);
          notify('Observation added.');
        }
        router.refresh();
      } else {
        const updated = await postProject(
          `${endpoint}/sign-off`,
          {
            expectedVersion: reviewedVersion,
            decision,
            comment: comment.trim(),
            observations,
            signedDocumentId: files[0]?.documentId ?? null,
          },
          PortalUatSessionSchema,
        );
        onChange(updated);
        notify('UAT decision recorded.');
      }
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The request could not be saved.');
    } finally {
      pending.current = false;
      setSaving(false);
    }
  }

  const close = () => {
    if (!pending.current) onClose();
  };
  return (
    <PortalDialog
      open
      closeOnOutsideClick={false}
      title={observing ? 'Add observation' : 'Record UAT decision'}
      description={session.title}
      onClose={close}
      footer={
        <>
          <Button variant="secondary" disabled={saving} onClick={close}>
            Cancel
          </Button>
          <Button type="submit" form={formId} disabled={saving || uploading || processing}>
            {saving ? 'Saving…' : observing ? 'Save observation' : 'Save decision'}
          </Button>
        </>
      }
    >
      <form id={formId} noValidate onSubmit={(event) => void submit(event)}>
        <fieldset className={styles.fields} disabled={saving}>
          {!observing && (
            <Field label="Decision">
              {(control) => (
                <Select
                  {...control}
                  value={decision}
                  required
                  disabled={saving}
                  onChange={(e) => {
                    const next = e.target.value as Decision;
                    setDecision(next);
                    if (next === 'accept') setRows([]);
                  }}
                >
                  {Object.entries(decisionLabels).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          )}
          {rows.map((row, index) => (
            <div
              key={row.key}
              className={styles.stack}
              role="group"
              aria-label={`Observation ${index + 1}`}
            >
              {!observing && (
                <div className={styles.line}>
                  <strong>Observation {index + 1}</strong>
                  <Button
                    variant="ghost"
                    size="small"
                    aria-label={`Remove observation ${index + 1}`}
                    onClick={() => setRows(rows.filter((item) => item.key !== row.key))}
                  >
                    Remove
                  </Button>
                </div>
              )}
              <ObservationFields
                row={row}
                cases={session.testCases}
                onChange={(changed) =>
                  setRows(rows.map((item) => (item.key === row.key ? changed : item)))
                }
              />
            </div>
          ))}
          {!observing && (
            <>
              {decision !== 'accept' && (
                <Button
                  variant="secondary"
                  disabled={rows.length >= 200}
                  onClick={() => setRows([...rows, newRow()])}
                >
                  Add observation row
                </Button>
              )}
              <Field label="Comment" optional={!commentRequired}>
                {(control) => (
                  <Textarea
                    {...control}
                    required={commentRequired}
                    value={comment}
                    maxLength={5000}
                    onChange={(e) => setComment(e.target.value)}
                  />
                )}
              </Field>
            </>
          )}
          <DirectFileUpload
            projectId={projectId}
            endpoint={`${base}/files/uat_package/${session.id}`}
            multiple={observing}
            maxFiles={observing ? 20 : 1}
            label={observing ? 'Evidence files' : 'UAT sign-off document'}
            optional
            {...(observing
              ? {}
              : {
                  hint: 'Attach the signed UAT document. Required if this UAT sign-off triggers billing.',
                })}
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
        </fieldset>
      </form>
    </PortalDialog>
  );
}
