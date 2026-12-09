'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';

import {
  addApprovalGroupMember,
  addWorkflowVersion,
  createApprovalGroup,
  createDelegation,
  createWorkflow,
  deleteApprovalGroup,
  publishWorkflowVersion,
  removeApprovalGroupMember,
  restoreWorkflowVersion,
  revokeDelegation,
} from '@/lib/api-admin';
import { apiReasonOf } from '@/lib/api-code';
import { previewRoute } from '@/lib/api-kernel';

import { describeError } from '../admin-errors';
import { fail, ok, type ActionState } from '../action-state';
import { kathmanduLocalToIso } from '../format';
import { requireSection } from '../guard';
import { parseSpecJson, WORKFLOW_KEY_MESSAGE, WORKFLOW_KEY_PATTERN } from './spec-form';
import type { TryItRequest, TryItResult, TryItRun } from './try-it';

// Server Actions for the workflows page: definitions and versions, approval groups, delegations.
// Each one re-checks the session (it is its own request) and maps API errors to plain sentences.
// Writes use the `approvals.*` permissions, so a 403 here names the thing the user tried to do.

const PATH = '/settings/workflows';
const KEY = z.string().regex(WORKFLOW_KEY_PATTERN, WORKFLOW_KEY_MESSAGE);
const NAME = z.string().trim().min(1, 'Enter a name.').max(200);

const text = (formData: FormData, name: string): string => {
  const value = formData.get(name);
  return typeof value === 'string' ? value : '';
};

function invalid(issues: readonly string[]): string {
  return `The workflow is not valid:\n${issues.map((i) => `- ${i}`).join('\n')}`;
}

/** The first zod message per top-level field, for `ActionState.fieldErrors`. */
function fieldErrorsOf(
  issues: readonly { path: PropertyKey[]; message: string }[],
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const issue of issues) {
    const name = String(issue.path[0] ?? '');
    if (name !== '' && !(name in out)) out[name] = issue.message;
  }
  return out;
}

// ---- workflows -------------------------------------------------------------------------------------

/** ' Warning: <sentence> <sentence>' for the saved message, or '' when the API sent none. */
function warningText(warnings: readonly { message: string }[] | undefined): string {
  if (warnings === undefined || warnings.length === 0) return '';
  return ` Warning: ${warnings.map((w) => w.message).join(' ')}`;
}

export async function createWorkflowAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const session = await requireSection('workflows');
  const head = z.object({ key: KEY, name: NAME }).safeParse({
    key: text(formData, 'key').trim(),
    name: text(formData, 'name'),
  });
  if (!head.success) {
    return {
      status: 'error',
      message: head.error.issues[0]?.message ?? 'Check the key and name.',
      fieldErrors: fieldErrorsOf(head.error.issues),
    };
  }
  const spec = parseSpecJson(text(formData, 'spec'));
  if (!spec.ok) return fail(invalid(spec.issues));

  let created;
  try {
    created = await createWorkflow(session, { ...head.data, spec: spec.spec });
  } catch (error) {
    return fail(describeError(error, 'create workflows'));
  }
  revalidatePath(PATH);
  return ok(
    `Created "${head.data.name}" as draft version 1. Publish it from the list below.${warningText(created.warnings)}`,
  );
}

/** There is no in-place edit: saving always adds the next version number as a new draft. */
export async function saveDraftAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const session = await requireSection('workflows');
  const key = KEY.safeParse(text(formData, 'key'));
  if (!key.success) return fail('Missing workflow key.');
  const spec = parseSpecJson(text(formData, 'spec'));
  if (!spec.ok) return fail(invalid(spec.issues));

  try {
    const saved = await addWorkflowVersion(session, key.data, spec.spec);
    revalidatePath(PATH);
    return ok(
      `Saved as draft version ${saved.version}. It is not in use until you publish it.${warningText(saved.warnings)}`,
    );
  } catch (error) {
    return fail(describeError(error, 'edit workflows'));
  }
}

