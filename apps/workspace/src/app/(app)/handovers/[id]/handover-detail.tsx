'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  HANDOVER_CHECKLIST_ITEMS,
  missingHandoverItems,
  handoverNeedsEscalation,
  type HandoverDto,
  type SalesOrderDetail,
} from '@bos/contracts';
import { type FileView, previewHref, downloadHref } from '@/components/p2/crm/verification-file';
import { Page, PageHeader, Breadcrumb } from '@/components/ui/page';
import { Panel } from '@/components/ui/panel';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Textarea } from '@/components/ui/field';
import { MemberPicker, type MemberOption } from '@/components/ui/member-picker';
import { EvidenceUpload } from '@/components/ui/evidence-upload';
import { ViewDocument } from '@/components/ui/view-document';
import { Tooltip } from '@/components/ui/tooltip';
import { toast } from '@/components/ui/toast';
import { command, statusMeta } from '../shared';
import { LinkedContractCard } from '../../sales-orders/[id]/linked-contract-card';
import styles from '../handover.module.css';

const labels = {
  scope: 'Scope',
  exclusions: 'Exclusions',
  commercial_terms: 'Commercial terms',
  payment_plan: 'Payment plan',
  milestones: 'Milestones',
  customer_access: 'Customer access',
  risks: 'Risks',
  dependencies: 'Dependencies',
};

type Props = {
  handover: HandoverDto;
  contract?: SalesOrderDetail['contract'];
  people: MemberOption[];
  files: FileView[];
  availableEvidence: string[];
  orderReference: string;
  canWrite: boolean;
  canUploadEvidence: boolean;
  canSubmit: boolean;
  canDecide: boolean;
  isProposedPm: boolean;
  canReassign: boolean;
};

