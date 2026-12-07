'use server';

import {
  CreatePerformanceTemplateBodySchema,
  ErrorBodySchema,
  PerformanceTemplateSpecSchema,
} from '@bos/contracts';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';

import {
  createPerformanceTemplate,
  publishPerformanceTemplateVersion,
  savePerformanceTemplateVersion,
} from '@/lib/api-performance';

import { describeError } from '../../admin-errors';
import { fail, ok, type ActionState } from '../../action-state';
import { requireSection } from '../../guard';

// Server Actions of Settings > People > Performance templates (P7 unit H24). Each checks the section permission
// (performance.manage) again, because each one is its own request apart from the page that drew the form.

const PATH = '/settings/people/performance-templates';
const CHECK = 'Check the form and try again.';
const NAME_TAKEN = 'A template with this name already exists.';

const text = (formData: FormData, name: string): string => {
  const value = formData.get(name);
  return typeof value === 'string' ? value.trim() : '';
};

/** The API's error code from its envelope, when it sent one. */
function codeOf(error: unknown): string | null {
  if (typeof error !== 'object' || error === null || !('body' in error)) return null;
  const parsed = ErrorBodySchema.safeParse(error.body);
  return parsed.success ? parsed.data.error.code : null;
}

function specOf(formData: FormData): unknown {
  const raw = formData.get('spec');
  if (typeof raw !== 'string') return undefined;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return undefined;
  }
}

/** The hidden `id` and `expectedVersion` every version form posts, or null when they were tampered with. */
function versionFields(formData: FormData): { id: string; expectedVersion: number } | null {
  const id = text(formData, 'id');
  const expectedVersion = Number(text(formData, 'expectedVersion'));
  if (!z.guid().safeParse(id).success || !Number.isInteger(expectedVersion) || expectedVersion < 1)
    return null;
  return { id, expectedVersion };
}

export async function createTemplateAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const session = await requireSection('people.performance-templates');
  const fields = { name: text(formData, 'name') };
  const spec = specOf(formData);
  if (spec === undefined) return fail(CHECK, fields);
  const parsed = CreatePerformanceTemplateBodySchema.safeParse({ name: fields.name, spec });
  if (!parsed.success) {
    const message = 'Check the name and the questions.';
    const nameIssue = parsed.error.issues.some((issue) => issue.path[0] === 'name');
    return {
      ...fail(message, fields),
      ...(nameIssue ? { fieldErrors: { name: 'Enter a name of up to 120 characters.' } } : {}),
    };
  }
  let createdId: string;
  try {
    createdId = (await createPerformanceTemplate(session, parsed.data)).id;
  } catch (error) {
    if (codeOf(error) === 'template_name_taken')
      return { ...fail(NAME_TAKEN, fields), fieldErrors: { name: NAME_TAKEN } };
    return fail(describeError(error, 'write performance templates'), fields);
  }
  revalidatePath(PATH);
  redirect(`${PATH}/${createdId}`);
}

export async function saveVersionAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const session = await requireSection('people.performance-templates');
  const target = versionFields(formData);
  const spec = PerformanceTemplateSpecSchema.safeParse(specOf(formData));
  if (target === null) return fail(CHECK);
  if (!spec.success) return fail('Check the questions.');
  try {
    await savePerformanceTemplateVersion(session, target.id, {
      expectedVersion: target.expectedVersion,
      spec: spec.data,
    });
  } catch (error) {
    return fail(describeError(error, 'write performance templates'));
  }
  revalidatePath(`${PATH}/${target.id}`);
  return ok('Saved.');
}

export async function publishVersionAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const session = await requireSection('people.performance-templates');
  const target = versionFields(formData);
  const versionId = text(formData, 'versionId');
  if (target === null || !z.guid().safeParse(versionId).success) return fail(CHECK);
  try {
    await publishPerformanceTemplateVersion(session, target.id, versionId, target.expectedVersion);
  } catch (error) {
    return fail(describeError(error, 'publish performance templates'));
  }
  revalidatePath(`${PATH}/${target.id}`);
  revalidatePath(PATH);
  return ok('Published.');
}
