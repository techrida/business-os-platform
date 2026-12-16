import { randomUUID } from 'node:crypto';

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { Alert } from '@/components/ui/alert';
import { Breadcrumb, Page } from '@/components/ui/page';
import { Panel } from '@/components/ui/panel';
import { RecordApprovalPanel } from '@/components/ui/record-approval-panel';
import { RecordComments } from '@/components/ui/record-comments/record-comments';
import { ApiError } from '@/lib/api';
import { getContract, getSignerCandidates } from '@/lib/api-contracts';
import { getSetting } from '@/lib/api-admin';
import { requireStaffSession } from '@/lib/bff';
import { getNumberSystems } from '@/lib/display-settings';
import { getPermissionCheck } from '@/lib/live-permissions';
import { loadRecordApproval } from '@/lib/record-approval.server';
import { ViewDocument } from '@/components/ui/view-document';

import { ClauseEditor } from '../_components/clause-editor';
import { ContractActions } from '../_components/contract-actions';
import { ContractEditorGuard } from '../_components/contract-editor-guard';
import { ContractHeader } from '../_components/contract-header';
import { ContractPdf } from '../_components/contract-pdf';
import styles from '../_components/contracts.module.css';
import { SignersCard } from '../_components/signers-card';
import { SignatureEventLog } from '../_components/signature-event-log';
import { VersionList } from '../_components/version-list';

export const metadata: Metadata = { title: 'Contract · Business OS' };
export const dynamic = 'force-dynamic';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function ContractPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ created?: string; saved?: string }>;
}) {
  const [{ id }, query] = await Promise.all([params, searchParams]);
  if (!UUID.test(id)) notFound();
  const session = await requireStaffSession(`/contracts/${id}`);
  const contract = await getContract(session, id).catch((err: unknown) => {
    if (err instanceof ApiError && (err.status === 404 || err.status === 403)) notFound();
    throw err;
  });
  const [allowed, numberSystems, approval, candidates, signingSetting] = await Promise.all([
    getPermissionCheck(session),
    getNumberSystems(),
    loadRecordApproval(session, contract.currentVersion.approvalRequestId),
    contract.can.send
      ? getSignerCandidates(session, contract.id).catch(() => null)
      : Promise.resolve(null),
    getSetting(session, 'outbound.contract_signing').catch(() => null),
  ]);
  const version = contract.currentVersion;
  const signingOff = signingSetting?.value === false && version.status === 'approved';
  return (
    <ContractEditorGuard key={version.id}>
      <Page className={styles.stack}>
        <Breadcrumb
          items={[{ label: 'Contracts', href: '/contracts' }, { label: contract.number }]}
        />
        {query.created === '1' ? (
          <Alert tone="success" role="status">
            Contract created.
          </Alert>
        ) : null}
        {query.saved === '1' ? (
          <Alert tone="success" role="status">
            Saved.
          </Alert>
        ) : null}
        <ContractHeader
          contract={contract}
          numberSystems={numberSystems}
          actions={
            <>
              {signingOff ? (
                <Alert tone="info">
                  Signing in the app is switched off. Record a signed copy instead.
                </Alert>
              ) : null}
              <ContractActions
                contract={contract}
                candidates={candidates}
                idempotencyKey={randomUUID()}
              />
            </>
          }
        />
        {version.approvalRequestId !== null ? (
          <RecordApprovalPanel
            approval={approval.approval}
            canDecide={approval.canDecide}
            idempotencyKey={randomUUID()}
            reloadHref={`/contracts/${id}`}
          />
        ) : null}
        <Panel title="Clauses">
          <ClauseEditor
            key={version.id}
            contractId={id}
            version={version}
            editable={contract.can.edit}
            idempotencyKey={randomUUID()}
          />
        </Panel>
        <Panel title="Document">
          <ContractPdf
            contractId={id}
            number={contract.number}
            version={version}
            retry={allowed('contract.draft')}
          />
          {version.signedCopyDocumentId !== null ? (
            <ViewDocument
              name={contract.number + '-v' + version.versionNo + '-signed.pdf'}
              previewUrl={'/contracts/' + id + '/versions/' + version.id + '/signed-copy/preview'}
              downloadUrl={'/contracts/' + id + '/versions/' + version.id + '/signed-copy'}
              label="View signed copy"
              variant="link"
              withDownload
              downloadInApp
            />
          ) : version.status === 'signed' && version.signedVia === 'in_app' ? (
            <p>The signed copy is being prepared. Reload the page in a minute.</p>
          ) : null}
        </Panel>
        {contract.signatureRequest !== null ? (
          <>
            <Panel title="Signers">
              <SignersCard request={contract.signatureRequest} />
            </Panel>
            <Panel title="Activity">
              <SignatureEventLog events={contract.signatureRequest.events} />
            </Panel>
          </>
        ) : null}
        <Panel title="Versions">
          <VersionList versions={contract.versions} currentId={version.id} />
        </Panel>
        <RecordComments subjectType="contract" subjectId={id} />
      </Page>
    </ContractEditorGuard>
  );
}
