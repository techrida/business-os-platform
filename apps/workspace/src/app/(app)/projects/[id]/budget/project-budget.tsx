'use client';

import {
  BUDGET_LINE_CATEGORIES,
  CreateProjectBudgetBodySchema,
  DecimalString,
  ProjectBudgetDraftSchema,
  ProjectBudgetDtoSchema,
  budgetApprovalBand,
  decimalToHundredths,
  type BudgetKind,
  type Currency,
  type ProjectBudgetDto,
  type ProjectBudgetLine,
} from '@bos/contracts';
import { formatMoney } from '@bos/locale';
import { useRouter } from 'next/navigation';
import { useState, type ReactNode } from 'react';
import { z } from 'zod';

import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { Field, Input, Textarea } from '@/components/ui/field';
import { MoneyInput } from '@/components/ui/number-input';
import { useNumberSystems } from '@/components/ui/number-system-context';
import { FactList, Panel } from '@/components/ui/panel';
import { Select } from '@/components/ui/select';
import { Table, Td, Th } from '@/components/ui/table';
import { toast } from '@/components/ui/toast';
import { Tooltip } from '@/components/ui/tooltip';

import styles from './budget.module.css';

const statuses = {
  draft: 'Draft',
  pending_approval: 'Pending approval',
  approved: 'Approved',
  rejected: 'Rejected',
  superseded: 'Superseded',
} as const;
const tones = {
  draft: 'neutral',
  pending_approval: 'warning',
  approved: 'success',
  rejected: 'error',
  superseded: 'neutral',
} as const;
const categoryLabel = (category: string) => category.charAt(0).toUpperCase() + category.slice(1);
const versionLabel = (budget: ProjectBudgetDto) =>
  budget.revisionNo === 0 ? 'Baseline' : `Revision #${budget.revisionNo}`;
const bandLabel = (total: string) =>
  !DecimalString.safeParse(total).success
    ? 'Total exceeds allowed amount'
    : budgetApprovalBand(total) === 'founder'
      ? 'Management + Founder'
      : 'Management';
const newLine = (): ProjectBudgetLine => ({
  category: 'labour',
  description: '',
  amount: '',
  nprEquivalent: '',
});

function sum(values: string[]): string {
  const cents = values.reduce(
    (total, value) =>
      total + (DecimalString.safeParse(value).success ? decimalToHundredths(value) : 0n),
    0n,
  );
  return `${cents / 100n}.${String(cents % 100n).padStart(2, '0')}`;
}

function useMoney() {
  const numberSystems = useNumberSystems();
  return (amount: string, currency: Currency) => formatMoney(amount, currency, { numberSystems });
}

function Lines({ budget }: { budget: ProjectBudgetDto }) {
  const money = useMoney();
  return (
    <Table caption={`${versionLabel(budget)} line items`}>
      <thead>
        <tr>
          <Th>Category</Th>
          <Th>Description</Th>
          <Th align="end">Amount</Th>
          <Th align="end">NPR equivalent</Th>
        </tr>
      </thead>
      <tbody>
        {budget.lines.map((line, index) => (
          <tr key={index}>
            <Td>{categoryLabel(line.category)}</Td>
            <Td>{line.description}</Td>
            <Td align="end">{money(line.amount, budget.currency)}</Td>
            <Td align="end">{money(line.nprEquivalent, 'NPR')}</Td>
          </tr>
        ))}
      </tbody>
    </Table>
  );
}

