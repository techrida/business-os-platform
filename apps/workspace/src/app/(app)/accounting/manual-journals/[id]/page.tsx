import { randomUUID } from 'node:crypto';

import type { GlAccountDto, ManualJournalDetailDto } from '@bos/contracts';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { isGuid } from '@/components/p2/customers/format';
import { fileOf } from '@/components/p2/crm/verification-file';
import { Alert } from '@/components/ui/alert';
import { HubLayout } from '@/components/ui/hub-layout';
import { RecordApprovalPanel } from '@/components/ui/record-approval-panel';
import { getPmDocument } from '@/lib/api-pm';
import { getManualJournal } from '@/lib/api-gl-manual-journals';
import { listGlAccounts } from '@/lib/api-gl';
import { ApiError } from '@/lib/api';
import { requireStaffSession } from '@/lib/bff';
import { getNumberSystems } from '@/lib/display-settings';
import { getPermissionCheck } from '@/lib/live-permissions';
import { loadRecordApproval } from '@/lib/record-approval.server';

import { ManualJournalCommandButtons, ManualJournalForm } from '../_components/manual-journal-form';
import {
  ManualJournalView,
  type ManualJournalAttachment,
} from '../_components/manual-journal-view';
import { manualJournalFailure } from '../_lib/failure';

export const metadata: Metadata = { title: 'Manual journal · Business OS' };
export const dynamic = 'force-dynamic';

const LIST_PATH = '/accounting/manual-journals';

export default async function ManualJournalPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isGuid(id)) notFound();
  const path = `${LIST_PATH}/${id}`;
  const session = await requireStaffSession(path);
  const can = await getPermissionCheck(session);
  const canPrepare = can('gl.journal.prepare');
  const canRead = canPrepare || can('gl.journal.read');
  const numberSystemsPromise = getNumberSystems();
  let journal: ManualJournalDetailDto | null = null;
  let accounts: GlAccountDto[] = [];
  let problem: ReturnType<typeof manualJournalFailure> | null = null;
  let approval: Awaited<ReturnType<typeof loadRecordApproval>> | null = null;
  let attachments: ManualJournalAttachment[] = [];
  let attachmentFailures = 0;

  if (canRead) {
    try {
      journal = await getManualJournal(session, id);
      if (journal.approvalRequestId !== null) {
        approval = await loadRecordApproval(session, journal.approvalRequestId);
      }
      if (journal.status === 'draft' && canPrepare && journal.reversesManualJournalId === null) {
        accounts = await listGlAccounts(session, { postable: 'true', status: 'active' });
      }
      const loadedFiles = await Promise.all(
        journal.attachmentDocumentIds.map(async (documentId) => {
          try {
            const document = await getPmDocument(session, documentId);
            return { file: fileOf(document), failed: false };
          } catch {
            return { file: null, failed: true };
          }
        }),
      );
      attachments = loadedFiles.flatMap(({ file }) => (file === null ? [] : [file]));
      attachmentFailures = loadedFiles.filter(({ failed }) => failed).length;
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) notFound();
      problem = manualJournalFailure(err, 'load');
    }
  }

  const numberSystems = await numberSystemsPromise;
  return (
    <HubLayout entryId="finance.ledger" title="Manual journal" activeHref={LIST_PATH} can={can}>
      {!canRead ? (
        <Alert tone="info" role="alert" title="Your roles do not include manual journals." />
      ) : problem !== null ? (
        <Alert
          tone={problem.status === 403 ? 'info' : 'error'}
          role="alert"
          title="This manual journal did not load."
          actions={problem.reload ? <a href={path}>Reload this journal</a> : null}
        >
          {problem.message}
        </Alert>
      ) : journal === null ? null : (
        <div style={{ display: 'grid', gap: 20 }}>
          {journal.status === 'draft' && canPrepare && journal.reversesManualJournalId === null ? (
            <>
              <ManualJournalForm
                mode="edit"
                journal={journal}
                accounts={accounts}
                idempotencyKey={randomUUID()}
              />
              <ManualJournalCommandButtons
                journal={journal}
                submitKey={randomUUID()}
                discardKey={randomUUID()}
              />
            </>
          ) : (
            <ManualJournalView
              journal={journal}
              canPrepare={canPrepare}
              numberSystems={numberSystems}
              attachments={attachments}
              reverseKey={randomUUID()}
            />
          )}
          {approval !== null ? (
            <RecordApprovalPanel
              approval={approval.approval}
              canDecide={approval.canDecide}
              idempotencyKey={randomUUID()}
              reloadHref={path}
              title="Approval"
            />
          ) : null}
          {attachmentFailures > 0 ? (
            <Alert tone="error" role="alert" title="Some attachments did not load.">
              Reload the journal to try those files again.
            </Alert>
          ) : null}
        </div>
      )}
    </HubLayout>
  );
}