export function HandoverDetail({
  handover,
  contract = null,
  people,
  files,
  availableEvidence,
  orderReference,
  canWrite,
  canUploadEvidence,
  canSubmit,
  canDecide,
  isProposedPm,
  canReassign,
}: Props) {
  const router = useRouter();
  const [record, setRecord] = useState(handover);
  const [checklist, setChecklist] = useState(() =>
    HANDOVER_CHECKLIST_ITEMS.map(
      (item) =>
        handover.checklist.find((entry) => entry.item === item) ?? {
          item,
          content: '',
          documentIds: [],
        },
    ),
  );
  const [pm, setPm] = useState(handover.proposedProjectManagerUserId ?? '');
  const [busy, setBusy] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const [uploadKey, setUploadKey] = useState(0);
  const [stagedDocument, setStagedDocument] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  useEffect(() => {
    const form = formRef.current;
    if (!form) return;
    const read = () =>
      setStagedDocument(
        Boolean(form.querySelector<HTMLInputElement>('input[name="commercialDocument"]')?.value),
      );
    const observer = new MutationObserver(read);
    observer.observe(form, {
      subtree: true,
      attributes: true,
      attributeFilter: ['value'],
      childList: true,
    });
    read();
    return () => observer.disconnect();
  }, []);
  const decisionKey = useRef<string | null>(null);
  const [dialog, setDialog] = useState<'accept' | 'return' | 'reassign' | null>(null);
  const [reason, setReason] = useState('');
  const [replacement, setReplacement] = useState('');
  const [error, setError] = useState('');
  const [fieldErrors, setFieldErrors] = useState<{
    reason?: string | undefined;
    manager?: string | undefined;
  }>({});
  const decisionFormRef = useRef<HTMLFormElement>(null);
  // Bumped on every refused decision: focus moves to the first field in error.
  const [refusals, setRefusals] = useState(0);
  useEffect(() => {
    if (refusals > 0)
      decisionFormRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [refusals]);
  const editable = canWrite && (record.status === 'draft' || record.status === 'returned');
  const commercial = checklist.find((entry) => entry.item === 'commercial_terms')!;
  const missing = missingHandoverItems(checklist);
  const savedCommercial = record.checklist.find((entry) => entry.item === 'commercial_terms');
  const dirty =
    pm !== (record.proposedProjectManagerUserId ?? '') ||
    checklist.some((entry) => {
      const saved = record.checklist.find((item) => item.item === entry.item);
      return (
        entry.content !== (saved?.content ?? '') ||
        JSON.stringify(entry.documentIds) !== JSON.stringify(saved?.documentIds ?? [])
      );
    });
  const submitReason = missing.length
    ? 'Complete every checklist item before submitting.'
    : !commercial.documentIds.length || !savedCommercial?.documentIds.length
      ? 'Attach and save commercial evidence before submitting.'
      : !pm
        ? 'Choose a proposed Project Manager.'
        : dirty || stagedDocument
          ? 'Save your changes before submitting.'
          : blocked
            ? 'Wait for the evidence upload to finish.'
            : '';
  const path = '/api/handovers/' + record.id;

  function updateEvidence(ids: string[]) {
    setChecklist((entries) =>
      entries.map((entry) =>
        entry.item === 'commercial_terms' ? { ...entry, documentIds: ids } : entry,
      ),
    );
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editable || busy || blocked) return;
    const uploaded = new FormData(event.currentTarget).get('commercialDocument');
    const entries = checklist.map((entry) =>
      entry.item === 'commercial_terms' && typeof uploaded === 'string' && uploaded
        ? { ...entry, documentIds: [...new Set([...entry.documentIds, uploaded])] }
        : entry,
    );
    setBusy(true);
    try {
      const result = await command(path, 'PUT', {
        expectedVersion: record.version,
        checklist: entries,
        proposedProjectManagerUserId: pm || null,
      });
      setRecord(result);
      setChecklist(
        HANDOVER_CHECKLIST_ITEMS.map(
          (item) =>
            result.checklist.find((entry) => entry.item === item) ?? {
              item,
              content: '',
              documentIds: [],
            },
        ),
      );
      setPm(result.proposedProjectManagerUserId ?? '');
      setUploadKey((key) => key + 1);
      toast.success('Draft saved');
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not save draft.');
    } finally {
      setBusy(false);
    }
  }

  async function submit() {
    if (submitReason || busy || !editable || !canSubmit) return;
    setBusy(true);
    try {
      setRecord(await command(path + '/submit', 'POST', { expectedVersion: record.version }));
      toast.success('Handover submitted');
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not submit handover.');
    } finally {
      setBusy(false);
    }
  }

  function openDialog(action: 'accept' | 'return' | 'reassign') {
    setReason('');
    setError('');
    setFieldErrors({});
    setReplacement('');
    decisionKey.current = action === 'reassign' ? null : crypto.randomUUID();
    setDialog(action);
  }
  function closeDialog() {
    decisionKey.current = null;
    setDialog(null);
  }
  async function decide() {
    if (!dialog || busy) return;
    const next: { reason?: string; manager?: string } = {};
    if (dialog !== 'accept' && !reason.trim()) next.reason = 'Enter a reason.';
    if (dialog === 'reassign' && !replacement) next.manager = 'Choose a Project Manager.';
    if (next.reason !== undefined || next.manager !== undefined) {
      setFieldErrors(next);
      setRefusals((n) => n + 1);
      return;
    }
    setFieldErrors({});
    setError('');
    setBusy(true);
    try {
      const result =
        dialog === 'reassign'
          ? await command(path + '/project-manager', 'POST', {
              expectedVersion: record.version,
              projectManagerUserId: replacement,
              reason: reason.trim(),
            })
          : await command(
              path + '/decision',
              'POST',
              {
                decision: dialog,
                expectedVersion: record.version,
                ...(dialog === 'return' ? { reason: reason.trim() } : {}),
              },
              decisionKey.current ?? undefined,
            );
      setRecord(result);
      setPm(result.proposedProjectManagerUserId ?? '');
      toast.success(
        dialog === 'accept'
          ? 'Handover accepted'
          : dialog === 'return'
            ? 'Handover returned'
            : 'Project Manager reassigned',
      );
      closeDialog();
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not complete the request.');
    } finally {
      setBusy(false);
    }
  }

  const meta = statusMeta[record.status];
  const review = record.status === 'submitted' && canDecide && isProposedPm;
  const reassign = canReassign && (record.status === 'submitted' || record.status === 'returned');
  const dialogTitle =
    dialog === 'accept'
      ? 'Accept handover'
      : dialog === 'return'
        ? 'Return handover'
        : 'Reassign PM';
  return (
    <Page>
      <Breadcrumb
        items={[{ label: 'Sales handovers', href: '/handovers' }, { label: orderReference }]}
      />
      <PageHeader
        title={`Handover · ${orderReference}`}
        status={<Badge tone={meta.tone}>{meta.label}</Badge>}
        description="Sales-to-delivery checklist and Project Manager review."
        actions={
          <>
            {editable && (
              <>
                {/* Outside the form in the DOM, so it names the form to submit it through the same save handler. */}
                <Button
                  variant="secondary"
                  type="submit"
                  form="handover-checklist"
                  disabled={busy || blocked}
                >
                  Save Draft
                </Button>
                {canSubmit && (
                  <Tooltip content={submitReason}>
                    <span tabIndex={submitReason ? 0 : undefined}>
                      <Button disabled={busy || !!submitReason} onClick={() => void submit()}>
                        Submit for PM Review
                      </Button>
                    </span>
                  </Tooltip>
                )}
              </>
            )}
            {review && (
              <>
                <Button variant="secondary" disabled={busy} onClick={() => openDialog('return')}>
                  Return Handover
                </Button>
                <Button disabled={busy} onClick={() => openDialog('accept')}>
                  Accept Handover
                </Button>
              </>
            )}
            {reassign && (
              <Button variant="secondary" disabled={busy} onClick={() => openDialog('reassign')}>
                Reassign PM
              </Button>
            )}
          </>
        }
      />
      {handoverNeedsEscalation(record.returnCount) && (
        <Alert tone="warning" title="Escalated handover">
          Returned {record.returnCount} times. PMO and the Operations Head have been alerted.
        </Alert>
      )}
      {record.status === 'returned' && record.returnReason && (
        <Alert tone="warning" title="Return reason">
          {record.returnReason}
        </Alert>
      )}
      {record.status === 'accepted' && record.projectId && (
        <Alert
          tone="success"
          title="Handover accepted"
          actions={<Link href={'/projects/' + record.projectId}>View draft project</Link>}
        >
          The delivery project has been created.
        </Alert>
      )}
      <form
        noValidate
        id="handover-checklist"
        ref={formRef}
        className={styles.stack}
        onSubmit={(event) => {
          void save(event);
        }}
      >
        {contract ? <LinkedContractCard contract={contract} /> : null}
        <Panel title="Proposed Project Manager">
          {editable ? (
            <MemberPicker
              label="Proposed Project Manager"
              people={people}
              value={pm}
              onChange={setPm}
              disabled={busy}
            />
          ) : (
            <p>
              {people.find((person) => person.id === pm)?.name ??
                (pm ? 'Name unavailable' : 'Unassigned')}
            </p>
          )}
        </Panel>
        <Panel title="Handover checklist" description={`${8 - missing.length} / 8 complete`}>
          {checklist.map((entry) => (
            <div key={entry.item} className={styles.entry}>
              {editable ? (
                <Field label={labels[entry.item]}>
                  {(control) => (
                    <Textarea
                      {...control}
                      rows={3}
                      maxLength={20000}
                      value={entry.content}
                      disabled={busy}
                      onChange={(event) =>
                        setChecklist((items) =>
                          items.map((item) =>
                            item.item === entry.item
                              ? { ...item, content: event.target.value }
                              : item,
                          ),
                        )
                      }
                    />
                  )}
                </Field>
              ) : (
                <>
                  <strong>{labels[entry.item]}</strong>
                  <p className={styles.content}>{entry.content || 'Not provided'}</p>
                </>
              )}
              {entry.item === 'commercial_terms' && (
                <>
                  <strong>Supporting documents</strong>
                  {entry.documentIds.length === 0 && (
                    <span className={styles.muted}>No supporting documents attached.</span>
                  )}
                  <ul className={styles.files}>
                    {entry.documentIds.map((id, index) => {
                      const file = files.find((f) => f.documentId === id);
                      return (
                        <li key={id} className={styles.file}>
                          <span>{file?.filename ?? `Document ${index + 1}`}</span>
                          <div className={styles.actions}>
                            {file?.status === 'clean' && (
                              <ViewDocument
                                label="View"
                                name={file.filename}
                                mimeType={file.mimeType}
                                previewUrl={previewHref(file)}
                                downloadUrl={downloadHref(file)}
                                withDownload
                              />
                            )}
                            {!file && <span className={styles.muted}>Preview unavailable</span>}
                            {file && file.status !== 'clean' && (
                              <Badge tone="warning">{file.status}</Badge>
                            )}
                            {editable && (
                              <Button
                                variant="secondary"
                                size="small"
                                disabled={busy}
                                onClick={() =>
                                  updateEvidence(entry.documentIds.filter((doc) => doc !== id))
                                }
                              >
                                Remove
                              </Button>
                            )}
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                  {editable && (
                    <>
                      {availableEvidence
                        .filter((id) => !entry.documentIds.includes(id))
                        .map((id, index) => (
                          <div key={id} className={styles.file}>
                            <span>
                              {files.find((file) => file.documentId === id)?.filename ??
                                `Sales order document ${index + 1}`}
                            </span>
                            <Button
                              variant="secondary"
                              size="small"
                              disabled={busy}
                              onClick={() => updateEvidence([...entry.documentIds, id])}
                            >
                              Attach
                            </Button>
                          </div>
                        ))}
                      <EvidenceUpload
                        key={uploadKey}
                        kind="sales-order"
                        ownerId={record.salesOrderId}
                        name="commercialDocument"
                        label="Upload commercial evidence"
                        hint={
                          canUploadEvidence
                            ? 'Upload a contract, purchase order or signed quotation.'
                            : 'Attach an existing sales order document. Uploading new evidence requires sales order billing access.'
                        }
                        disabled={busy || !canUploadEvidence}
                        onBlockingChange={setBlocked}
                      />
                    </>
                  )}
                </>
              )}
            </div>
          ))}
        </Panel>
      </form>
      <Dialog
        open={dialog !== null}
        onOpenChange={(open) => {
          if (!open) closeDialog();
        }}
        title={dialogTitle}
        locked={busy}
        closeOnOutsideClick={false}
        description={
          dialog === 'accept'
            ? 'Accept the checklist and create a draft delivery project.'
            : dialog === 'return'
              ? 'Explain what Sales needs to revise before resubmitting.'
              : 'Choose the new Project Manager and explain the change.'
        }
        footer={
          <>
            <Button variant="secondary" disabled={busy} onClick={closeDialog}>
              Cancel
            </Button>
            <Button disabled={busy} type="submit" form="handover-decision">
              {dialogTitle}
            </Button>
          </>
        }
      >
        <form
          ref={decisionFormRef}
          noValidate
          id="handover-decision"
          className={styles.stack}
          onSubmit={(event) => {
            event.preventDefault();
            void decide();
          }}
        >
          {dialog === 'reassign' && (
            <Field label="New Project Manager" error={fieldErrors.manager}>
              {(control) => (
                <MemberPicker
                  id={control.id}
                  labelledBy={control['aria-labelledby']}
                  describedBy={control['aria-describedby']}
                  invalid={control['aria-invalid'] === true}
                  people={people}
                  value={replacement}
                  onChange={(next) => {
                    setReplacement(next);
                    setFieldErrors((all) => ({ ...all, manager: undefined }));
                  }}
                  disabled={busy}
                  required
                />
              )}
            </Field>
          )}
          {dialog !== 'accept' && (
            <Field label="Reason" error={fieldErrors.reason}>
              {(control) => (
                <Textarea
                  {...control}
                  value={reason}
                  onChange={(event) => {
                    setReason(event.target.value);
                    setFieldErrors((all) => ({ ...all, reason: undefined }));
                  }}
                  maxLength={2000}
                  disabled={busy}
                />
              )}
            </Field>
          )}
          {error && (
            <Alert tone="error" role="alert">
              {error}
            </Alert>
          )}
        </form>
      </Dialog>
    </Page>
  );
}
