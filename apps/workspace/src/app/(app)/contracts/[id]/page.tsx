import { randomUUID } from 'node:crypto';

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { Alert } from '@/components/ui/alert';
import { Breadcrumb, Page } from '@/components/ui/page';
import { Panel } from '@/components/ui/panel';
import { RecordApprovalPanel } from '@/components/ui/record-approval-panel';
import { RecordComments } from '@/components/ui/record-comments/record-comments';
import { ApiError } from '@/lib/api';
import { getContract } from '@/lib/api-contracts';
import { requireStaffSession } from '@/lib/bff';
import { getNumberSystems } from '@/lib/display-settings';
import { getPermissionCheck } from '@/lib/live-permissions';
import { loadRecordApproval } from '@/lib/record-approval.server';

import { ClauseEditor } from '../_components/clause-editor';
import { ContractActions } from '../_components/contract-actions';
import { ContractEditorGuard } from '../_components/contract-editor-guard';
import { ContractHeader } from '../_components/contract-header';
import { ContractPdf } from '../_components/contract-pdf';
import styles from '../_components/contracts.module.css';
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
  const [allowed, numberSystems, approval] = await Promise.all([
    getPermissionCheck(session),
    getNumberSystems(),
    loadRecordApproval(session, contract.currentVersion.approvalRequestId),
  ]);
  const version = contract.currentVersion;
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
          actions={<ContractActions contract={contract} idempotencyKey={randomUUID()} />}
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
        </Panel>
        <Panel title="Versions">
          <VersionList versions={contract.versions} currentId={version.id} />
        </Panel>
        <RecordComments subjectType="contract" subjectId={id} />
      </Page>
    </ContractEditorGuard>
  );
}
