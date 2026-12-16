'use client';

import type { PayrollManualInputDto } from '@bos/contracts';
import { useRouter } from 'next/navigation';

import {
  approveManualInputAction,
  cancelManualInputAction,
} from '@/app/(app)/payroll-inputs/actions';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { Table, Td, Th } from '@/components/ui/table';
import { toast } from '@/components/ui/toast';

import { nprText } from '../labels/expenses';
import { PAYROLL_MANUAL_KIND_LABEL, PAYROLL_MANUAL_STATUS_LABEL } from '../labels/payroll-inputs';

export interface ManualInputListProps {
  inputs: PayrollManualInputDto[];
  canApprove: boolean;
  canCancel: boolean;
  currentUserId: string | null;
}

export function ManualInputList({
  inputs,
  canApprove,
  canCancel,
  currentUserId,
}: ManualInputListProps): React.JSX.Element {
  const router = useRouter();
  if (inputs.length === 0) {
    return (
      <EmptyState title="No manual inputs">
        Deductions and additions HR enters for a period appear here.
      </EmptyState>
    );
  }
  return (
    <Table caption="Manual payroll inputs" minWidth={760}>
      <thead>
        <tr>
          <Th>Employee</Th>
          <Th>Type</Th>
          <Th align="end">Amount (NPR)</Th>
          <Th>Reason</Th>
          <Th>Status</Th>
          <Th>
            <span className="sr-only">Actions</span>
          </Th>
        </tr>
      </thead>
      <tbody>
        {inputs.map((input) => (
          <tr key={input.id}>
            <Td>{input.employee.displayName}</Td>
            <Td>{PAYROLL_MANUAL_KIND_LABEL[input.kind]}</Td>
            <Td align="end">{nprText(input.amountNpr)}</Td>
            <Td>{input.reason}</Td>
            <Td>
              <Badge
                tone={
                  input.status === 'approved'
                    ? 'success'
                    : input.status === 'cancelled'
                      ? 'neutral'
                      : 'warning'
                }
              >
                {PAYROLL_MANUAL_STATUS_LABEL[input.status]}
              </Badge>
            </Td>
            <Td>
              {canApprove && input.status === 'draft' && input.enteredBy !== currentUserId ? (
                <ConfirmDialog
                  trigger={<Button variant="secondary">Approve</Button>}
                  title="Approve this manual input?"
                  confirmLabel="Approve"
                  onConfirm={async () => {
                    const result = await approveManualInputAction(input.id, input.version);
                    if (result.ok) {
                      toast.success('Done');
                      router.refresh();
                      return undefined;
                    }
                    toast.error(result.error);
                    return false;
                  }}
                />
              ) : null}{' '}
              {canCancel && input.status !== 'cancelled' ? (
                <ConfirmDialog
                  trigger={<Button variant="secondary">Cancel</Button>}
                  title="Cancel this manual input?"
                  confirmLabel="Cancel"
                  destructive
                  onConfirm={async () => {
                    const result = await cancelManualInputAction(input.id, input.version);
                    if (result.ok) {
                      toast.success('Done');
                      router.refresh();
                      return undefined;
                    }
                    toast.error(result.error);
                    return false;
                  }}
                />
              ) : null}
            </Td>
          </tr>
        ))}
      </tbody>
    </Table>
  );
}