export async function publishVersionAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const session = await requireSection('workflows');
  const key = KEY.safeParse(text(formData, 'key'));
  const version = z.coerce.number().int().positive().safeParse(text(formData, 'version'));
  if (!key.success || !version.success) return fail('Missing workflow version.');
  // The small-team rule (F1-Q11 a): the only person who may publish gives a reason, which the API audits.
  const reason = text(formData, 'reason').trim();
  if (reason.length > 500) return fail('Keep the reason to 500 characters or fewer.');

  try {
    await publishWorkflowVersion(
      session,
      key.data,
      version.data,
      reason === '' ? undefined : reason,
    );
  } catch (error) {
    if (apiReasonOf(error) === 'sole_eligible_reason_required') {
      return fail(
        'You are the only person who can publish this, so give a reason for publishing your own draft.',
      );
    }
    return fail(describeError(error, 'publish workflows'));
  }
  revalidatePath(PATH);
  return ok(`Version ${version.data} is published.`);
}

/** Copies an older version into a new draft. A second person publishes it, as for any draft. */
export async function restoreVersionAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const session = await requireSection('workflows');
  const key = KEY.safeParse(text(formData, 'key'));
  const version = z.coerce.number().int().positive().safeParse(text(formData, 'version'));
  if (!key.success || !version.success) return fail('Missing workflow version.');

  let restored;
  try {
    restored = await restoreWorkflowVersion(session, key.data, version.data);
  } catch (error) {
    return fail(describeError(error, 'edit workflows'));
  }
  revalidatePath(PATH);
  return ok(
    `Restored version ${version.data} as draft version ${restored.version}. It is not in use until someone other than you publishes it.${warningText(restored.warnings)}`,
  );
}

const TryItRequestSchema = z.strictObject({
  documentType: z.string().min(1).max(64),
  version: z.number().int().positive(),
  publishedVersion: z.number().int().positive().nullable(),
  facts: z.record(z.string().max(64), z.union([z.string().max(64), z.boolean()])),
});

/** Try it: the routes a saved version and the version in use would plan for made-up facts. Saves nothing. */
export async function tryWorkflowAction(input: TryItRequest): Promise<TryItResult> {
  const session = await requireSection('workflows');
  const request = TryItRequestSchema.safeParse(input);
  if (!request.success) return { ok: false, message: 'Check the values and try again.' };
  const parsed = request.data;
  const versions = [parsed.version];
  if (parsed.publishedVersion !== null && parsed.publishedVersion !== parsed.version) {
    versions.push(parsed.publishedVersion);
  }

  const runs: TryItRun[] = [];
  try {
    for (const v of versions) {
      const plan = await previewRoute(session, {
        documentType: parsed.documentType,
        facts: parsed.facts,
        sodUserIds: [],
        version: v,
      });
      runs.push({ version: v, inUse: v === parsed.publishedVersion, plan });
    }
  } catch (error) {
    return { ok: false, message: describeError(error, 'try workflows') };
  }
  return { ok: true, runs };
}

// ---- approval groups -------------------------------------------------------------------------------

export async function createGroupAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const session = await requireSection('workflows');
  const fields = { key: text(formData, 'key').trim(), name: text(formData, 'name') };
  const parsed = z.object({ key: KEY, name: NAME }).safeParse(fields);
  if (!parsed.success) {
    return {
      status: 'error',
      message: parsed.error.issues[0]?.message ?? 'Check the form.',
      fields,
      fieldErrors: fieldErrorsOf(parsed.error.issues),
    };
  }

  try {
    await createApprovalGroup(session, parsed.data);
  } catch (error) {
    return fail(describeError(error, 'manage approval groups'), fields);
  }
  revalidatePath(PATH);
  return ok(`Created group "${parsed.data.name}".`);
}