export function ProjectBudget({
  projectId,
  projectCurrency,
  budgets,
  canWrite,
  canSubmit,
}: {
  projectId: string;
  projectCurrency: Currency;
  budgets: ProjectBudgetDto[];
  canWrite: boolean;
  canSubmit: boolean;
}) {
  const router = useRouter();
  const money = useMoney();
  const [versions, setVersions] = useState(budgets);
  // A refresh brings new server budgets; take them in place. Remounting instead would close an open dialog.
  // `refreshes` counts server snapshots taken in after the first; e2e waits on it to see a refresh render.
  const [served, setServed] = useState({ budgets, refreshes: 0 });
  // The draft version the open submit dialog shows; confirm submits exactly that version.
  const [reviewing, setReviewing] = useState<{ id: string; version: number } | null>(null);
  const [reviewChanged, setReviewChanged] = useState(false);
  if (served.budgets !== budgets) {
    setServed({ budgets, refreshes: served.refreshes + 1 });
    // A refresh started before a save or submit can land after it; keep the newer copy of each budget.
    const newer = [
      ...budgets.map((budget) => {
        const local = versions.find((item) => item.id === budget.id);
        return local && local.version > budget.version ? local : budget;
      }),
      ...versions.filter((local) => !budgets.some((budget) => budget.id === local.id)),
    ];
    setVersions(newer);
    const reviewed = reviewing;
    if (
      reviewed &&
      !newer.some(
        (budget) =>
          budget.id === reviewed.id &&
          budget.status === 'draft' &&
          budget.version === reviewed.version,
      )
    ) {
      setReviewing(null);
      setReviewChanged(true);
    }
  }
  const [newRevision, setNewRevision] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const ordered = [...versions].sort((a, b) => b.revisionNo - a.revisionNo);
  const baseline = ordered.find((budget) => budget.revisionNo === 0);
  const draft = ordered.find((budget) => budget.status === 'draft');
  const editable = draft ?? (ordered[0]?.status === 'rejected' ? ordered[0] : undefined);
  const editing = canWrite && editable !== undefined && editable.id === editingId;
  const showForm = canWrite && (editing || !baseline || newRevision);
  const pending = ordered.some((budget) => budget.status === 'pending_approval');
  const baselineApproved = baseline?.status === 'approved' || baseline?.status === 'superseded';
  const basePath = `/api/projects/${encodeURIComponent(projectId)}/budgets`;
  const breakdown = ordered.find((budget) => budget.id === selected);

  async function request(
    path: string,
    method: string,
    body: object,
    success: string,
    key?: string,
  ) {
    setBusy(true);
    try {
      const response = await fetch(path, {
        method,
        headers: { 'Content-Type': 'application/json', ...(key ? { 'Idempotency-Key': key } : {}) },
        body: JSON.stringify(body),
      });
      const result: unknown = await response.json();
      if (!response.ok) {
        const error = z.object({ error: z.object({ message: z.string() }) }).safeParse(result);
        throw new Error(error.data?.error.message ?? 'The budget could not be updated.');
      }
      const saved = ProjectBudgetDtoSchema.parse(result);
      setVersions((previous) => [...previous.filter((budget) => budget.id !== saved.id), saved]);
      setNewRevision(false);
      setEditingId(null);
      toast.success(success);
      router.refresh();
      return true;
    } catch (error) {
      toast.error('Could not update budget', {
        description: error instanceof Error ? error.message : 'Please try again.',
      });
      return false;
    } finally {
      setBusy(false);
    }
  }

  const renderSubmit = (isDirty: boolean) =>
    draft && canSubmit ? (
      <Panel
        title={`Submit ${versionLabel(draft).toLowerCase()} for approval`}
        description={`Approval required: ${bandLabel(draft.totalNpr)}`}
        actions={
          isDirty ? (
            <Tooltip content="Save draft changes before submitting for approval.">
              <span tabIndex={0}>
                <Button disabled>Submit for approval</Button>
              </span>
            </Tooltip>
          ) : (
            <ConfirmDialog
              trigger={<Button disabled={busy}>Submit for approval</Button>}
              open={reviewing !== null}
              onOpenChange={(open) => {
                setReviewing(open ? { id: draft.id, version: draft.version } : null);
                if (open) setReviewChanged(false);
              }}
              title="Submit budget for approval?"
              description={`The saved budget requires approval from ${bandLabel(draft.totalNpr)}. It cannot be edited while approval is pending.`}
              confirmLabel="Submit for approval"
              onConfirm={() =>
                isDirty || !reviewing
                  ? false
                  : request(
                      `${basePath}/${encodeURIComponent(reviewing.id)}/submit`,
                      'POST',
                      { expectedVersion: reviewing.version },
                      'Budget submitted for approval',
                      crypto.randomUUID(),
                    )
              }
            />
          )
        }
      >
        {reviewChanged && (
          <Alert tone="warning">
            This budget changed while you were reviewing it. Check the amounts and submit again.
          </Alert>
        )}
        <p className={styles.amount}>{money(draft.totalNpr, 'NPR')}</p>
      </Panel>
    ) : null;

  return (
    <div className={styles.stack} data-server-refreshes={served.refreshes}>
      {[baseline, editable !== baseline ? editable : undefined].map((budget) =>
        budget && !(editing && budget.id === editingId) ? (
          <Panel
            key={budget.id}
            title={budget === baseline ? 'Baseline budget · v1.0' : versionLabel(budget)}
            description={
              budget === baseline
                ? baselineApproved
                  ? 'Immutable baseline — approved amounts cannot be edited.'
                  : 'Original project budget'
                : (budget.reason ?? undefined)
            }
            actions={
              <>
                <Badge tone={tones[budget.status]}>{statuses[budget.status]}</Badge>
                {canWrite && budget === editable && (
                  <Button
                    variant="secondary"
                    disabled={busy}
                    onClick={() => setEditingId(budget.id)}
                  >
                    Edit
                  </Button>
                )}
              </>
            }
          >
            <FactList
              facts={[
                { key: 'currency', label: 'Currency', value: budget.currency },
                { key: 'total', label: 'Total', value: money(budget.total, budget.currency) },
                { key: 'npr', label: 'NPR total', value: money(budget.totalNpr, 'NPR') },
                {
                  key: 'band',
                  label: 'Approval band',
                  value: <Badge tone="info">{bandLabel(budget.totalNpr)}</Badge>,
                },
                {
                  key: 'approved',
                  label: 'Approved at',
                  value: budget.approvedAt ? new Date(budget.approvedAt).toLocaleString() : '—',
                },
              ]}
            />
            <Lines budget={budget} />
          </Panel>
        ) : null,
      )}
      {showForm && (
        <DraftForm
          key={
            editable ? `${editable.id}:${editable.version}` : newRevision ? 'revision' : 'baseline'
          }
          draft={editable}
          projectCurrency={projectCurrency}
          renderSubmit={renderSubmit}
          kind={editable?.kind ?? (newRevision ? 'revision' : 'baseline')}
          busy={busy}
          onCancel={
            editing
              ? () => setEditingId(null)
              : newRevision
                ? () => setNewRevision(false)
                : undefined
          }
          onSave={(budget, reason) =>
            editable
              ? request(
                  `${basePath}/${encodeURIComponent(editable.id)}`,
                  'PUT',
                  { expectedVersion: editable.version, budget },
                  'Budget draft saved',
                )
              : request(
                  basePath,
                  'POST',
                  {
                    kind: newRevision ? 'revision' : 'baseline',
                    budget,
                    ...(reason ? { reason } : {}),
                  },
                  'Budget draft created',
                )
          }
        />
      )}
      {!showForm && renderSubmit(false)}
      <Panel
        title="Revision history"
        description="Budget versions and variance against the approved reference."
        actions={
          canWrite && baselineApproved && !editable && !pending && !newRevision ? (
            <Button onClick={() => setNewRevision(true)}>New budget revision</Button>
          ) : undefined
        }
      >
        {ordered.length === 0 ? (
          <EmptyState title="No budget versions" headingLevel={3}>
            Budget versions will appear here after a baseline is created.
          </EmptyState>
        ) : (
          <Table caption="Revision history and variance" minWidth={980}>
            <thead>
              <tr>
                <Th>Version</Th>
                <Th>Status</Th>
                <Th>Currency</Th>
                <Th align="end">Total</Th>
                <Th align="end">NPR total</Th>
                <Th align="end">Variance vs prior approved</Th>
                <Th>Approval</Th>
                <Th>Reason</Th>
                <Th>Lines</Th>
              </tr>
            </thead>
            <tbody>
              {ordered.map((budget) => (
                <tr key={budget.id}>
                  <Th scope="row">{versionLabel(budget)}</Th>
                  <Td>
                    <Badge tone={tones[budget.status]}>{statuses[budget.status]}</Badge>
                  </Td>
                  <Td>{budget.currency}</Td>
                  <Td align="end" nowrap>
                    {money(budget.total, budget.currency)}
                  </Td>
                  <Td align="end" nowrap>
                    {money(budget.totalNpr, 'NPR')}
                  </Td>
                  <Td align="end" nowrap>
                    {budget.varianceNpr === null
                      ? '—'
                      : `${decimalToHundredths(budget.varianceNpr) > 0n ? '+' : ''}${money(budget.varianceNpr, 'NPR')}`}
                  </Td>
                  <Td>
                    {budget.approvedAt
                      ? new Date(budget.approvedAt).toLocaleString()
                      : statuses[budget.status]}
                  </Td>
                  <Td>{budget.reason ?? '—'}</Td>
                  <Td>
                    <Button
                      variant="secondary"
                      size="small"
                      aria-expanded={selected === budget.id}
                      aria-label={`View ${versionLabel(budget)} lines`}
                      onClick={() => setSelected(selected === budget.id ? null : budget.id)}
                    >
                      {selected === budget.id ? 'Hide lines' : 'View lines'}
                    </Button>
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
        {breakdown && (
          <div className={styles.stack}>
            <h3>{versionLabel(breakdown)} line items</h3>
            <Lines budget={breakdown} />
          </div>
        )}
      </Panel>
    </div>
  );
}

type Draft = { currency: Currency; lines: ProjectBudgetLine[]; total: string; totalNpr: string };
function DraftForm({
  draft,
  projectCurrency,
  renderSubmit,
  kind,
  busy,
  onSave,
  onCancel,
}: {
  draft: ProjectBudgetDto | undefined;
  projectCurrency: Currency;
  renderSubmit: (isDirty: boolean) => ReactNode;
  kind: BudgetKind;
  busy: boolean;
  onSave: (budget: Draft, reason: string) => Promise<boolean>;
  onCancel: (() => void) | undefined;
}) {
  const money = useMoney();
  const [currency, setCurrency] = useState<Currency>(draft?.currency ?? 'NPR');
  const [reason, setReason] = useState('');
  const [rows, setRows] = useState(() =>
    (draft?.lines ?? [newLine()]).map((line, id) => ({ id, line })),
  );
  const [nextId, setNextId] = useState(rows.length);
  const lines = rows.map(({ line }) => ({
    ...line,
    nprEquivalent: currency === 'NPR' ? line.amount : line.nprEquivalent,
  }));
  const total = sum(lines.map((line) => line.amount));
  const totalNpr = sum(lines.map((line) => line.nprEquivalent));
  const budget = { currency, lines, total, totalNpr };
  const isDirty =
    !!draft &&
    (currency !== draft.currency ||
      lines.length !== draft.lines.length ||
      lines.some((line, index) => {
        const saved = draft.lines[index];
        return (
          !saved ||
          line.category !== saved.category ||
          line.description !== saved.description ||
          line.amount !== saved.amount ||
          line.nprEquivalent !== saved.nprEquivalent
        );
      }));

  const edit = (id: number, change: Partial<ProjectBudgetLine>) =>
    setRows((previous) =>
      previous.map((row) => (row.id === id ? { ...row, line: { ...row.line, ...change } } : row)),
    );

  const form = (
    <Panel
      title={
        draft
          ? `Edit ${versionLabel(draft).toLowerCase()} draft`
          : kind === 'baseline'
            ? 'Create baseline budget'
            : 'New budget revision'
      }
    >
      <form
        noValidate
        className={styles.stack}
        onSubmit={(event) => {
          event.preventDefault();
          const parsed = ProjectBudgetDraftSchema.safeParse(budget);
          if (!parsed.success) {
            toast.error('Check budget lines', {
              description: parsed.error.issues[0]?.message ?? 'Check the amounts and descriptions.',
            });
            return;
          }
          if (
            !draft &&
            !CreateProjectBudgetBodySchema.safeParse({
              kind,
              budget,
              ...(kind === 'revision' ? { reason } : {}),
            }).success
          ) {
            toast.error('Enter a reason for the revision.');
            return;
          }
          void onSave(parsed.data, reason.trim());
        }}
      >
        <div className={styles.currency}>
          <Field label="Currency">
            {(control) => (
              <Select
                {...control}
                value={currency}
                options={[...new Set<Currency>([projectCurrency, 'NPR'])].map((value) => ({
                  value,
                  label: value,
                }))}
                disabled={busy}
                onChange={(event) => {
                  const next = event.target.value as Currency;
                  setCurrency(next);
                  if (next === 'NPR')
                    setRows((previous) =>
                      previous.map((row) => ({
                        ...row,
                        line: { ...row.line, nprEquivalent: row.line.amount },
                      })),
                    );
                }}
              />
            )}
          </Field>
        </div>
        {!draft && kind === 'revision' && (
          <Field label="Reason for revision">
            {(control) => (
              <Textarea
                {...control}
                required
                maxLength={2000}
                value={reason}
                disabled={busy}
                onChange={(event) => setReason(event.target.value)}
              />
            )}
          </Field>
        )}
        {rows.map(({ id, line }, index) => (
          <fieldset className={styles.line} key={id} disabled={busy}>
            <legend>Line {index + 1}</legend>
            <div className={styles.fields}>
              <Field label="Category">
                {(control) => (
                  <Select
                    {...control}
                    value={line.category}
                    options={BUDGET_LINE_CATEGORIES.map((value) => ({
                      value,
                      label: categoryLabel(value),
                    }))}
                    onChange={(event) =>
                      edit(id, { category: event.target.value as ProjectBudgetLine['category'] })
                    }
                  />
                )}
              </Field>
              <Field label="Description">
                {(control) => (
                  <Input
                    {...control}
                    required
                    maxLength={500}
                    value={line.description}
                    onChange={(event) => edit(id, { description: event.target.value })}
                  />
                )}
              </Field>
              <Field label="Amount">
                {(control) => (
                  <MoneyInput
                    {...control}
                    required
                    currency={currency}
                    value={line.amount}
                    onValueChange={(amount) =>
                      edit(id, {
                        amount,
                        ...(currency === 'NPR' ? { nprEquivalent: amount } : {}),
                      })
                    }
                  />
                )}
              </Field>
              <Field label="NPR equivalent">
                {(control) => (
                  <MoneyInput
                    {...control}
                    required
                    currency="NPR"
                    value={currency === 'NPR' ? line.amount : line.nprEquivalent}
                    readOnly={currency === 'NPR'}
                    onValueChange={(nprEquivalent) => edit(id, { nprEquivalent })}
                  />
                )}
              </Field>
              <Button
                variant="secondary"
                size="small"
                disabled={rows.length === 1 || busy}
                aria-label={`Remove line ${index + 1}`}
                onClick={() => setRows((previous) => previous.filter((row) => row.id !== id))}
              >
                Remove
              </Button>
            </div>
          </fieldset>
        ))}
        <div>
          <Button
            variant="secondary"
            disabled={busy}
            onClick={() => {
              setRows((previous) => [...previous, { id: nextId, line: newLine() }]);
              setNextId(nextId + 1);
            }}
          >
            Add line
          </Button>
        </div>
        <FactList
          facts={[
            { key: 'total', label: 'Total', value: money(total, currency) },
            { key: 'npr', label: 'NPR total', value: money(totalNpr, 'NPR') },
            { key: 'approval', label: 'Approval band', value: bandLabel(totalNpr) },
          ]}
        />
        <div className={styles.actions}>
          {onCancel && (
            <Button variant="secondary" disabled={busy} onClick={onCancel}>
              Cancel
            </Button>
          )}
          <Button type="submit" disabled={busy}>
            Save draft
          </Button>
        </div>
      </form>
    </Panel>
  );
  return (
    <>
      {form}
      {renderSubmit(isDirty)}
    </>
  );
}
