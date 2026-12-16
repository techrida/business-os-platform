'use client';

import type {
  ExpenseCategoryDto,
  ExpenseClaimDto,
  ExpenseClaimLineDto,
  ExpenseClaimLineInput,
} from '@bos/contracts';
import type { ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { useRef, useState } from 'react';

import {
  cancelClaimAction,
  createClaimDraftAction,
  saveClaimAction,
  submitClaimAction,
} from '@/app/(app)/expenses/actions';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/dialog';
import { Field, Select, Textarea } from '@/components/ui/field';
import { PhoneTaskLayout } from '@/components/ui/phone-task-layout';
import { toast } from '@/components/ui/toast';

import { ClaimLineRow, type ClaimLineDraft } from './claim-line-row';
import { ClaimTotals } from './claim-totals';
import styles from './expenses.module.css';

export interface ClaimFormProps {
  claim: ExpenseClaimDto | null;
  categories: readonly ExpenseCategoryDto[];
  costCenters: readonly { id: string; code: string; name: string }[];
  projects: readonly { id: string; name: string }[];
  today: string;
  /** ClaimForm renders PhoneTaskLayout itself, so its client state can drive the primary action. */
  layout: { title: string; backHref: string; primaryLabel: 'Submit claim' | 'Submit' };
  approvalPanel?: ReactNode;
}

const MAX_LINES = 100;
const NEED_HEADER = 'Enter the purpose and the cost centre first.';

function lineCurrency(code: string): ClaimLineDraft['currency'] {
  const trimmed = code.trim();
  return trimmed === 'INR' || trimmed === 'USD' ? trimmed : 'NPR';
}

function draftOf(line: ExpenseClaimLineDto): ClaimLineDraft {
  return {
    key: line.id,
    id: line.id,
    expenseDate: line.expenseDate,
    categoryId: line.categoryId,
    merchant: line.merchant ?? '',
    paymentMethod: line.paymentMethod,
    currency: lineCurrency(line.currency),
    amount: line.amount,
    taxAmount: line.taxAmount,
    description: line.description,
    costCenterId: line.costCenterId,
    projectId: line.projectId,
    receiptDocumentIds: [...line.receiptDocumentIds],
    amountNpr: line.amountNpr,
    policyFlags: [...line.policyFlags],
  };
}

function emptyLine(today: string): ClaimLineDraft {
  return {
    key: crypto.randomUUID(),
    expenseDate: today,
    categoryId: '',
    merchant: '',
    paymentMethod: 'cash',
    currency: 'NPR',
    amount: '',
    taxAmount: '0',
    receiptDocumentIds: [],
  };
}

/** The line as the API takes it: only its own fields (the body is strict), tax not asked on the phone. */
function inputOf(line: ClaimLineDraft): ExpenseClaimLineInput {
  const merchant = line.merchant.trim();
  return {
    ...(line.id ? { id: line.id } : {}),
    expenseDate: line.expenseDate,
    categoryId: line.categoryId,
    merchant: merchant === '' ? null : merchant,
    paymentMethod: line.paymentMethod,
    currency: line.currency,
    amount: line.amount,
    taxAmount: line.taxAmount,
    ...(line.description !== undefined ? { description: line.description } : {}),
    ...(line.costCenterId !== undefined ? { costCenterId: line.costCenterId } : {}),
    ...(line.projectId !== undefined ? { projectId: line.projectId } : {}),
    receiptDocumentIds: line.receiptDocumentIds,
  };
}

/** The whole create and edit screen of a claim: header, lines with receipts, totals, Save draft and Submit. */
export function ClaimForm({
  claim,
  categories,
  costCenters,
  projects,
  today,
  layout,
  approvalPanel,
}: ClaimFormProps) {
  const router = useRouter();
  const defaultCostCenter =
    costCenters.find((c) => c.code === 'GENERAL')?.id ?? costCenters[0]?.id ?? '';
  const [claimId, setClaimId] = useState<string | null>(claim?.id ?? null);
  const [version, setVersion] = useState<number | null>(claim?.version ?? null);
  const [purpose, setPurpose] = useState(claim?.purpose ?? '');
  const [costCenterId, setCostCenterId] = useState(claim?.costCenterId ?? defaultCostCenter);
  const [projectId, setProjectId] = useState(claim?.projectId ?? '');
  const [lines, setLines] = useState<ClaimLineDraft[]>(() =>
    claim && claim.lines.length > 0 ? claim.lines.map(draftOf) : [emptyLine(today)],
  );
  const [saved, setSaved] = useState<ExpenseClaimDto | null>(claim);
  const [submitKey, setSubmitKey] = useState(() => crypto.randomUUID());
  const [message, setMessage] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  // Handlers await several steps; the id and version they need are the newest, not those of the render they began in.
  const idRef = useRef(claimId);
  const versionRef = useRef(version);
  const creating = useRef<Promise<string | null> | null>(null);

  function keepVersion(next: number) {
    versionRef.current = next;
    setVersion(next);
  }

  function ensureClaim(): Promise<string | null> {
    if (idRef.current !== null) return Promise.resolve(idRef.current);
    if (creating.current) return creating.current;
    if (purpose.trim() === '' || costCenterId === '') {
      setMessage(NEED_HEADER);
      return Promise.resolve(null);
    }
    const run = (async () => {
      const result = await createClaimDraftAction({
        purpose: purpose.trim(),
        costCenterId,
        projectId: projectId === '' ? null : projectId,
      });
      if (!result.ok) {
        setMessage(result.message);
        return null;
      }
      idRef.current = result.claim.id;
      setClaimId(result.claim.id);
      keepVersion(result.claim.version);
      setSaved(result.claim);
      setMessage(null);
      history.replaceState(null, '', `/expenses/claims/${result.claim.id}`);
      return result.claim.id;
    })();
    creating.current = run;
    void run.finally(() => {
      creating.current = null;
    });
    return run;
  }

  async function save(): Promise<{ id: string; version: number } | null> {
    const id = await ensureClaim();
    if (id === null || versionRef.current === null) return null;
    const result = await saveClaimAction({
      id,
      expectedVersion: versionRef.current,
      header: {
        purpose: purpose.trim(),
        costCenterId,
        projectId: projectId === '' ? null : projectId,
      },
      lines: lines.map(inputOf),
    });
    if (!result.ok) {
      if (result.version !== undefined) keepVersion(result.version);
      setMessage(result.message);
      return null;
    }
    const answered = result.claim;
    keepVersion(answered.version);
    setSaved(answered);
    setMessage(null);
    setLines((current) =>
      current.map((line, i) => {
        const back = answered.lines[i];
        return back
          ? { ...line, id: back.id, amountNpr: back.amountNpr, policyFlags: [...back.policyFlags] }
          : line;
      }),
    );
    return { id, version: answered.version };
  }

  async function saveDraft() {
    setPending(true);
    try {
      if (await save()) toast.success('Draft saved.');
    } finally {
      setPending(false);
    }
  }

  async function submit() {
    setPending(true);
    try {
      const done = await save();
      if (!done) return;
      const result = await submitClaimAction({
        id: done.id,
        expectedVersion: done.version,
        key: submitKey,
      });
      if (!result.ok) {
        setMessage(result.message);
        return;
      }
      setSubmitKey(crypto.randomUUID());
      router.push(`/expenses/claims/${done.id}`);
      router.refresh();
    } finally {
      setPending(false);
    }
  }

  function changeLine(next: ClaimLineDraft) {
    setLines((current) => current.map((line) => (line.key === next.key ? next : line)));
  }

  return (
    <PhoneTaskLayout
      title={layout.title}
      backHref={layout.backHref}
      primaryAction={
        <Button onClick={() => void submit()} disabled={pending}>
          {layout.primaryLabel}
        </Button>
      }
    >
      {message ? <Alert tone="error">{message}</Alert> : null}
      <Field label="Purpose">
        {(control) => (
          <Textarea
            {...control}
            required
            maxLength={500}
            rows={2}
            value={purpose}
            onChange={(e) => setPurpose(e.target.value)}
          />
        )}
      </Field>
      <Field label="Cost centre">
        {(control) => (
          <Select
            {...control}
            required
            options={costCenters.map((c) => ({ value: c.id, label: c.name }))}
            value={costCenterId}
            onChange={(e) => setCostCenterId(e.target.value)}
          />
        )}
      </Field>
      <Field label="Project" optional>
        {(control) => (
          <Select
            {...control}
            options={[
              { value: '', label: 'No project' },
              ...projects.map((p) => ({ value: p.id, label: p.name })),
            ]}
            value={projectId}
            onChange={(e) => setProjectId(e.target.value)}
          />
        )}
      </Field>
      {lines.map((line, index) => (
        <ClaimLineRow
          key={line.key}
          index={index}
          line={line}
          categories={categories}
          claimId={claimId}
          ensureClaim={ensureClaim}
          onChange={changeLine}
          onRemove={() => setLines((current) => current.filter((l) => l.key !== line.key))}
          disabled={pending}
        />
      ))}
      <div className={styles.formActions}>
        <Button
          variant="secondary"
          onClick={() => setLines((current) => [...current, emptyLine(today)])}
          disabled={pending || lines.length >= MAX_LINES}
        >
          Add line
        </Button>
        <Button variant="secondary" onClick={() => void saveDraft()} disabled={pending}>
          Save draft
        </Button>
        {claimId !== null && version !== null ? (
          <CancelClaimButton id={claimId} version={version} />
        ) : null}
      </div>
      {saved ? (
        <ClaimTotals
          totalNpr={saved.totalNpr}
          reimbursableNpr={saved.reimbursableNpr}
          advanceAppliedNpr={saved.advanceAppliedNpr}
          payableNpr={saved.payableNpr}
        />
      ) : null}
      {approvalPanel}
    </PhoneTaskLayout>
  );
}

/** Cancels the claim after a confirmation; `version` is the one the screen holds now. */
export function CancelClaimButton({ id, version }: { id: string; version: number }) {
  const router = useRouter();
  return (
    <ConfirmDialog
      trigger={<Button variant="secondary">Cancel</Button>}
      title="Cancel this claim?"
      description="The claim stops here and cannot be submitted again."
      confirmLabel="Cancel claim"
      destructive
      onConfirm={async () => {
        const result = await cancelClaimAction({ id, expectedVersion: version });
        if (!result.ok) {
          toast.error(result.message);
          return false;
        }
        toast.success('Claim cancelled.');
        router.push(`/expenses/claims/${id}`);
        router.refresh();
        return true;
      }}
    />
  );
}
