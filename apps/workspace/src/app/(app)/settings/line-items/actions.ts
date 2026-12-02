'use server';
import { z } from 'zod';
import { revalidatePath } from 'next/cache';
import { putSetting } from '@/lib/api-admin';
import { writeCatalog, resolveSuggestion } from '@/lib/api-master-data';
import { ApiError } from '@/lib/api';
import { requireSection } from '../guard';
import { describeError } from '../admin-errors';
import { lists, conflictKind, modeFor, type List } from './model';

export async function saveReference(data: FormData) {
  const session = await requireSection('line-items');
  const get = (name: string) => {
    const value = data.get(name);
    return typeof value === 'string' ? value.trim() : '';
  };
  const table = get('table'),
    id = get('id'),
    op = get('op');
  const expectedVersion = Number(get('version'));
  if (id && !z.guid().safeParse(id).success)
    return { kind: 'error', message: 'Choose a valid catalog entry.' } as const;
  try {
    if (table === 'policy') {
      await putSetting(
        session,
        'tax.hs_code',
        { mode: modeFor(get('required') === 'true') },
        get('version') ? expectedVersion : null,
      );
    } else if (table === 'suggestions' && id && (op === 'promote' || op === 'clear')) {
      await resolveSuggestion(session, id, op === 'promote');
    } else if (Object.hasOwn(lists, table)) {
      const list = table as List;
      const fields = Object.fromEntries(
        lists[list].fields.map((field) => [
          field,
          field === 'hsCode' ? get(field) || null : get(field),
        ]),
      );
      if (op === 'delete' && id)
        await writeCatalog(session, list, id, 'DELETE', { expectedVersion });
      else if (op === 'edit' && id)
        await writeCatalog(session, list, id, 'PATCH', { ...fields, expectedVersion });
      else if (op === 'add' && !id) await writeCatalog(session, list, '', 'POST', fields);
      else throw new Error('Unknown operation');
    } else throw new Error('Unknown list');
  } catch (error) {
    const message = describeError(error, 'save this change');
    if (error instanceof ApiError && error.status === 409) {
      if (conflictKind(message) === 'duplicate')
        return { kind: 'duplicate', message: 'This value already exists.' } as const;
      revalidatePath('/settings/line-items');
      return { kind: 'stale', message: 'Changed by someone else, reloaded' } as const;
    }
    return { kind: 'error', message } as const;
  }
  revalidatePath('/settings/line-items');
  return { kind: 'ok', message: 'Changes saved.' } as const;
}
