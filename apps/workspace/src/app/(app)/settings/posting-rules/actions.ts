'use server';

import { randomUUID } from 'node:crypto';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import { keyOf, nextKey } from '@/components/p2/crm/idempotency';
import { getPermissionCheck } from '@/lib/live-permissions';
import { createRuleSet, getRuleSet, saveRules, submitRuleSet } from '@/lib/api-gl-rules';

import { requireSection } from '../guard';
import { parseCreateRuleSet, parseSaveRules, parseSubmitRuleSet } from './_lib/forms';
import { rulesFailure } from './_lib/failure';
import type { RulesFormState } from './_lib/state';
import { toRuleInput } from './_lib/rules-model';

const PATH = '/settings/posting-rules';
const DENIED = 'Your roles do not include changing posting rules.';

export async function createRuleSetAction(
  _prev: RulesFormState,
  form: FormData,
): Promise<RulesFormState> {
  const session = await requireSection('posting-rules');
  const key = keyOf(form);
  if (!(await getPermissionCheck(session))('gl.rules.write')) return { key, error: DENIED };
  const parsed = parseCreateRuleSet(form);
  if (!parsed.ok) return { key, errors: parsed.errors };

  let created: Awaited<ReturnType<typeof createRuleSet>>;
  try {
    created = await createRuleSet(session, parsed.data, key);
  } catch (err) {
    const failure = rulesFailure(err, 'create');
    return {
      key: nextKey(err, key),
      error: failure.errors?.form ?? failure.message,
      reload: failure.reload,
      ...(failure.errors === undefined ? {} : { errors: failure.errors }),
    };
  }
  revalidatePath(PATH);
  redirect(`${PATH}?set=${created.id}`);
}

export async function saveRulesAction(
  _prev: RulesFormState,
  form: FormData,
): Promise<RulesFormState> {
  const session = await requireSection('posting-rules');
  const key = keyOf(form);
  if (!(await getPermissionCheck(session))('gl.rules.write')) return { key, error: DENIED };
  const parsed = parseSaveRules(form);
  if (!parsed.ok) return { key, errors: parsed.errors };

  let keptCount: number | undefined;
  try {
    const current = await getRuleSet(session, parsed.id);
    const kept = current.rules
      .filter((rule) => rule.eventType !== parsed.eventType)
      .map(toRuleInput);
    keptCount = kept.length;
    await saveRules(
      session,
      parsed.id,
      { expectedVersion: parsed.expectedVersion, rules: [...kept, ...parsed.rules] },
      key,
    );
  } catch (err) {
    const failure = rulesFailure(err, 'save', keptCount);
    return {
      key: nextKey(err, key),
      error: failure.errors?.form ?? failure.message,
      reload: failure.reload,
      ...(failure.errors === undefined ? {} : { errors: failure.errors }),
    };
  }

  revalidatePath(PATH);
  return { key: randomUUID(), done: true };
}

export async function submitRuleSetAction(
  _prev: RulesFormState,
  form: FormData,
): Promise<RulesFormState> {
  const session = await requireSection('posting-rules');
  const key = keyOf(form);
  if (!(await getPermissionCheck(session))('gl.rules.write')) return { key, error: DENIED };
  const parsed = parseSubmitRuleSet(form);
  if (!parsed.ok) return { key, errors: parsed.errors };

  let result: Awaited<ReturnType<typeof submitRuleSet>>;
  try {
    result = await submitRuleSet(session, parsed.id, parsed.data, key);
  } catch (err) {
    const failure = rulesFailure(err, 'submit');
    return {
      key: nextKey(err, key),
      error: failure.message,
      reload: failure.reload,
      ...(failure.errors === undefined ? {} : { errors: failure.errors }),
    };
  }

  revalidatePath(PATH);
  return { key: randomUUID(), done: true, status: result.status };
}
