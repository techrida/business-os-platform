'use client';

import type { ContractDto, SignerCandidatesDto } from '@bos/contracts';
import { useActionState, useEffect, useRef } from 'react';

import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/dialog';

import {
  discardContractAction,
  submitContractAction,
  type ContractActionState,
} from '../[id]/actions';
import { remindAction, type SigningActionState } from '../[id]/signing-actions';
import { useContractEditorGuard } from './contract-editor-guard';
import styles from './contracts.module.css';
import { ReviseDialog } from './revise-dialog';
import { CountersignDialog } from './countersign-dialog';
import { SendForSignatureDialog } from './send-for-signature-dialog';
import { SignedCopyDialog } from './signed-copy-dialog';
import { TerminateDialog } from './terminate-dialog';
import { VoidRequestDialog } from './void-request-dialog';

/**
 * The buttons of the contract page. Each shows only when the API said the person may do it (`contract.can`); the
 * signature buttons of the next unit render nothing here. Each form carries the page's key and the row's `version`.
 */
export function ContractActions({
  contract,
  idempotencyKey,
  candidates = null,
}: {
  contract: ContractDto;
  idempotencyKey: string;
  candidates?: SignerCandidatesDto | null;
}) {
  const { can, currentVersion: version } = contract;
  const { editorBlocked } = useContractEditorGuard();
  const blockedReason = editorBlocked
    ? 'Save the clauses before changing the contract.'
    : undefined;
  return (
    <div className={styles.actions}>
      <SubmitForm
        key={version.id}
        canSubmit={can.submit}
        contractId={contract.id}
        versionId={version.id}
        expectedVersion={version.version}
        idempotencyKey={idempotencyKey}
      />
      {can.revise && editorBlocked ? (
        <Button variant="secondary" disabledReason={blockedReason}>
          Revise
        </Button>
      ) : can.revise ? (
        <ReviseDialog
          contractId={contract.id}
          number={contract.number}
          version={contract.version}
          idempotencyKey={idempotencyKey}
        />
      ) : null}
      {can.send && candidates !== null ? (
        <SendForSignatureDialog
          contract={contract}
          candidates={candidates}
          idempotencyKey={idempotencyKey}
        />
      ) : null}
      {can.countersign && contract.signatureRequest !== null ? (
        <CountersignButton
          contractId={contract.id}
          request={contract.signatureRequest}
          idempotencyKey={idempotencyKey}
        />
      ) : null}
      {can.remind && contract.signatureRequest !== null ? (
        <ReminderForm
          contractId={contract.id}
          requestId={contract.signatureRequest.id}
          idempotencyKey={idempotencyKey}
        />
      ) : null}
      {can.voidRequest && contract.signatureRequest !== null ? (
        <VoidRequestDialog
          contractId={contract.id}
          request={contract.signatureRequest}
          idempotencyKey={idempotencyKey}
        />
      ) : null}
      {can.recordSignedCopy ? (
        <SignedCopyDialog contract={contract} idempotencyKey={idempotencyKey} />
      ) : null}
      {can.discard ? (
        <DiscardDraft
          contractId={contract.id}
          versionId={version.id}
          expectedVersion={version.version}
          idempotencyKey={idempotencyKey}
        />
      ) : null}
      {can.terminate && editorBlocked ? (
        <Button variant="secondary" disabledReason={blockedReason}>
          Terminate
        </Button>
      ) : can.terminate ? (
        <TerminateDialog
          contractId={contract.id}
          number={contract.number}
          version={contract.version}
          idempotencyKey={idempotencyKey}
        />
      ) : null}
    </div>
  );
}

function CountersignButton({
  contractId,
  request,
  idempotencyKey,
}: {
  contractId: string;
  request: NonNullable<ContractDto['signatureRequest']>;
  idempotencyKey: string;
}) {
  const signer = request.signers.find((row) => row.isCaller && row.status === 'pending');
  if (!signer) return null;
  return (
    <CountersignDialog
      contractId={contractId}
      request={request}
      signerId={signer.id}
      idempotencyKey={idempotencyKey}
    />
  );
}

