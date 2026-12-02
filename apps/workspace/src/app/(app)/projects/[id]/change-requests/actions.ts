'use server';

import {
  ApplyChangeRequestBodySchema,
  ChangeRequestAssessmentSchema,
  CreateChangeRequestBodySchema,
  SubmitChangeRequestBodySchema,
  WithdrawChangeRequestBodySchema,
  ErrorBodySchema,
  p5Id,
} from '@bos/contracts';
import { z } from 'zod';
import { revalidatePath } from 'next/cache';
import { ApiError } from '@/lib/api';
import {
  assessChangeRequest,
  applyChangeRequest,
  createChangeRequest,
  getChangeRequest,
  submitChangeRequest,
  withdrawChangeRequest,
} from '@/lib/api-cr-uat';
import { getProject } from '@/lib/api-projects';
import { requireStaffSession } from '@/lib/bff';
import { projectAccess } from './access';

type Operation = 'create' | 'assess' | 'submit' | 'apply' | 'withdraw';

export async function writeChangeRequest(
  projectId: string,
  operation: Operation,
  id: string | null,
  body: unknown,
  idempotencyKey?: string,
) {
  if (
    !p5Id.safeParse(projectId).success ||
    (operation !== 'create' && !p5Id.safeParse(id).success)
  ) {
    return { error: 'Invalid change request.' };
  }
  const path = `/projects/${projectId}/change-requests`;
  const session = await requireStaffSession(path);
  try {
    const project = await getProject(session, projectId);
    const access = await projectAccess(session, project);
    if (operation === 'create') {
      if (!access.canCreate)
        return { error: 'You do not have permission to create change requests.' };
      const parsed = CreateChangeRequestBodySchema.safeParse(body);
      if (!parsed.success || parsed.data.projectId !== project.id)
        return { error: 'Check the required fields.' };
      const key = z.uuid().safeParse(idempotencyKey);
      if (!key.success) return { error: 'Invalid change request key.' };
      const saved = await createChangeRequest(session, parsed.data, key.data);
      revalidatePath(path);
      return { id: saved.id };
    }
    if (!id) return { error: 'Invalid change request.' };
    const permission = {
      assess: access.canAssess,
      submit: access.canSubmit,
      apply: access.canApply,
      withdraw: access.canSubmit,
    }[operation];
    if (!permission) return { error: 'You do not have permission to make this change.' };
    const request = await getChangeRequest(session, id);
    if (request.projectId !== project.id) return { error: 'Change request not found.' };
    switch (operation) {
      case 'assess': {
        const parsed = ChangeRequestAssessmentSchema.safeParse(body);
        if (!parsed.success) return { error: 'Check the impact assessment fields.' };
        const { internalCostImpactNpr: _cost, marginImpactPct: _margin, ...visible } = parsed.data;
        await assessChangeRequest(session, id, access.canReadCost ? parsed.data : visible);
        break;
      }
      case 'submit': {
        const parsed = SubmitChangeRequestBodySchema.safeParse(body);
        if (!parsed.success) return { error: 'Check the submission details.' };
        const { expectedVersion, signedAddendumDocumentId } = parsed.data;
        await submitChangeRequest(
          session,
          id,
          {
            expectedVersion,
            ...(signedAddendumDocumentId !== undefined ? { signedAddendumDocumentId } : {}),
          },
          crypto.randomUUID(),
        );
        break;
      }
      case 'apply': {
        const parsed = ApplyChangeRequestBodySchema.extend({
          taxCodeId: p5Id.optional(),
        }).safeParse(body);
        if (!parsed.success) return { error: 'Check the application details.' };
        const { taxCodeId, ...applyBody } = parsed.data;
        await applyChangeRequest(session, id, {
          ...applyBody,
          ...(taxCodeId !== undefined ? { taxCodeId } : {}),
        });
        break;
      }
      case 'withdraw': {
        const parsed = WithdrawChangeRequestBodySchema.safeParse(body);
        if (!parsed.success) return { error: 'Enter a reason for withdrawing.' };
        await withdrawChangeRequest(session, id, parsed.data);
        break;
      }
      default:
        return { error: 'Invalid operation.' };
    }
    revalidatePath(path);
    revalidatePath(`${path}/${id}`);
    return { id };
  } catch (error) {
    if (error instanceof ApiError) {
      const parsed = ErrorBodySchema.safeParse(error.body);
      const message = parsed.success ? parsed.data.error.message : undefined;
      if (error.status === 409)
        return {
          error: `${message ?? 'The change request has changed.'} Reload the page and try again.`,
        };
      if (error.status === 403) return { error: 'You do not have permission to make this change.' };
      if (error.status === 404) return { error: 'Change request not found.' };
      if (message) return { error: message };
    }
    return { error: 'The change could not be saved. Try again.' };
  }
}
