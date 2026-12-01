'use server';

import {
  CreateUatSessionBodySchema,
  ErrorBodySchema,
  RequestUatWaiverBodySchema,
  SendUatSessionBodySchema,
  p5Id,
} from '@bos/contracts';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { ApiError } from '@/lib/api';
import {
  createUatSession,
  getUatSession,
  requestUatWaiver,
  resolveUatObservation,
  sendUatSession,
} from '@/lib/api-cr-uat';
import { getProject } from '@/lib/api-projects';
import { requireStaffSession } from '@/lib/bff';
import { getGrants } from '@/lib/grants';
import { getMeOrNull } from '@/lib/live-permissions';
import { uatCapabilities } from './access';

const CommandSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('create'), body: CreateUatSessionBodySchema }),
  z.strictObject({ kind: z.literal('send'), sessionId: p5Id, body: SendUatSessionBodySchema }),
  z.strictObject({
    kind: z.literal('resolve'),
    sessionId: p5Id,
    observationId: p5Id,
    body: SendUatSessionBodySchema.extend({ status: z.enum(['fixed', 'closed']) }),
  }),
  z.strictObject({ kind: z.literal('waiver'), sessionId: p5Id, body: RequestUatWaiverBodySchema }),
]);
export type UatCommand = z.input<typeof CommandSchema>;
export type UatActionResult = { ok: true } | { ok: false; message: string };

export async function mutateUat(projectId: string, command: UatCommand): Promise<UatActionResult> {
  const parsed = CommandSchema.safeParse(command);
  if (!p5Id.safeParse(projectId).success || !parsed.success)
    return { ok: false, message: 'Check the UAT details and try again.' };
  const path = `/projects/${projectId}/uat`;
  const session = await requireStaffSession(path);
  try {
    const [project, grants, me] = await Promise.all([
      getProject(session, projectId),
      getGrants(session),
      getMeOrNull(session.accessToken),
    ]);
    const capability = uatCapabilities(project, grants, me?.id);
    const cmd = parsed.data;
    if (
      !(cmd.kind === 'send'
        ? capability.submit
        : cmd.kind === 'waiver'
          ? capability.waiver
          : capability.write)
    )
      return { ok: false, message: 'You do not have permission to make this change.' };
    if (cmd.kind === 'create') {
      if (cmd.body.projectId !== project.id)
        return { ok: false, message: 'Project does not match.' };
      await createUatSession(session, cmd.body);
    } else {
      const pkg = await getUatSession(session, cmd.sessionId);
      if (pkg.projectId !== project.id)
        return { ok: false, message: 'Package not found on this project.' };
      switch (cmd.kind) {
        case 'send':
          await sendUatSession(session, cmd.sessionId, cmd.body.expectedVersion);
          break;
        case 'resolve':
          await resolveUatObservation(session, cmd.sessionId, cmd.observationId, cmd.body);
          break;
        case 'waiver':
          await requestUatWaiver(session, cmd.sessionId, cmd.body);
          break;
      }
    }
    revalidatePath(path);
    return { ok: true };
  } catch (error) {
    if (error instanceof ApiError) {
      const details = ErrorBodySchema.safeParse(error.body);
      const message = details.success ? details.data.error.message : undefined;
      if (error.status === 409)
        return {
          ok: false,
          message: `${message ?? 'The record has changed.'} Reload the page and try again.`,
        };
      if (error.status === 403)
        return { ok: false, message: 'You do not have permission to make this change.' };
      if (error.status === 404)
        return { ok: false, message: 'The UAT record was not found. Reload the page.' };
      if (message) return { ok: false, message };
    }
    return {
      ok: false,
      message: 'Could not save. Refresh the page to check the latest status before trying again.',
    };
  }
}