export async function deleteGroupAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const session = await requireSection('workflows');
  const id = text(formData, 'id');
  if (id === '') return fail('Missing group.');
  try {
    await deleteApprovalGroup(session, id);
  } catch (error) {
    return fail(describeError(error, 'manage approval groups'));
  }
  revalidatePath(PATH);
  return ok('Group deleted.');
}

export async function addMemberAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const session = await requireSection('workflows');
  const groupId = text(formData, 'groupId');
  const userId = text(formData, 'userId').trim();
  if (groupId === '') return fail('Choose a person to add.');
  if (userId === '') {
    return {
      status: 'error',
      message: 'Choose a person to add.',
      fieldErrors: { userId: 'Choose a person to add.' },
    };
  }
  const from = text(formData, 'validFrom');
  const until = text(formData, 'validTo');
  try {
    if (from === '' && until === '') {
      await addApprovalGroupMember(session, groupId, userId);
    } else {
      const validFrom = from === '' ? null : kathmanduLocalToIso(from);
      const validTo = until === '' ? null : kathmanduLocalToIso(until);
      if ((from !== '' && validFrom === null) || (until !== '' && validTo === null)) {
        return fail('Enter the dates as shown in the picker.');
      }
      if (validFrom !== null && validTo !== null && new Date(validTo) <= new Date(validFrom)) {
        return fail('The membership must end after it starts.');
      }
      await addApprovalGroupMember(session, groupId, userId, { validFrom, validTo });
    }
  } catch (error) {
    return fail(describeError(error, 'manage approval groups'));
  }
  revalidatePath(PATH);
  return ok('Member added.');
}

export async function removeMemberAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const session = await requireSection('workflows');
  const groupId = text(formData, 'groupId');
  const userId = text(formData, 'userId');
  if (groupId === '' || userId === '') return fail('Missing member.');
  try {
    await removeApprovalGroupMember(session, groupId, userId);
  } catch (error) {
    return fail(describeError(error, 'manage approval groups'));
  }
  revalidatePath(PATH);
  return ok('Member removed.');
}

// ---- delegations -----------------------------------------------------------------------------------

export async function createDelegationAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const session = await requireSection('workflows');
  const fields = {
    fromUserId: text(formData, 'fromUserId').trim(),
    toUserId: text(formData, 'toUserId').trim(),
    startsAt: text(formData, 'startsAt'),
    endsAt: text(formData, 'endsAt'),
    documentType: text(formData, 'documentType').trim(),
    reason: text(formData, 'reason').trim(),
  };
  if (fields.fromUserId === '' || fields.toUserId === '') {
    return fail('Choose who is handing over and who takes over.', fields);
  }
  if (fields.fromUserId === fields.toUserId) {
    return fail('A person cannot delegate to themselves.', fields);
  }
  if (fields.reason === '') return fail('Enter why the person is standing in.', fields);
  // The form has no zone; the API needs an offset. Admins type Nepal time.
  const startsAt = kathmanduLocalToIso(fields.startsAt);
  const endsAt = kathmanduLocalToIso(fields.endsAt);
  if (!startsAt || !endsAt) return fail('Enter both a start and an end time.', fields);
  if (new Date(endsAt) <= new Date(startsAt)) {
    return fail('The end must be after the start.', fields);
  }

  try {
    await createDelegation(session, {
      fromUserId: fields.fromUserId,
      toUserId: fields.toUserId,
      startsAt,
      endsAt,
      documentType: fields.documentType === '' ? null : fields.documentType,
      reason: fields.reason,
    });
  } catch (error) {
    return fail(describeError(error, 'manage delegations'), fields);
  }
  revalidatePath(PATH);
  return ok('Delegation created.');
}

export async function revokeDelegationAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const session = await requireSection('workflows');
  const id = text(formData, 'id');
  if (id === '') return fail('Missing delegation.');
  try {
    await revokeDelegation(session, id);
  } catch (error) {
    return fail(describeError(error, 'manage delegations'));
  }
  revalidatePath(PATH);
  return ok('Delegation revoked.');
}