function ReminderForm({
  contractId,
  requestId,
  idempotencyKey,
}: {
  contractId: string;
  requestId: string;
  idempotencyKey: string;
}) {
  const [state, formAction, pending] = useActionState<SigningActionState, FormData>(remindAction, {
    key: idempotencyKey,
  });
  return (
    <form noValidate action={formAction}>
      <input type="hidden" name="contractId" value={contractId} />
      <input type="hidden" name="requestId" value={requestId} />
      <input type="hidden" name="idempotencyKey" value={state.key} />
      <Button type="submit" variant="secondary" disabled={pending}>
        {pending ? 'Sending…' : 'Send reminder'}
      </Button>
      {state.saved ? (
        <p className={styles.status} role="status">
          {state.saved}
        </p>
      ) : null}
      {state.error ? (
        <Alert tone="error" role="alert">
          {state.error}
        </Alert>
      ) : null}
    </form>
  );
}

interface RowProps {
  contractId: string;
  versionId: string;
  expectedVersion: number;
  idempotencyKey: string;
}

function SubmitForm({
  contractId,
  versionId,
  expectedVersion,
  idempotencyKey,
  canSubmit,
}: RowProps & { canSubmit: boolean }) {
  const [state, formAction, pending] = useActionState<ContractActionState, FormData>(
    submitContractAction,
    { key: idempotencyKey },
  );
  const { editorBlocked, setActionPending } = useContractEditorGuard();
  useEffect(() => {
    setActionPending(pending);
  }, [pending, setActionPending]);
  useEffect(() => () => setActionPending(false), [setActionPending]);
  // Retain the response when revalidation removes the Submit capability.
  if (!canSubmit && !state.saved && !state.error) return null;
  return (
    <form
      noValidate
      action={formAction}
      onSubmit={(e) => {
        if (editorBlocked) e.preventDefault();
      }}
    >
      {canSubmit ? (
        <>
          <input type="hidden" name="contractId" value={contractId} />
          <input type="hidden" name="versionId" value={versionId} />
          <input type="hidden" name="expectedVersion" value={expectedVersion} />
          <input type="hidden" name="idempotencyKey" value={state.key} />
          <Button
            type="submit"
            disabled={pending}
            disabledReason={editorBlocked ? 'Save the clauses before submitting.' : undefined}
            aria-busy={pending || undefined}
          >
            {pending ? 'Submitting…' : 'Submit'}
          </Button>
        </>
      ) : null}
      {state.saved ? (
        <p className={styles.status} role="status">
          {state.saved}
        </p>
      ) : null}
      {state.error ? (
        <Alert
          tone="error"
          role="alert"
          actions={state.reload ? <a href={`/contracts/${contractId}`}>Reload</a> : null}
        >
          {state.error}
        </Alert>
      ) : null}
    </form>
  );
}

function DiscardDraft({ contractId, versionId, expectedVersion, idempotencyKey }: RowProps) {
  const [state, formAction, pending] = useActionState<ContractActionState, FormData>(
    discardContractAction,
    { key: idempotencyKey },
  );
  const { editorBlocked } = useContractEditorGuard();
  const formRef = useRef<HTMLFormElement>(null);
  return (
    <form noValidate ref={formRef} action={formAction}>
      <input type="hidden" name="contractId" value={contractId} />
      <input type="hidden" name="versionId" value={versionId} />
      <input type="hidden" name="expectedVersion" value={expectedVersion} />
      <input type="hidden" name="idempotencyKey" value={state.key} />
      <ConfirmDialog
        trigger={
          <Button
            variant="secondary"
            disabled={pending}
            disabledReason={editorBlocked ? 'Save the clauses before discarding.' : undefined}
          >
            Discard draft
          </Button>
        }
        title="Discard this draft?"
        description="The contract is cancelled. This cannot be undone."
        confirmLabel="Discard draft"
        destructive
        onConfirm={() => {
          if (!editorBlocked) formRef.current?.requestSubmit();
        }}
      />
      {state.error ? (
        <Alert
          tone="error"
          role="alert"
          actions={state.reload ? <a href={`/contracts/${contractId}`}>Reload</a> : null}
        >
          {state.error}
        </Alert>
      ) : null}
    </form>
  );
}
