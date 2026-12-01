import 'server-only';
import {
  p5Date,
  TimeUnitSchema,
  type ApprovalRequestDto,
  type ProjectDto,
  type InboxItemDto,
  type TimesheetEntryDto,
} from '@bos/contracts';
import { z } from 'zod';
import { notFound } from 'next/navigation';
import { ApiError } from '@/lib/api';
import { getApprovalRequest } from '@/lib/api-kernel';
import type { Session } from '@/lib/session';
import type { ApprovalRow, ReadResult } from './types';

export async function read<T>(label: string, run: () => Promise<T>): Promise<ReadResult<T>> {
  try {
    return { ok: true, data: await run() };
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) notFound();
    return {
      ok: false,
      message:
        error instanceof ApiError && error.status === 403
          ? 'You do not have access to ' + label + '.'
          : 'Could not load ' + label + '. Refresh the page to try again.',
    };
  }
}

export async function returnedReason(session: Session, entry: TimesheetEntryDto) {
  if (!entry.approvalRequestId || (entry.status !== 'returned' && entry.status !== 'rejected'))
    return undefined;
  try {
    const request = await getApprovalRequest(session, entry.approvalRequestId);
    const action = entry.status === 'returned' ? 'return' : 'reject';
    return (
      request.actions
        .filter((item) => item.action === action)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]?.comment ?? undefined
    );
  } catch {
    return undefined;
  }
}

const snapshotSchema = z.object({
  timesheetEntry: z.object({
    userId: z.string(),
    projectCode: z.string(),
    workItemId: z.string().nullable(),
    workDate: p5Date,
    unit: TimeUnitSchema,
    quantity: z.string(),
    hours: z.string(),
    billable: z.boolean(),
    description: z.string(),
  }),
});

function approvalDetails(request: ApprovalRequestDto) {
  const snapshot = snapshotSchema.safeParse(request.snapshot);
  if (!snapshot.success) throw new Error('Invalid timesheet snapshot');
  const entry = snapshot.data.timesheetEntry;
  return {
    entry,
    person: request.people?.find((p) => p.userId === entry.userId)?.name ?? 'Unknown person',
  };
}

export async function approvalRow(session: Session, item: InboxItemDto): Promise<ApprovalRow> {
  const common = {
    requestId: item.requestId,
    version: item.version,
    reason: item.reason,
    submittedAt: item.submittedAt,
  };
  try {
    return { ...common, ...approvalDetails(await getApprovalRequest(session, item.requestId)) };
  } catch (error) {
    return {
      ...common,
      person: 'Unknown person',
      entry: null,
      error:
        error instanceof ApiError && error.status === 403
          ? 'You do not have access to this approval request.'
          : 'Could not load this request. Refresh to try again.',
    };
  }
}

export function loggableProjectOptions(projects: ProjectDto[], userId: string | null | undefined) {
  return projects
    .filter(
      (project) =>
        userId &&
        (project.projectManagerUserId === userId ||
          project.team.some((member) => member.userId === userId)),
    )
    .map((project) => ({ id: project.id, label: project.code + ' — ' + project.name }));
}
