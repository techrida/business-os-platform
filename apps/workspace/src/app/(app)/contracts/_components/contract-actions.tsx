'use client';

import type { ContractDto } from '@bos/contracts';
import { useActionState, useEffect, useRef } from 'react';

import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/dialog';

import {
  discardContractAction,
  submitContractAction,
  type ContractActionState,
} from '../[id]/actions';
import { useContractEditorGuard } from './contract-editor-guard';
import styles from './contracts.module.css';
import { ReviseDialog } from './revise-dialog';
import { TerminateDialog } from './terminate-dialog';

/**
 * The buttons of the contract page. Each shows only when the API said the person may do it (`contract.can`); the
 * signature buttons of the next unit render nothing here. Each form carries the page's key and the row's `version`.
 */
export function ContractActions({
  contract,
  idempotencyKey,
}: {
  contract: ContractDto;
  idempotencyKey: string;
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
