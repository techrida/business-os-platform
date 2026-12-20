'use server';

import type { PartyImportResolution } from '@bos/contracts';
import { redirect } from 'next/navigation';

import { commitImport, importFailureMessage, resolveImportRow } from '@/lib/api-imports';
import { requireStaffSession } from '@/lib/bff';

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CHOICE_ERROR = 'Choose whether to create a new organization or attach to a near match.';

const resultPath = (id: string, notice?: string): string =>
  notice === undefined
    ? `/imports/result/${id}`
    : `/imports/result/${id}?${new URLSearchParams({ error: notice.slice(0, 300) })}`;

/** Reads the Q-7 choice control: `new` or `attach:<partyId>`. Null for anything else. */
function parseChoice(
  raw: FormDataEntryValue | null,
): { resolution: PartyImportResolution; targetPartyId?: string } | null {
  if (raw === 'new') return { resolution: 'new' };
  if (typeof raw !== 'string' || !raw.startsWith('attach:')) return null;
  const target = raw.slice('attach:'.length);
  if (!GUID.test(target)) return null;
  return { resolution: 'attach', targetPartyId: target.toLowerCase() };
}

/**
 * Creates the valid rows of a previewed import. The API checks the grants of the party types the rows carry, looks
 * for duplicates and Q-7 targets again at the moment of the write and does it all in one transaction; committing
 * twice answers the same result. Either way the person lands back on the result page, which is read from the stored
 * record.
 */
export async function commitImportAction(formData: FormData): Promise<void> {
  const raw = formData.get('id');
  const id = typeof raw === 'string' && GUID.test(raw) ? raw.toLowerCase() : null;
  if (id === null) redirect('/imports');
  const session = await requireStaffSession(`/imports/result/${id}`);
  let notice: string | undefined;
  try {
    await commitImport(session, id);
  } catch (err) {
    notice = importFailureMessage(err);
  }
  redirect(resultPath(id, notice));
}

/**
 * Saves the user's Q-7 choice for one preview row (create a new organization, or attach this row's role and contacts
 * to an existing near match) and returns to the result page.
 */
export async function resolveImportRowAction(formData: FormData): Promise<void> {
  const rawId = formData.get('id');
  const id = typeof rawId === 'string' && GUID.test(rawId) ? rawId.toLowerCase() : null;
  if (id === null) redirect('/imports');
  const rawLine = formData.get('line');
  const line = typeof rawLine === 'string' && /^\d+$/.test(rawLine) ? Number(rawLine) : NaN;
  if (!Number.isSafeInteger(line) || line < 2)
    redirect(resultPath(id, 'That import line is not valid.'));
  const choice = parseChoice(formData.get('choice'));
  if (choice === null) redirect(resultPath(id, CHOICE_ERROR));
  const session = await requireStaffSession(`/imports/result/${id}`);
  let notice: string | undefined;
  try {
    await resolveImportRow(session, id, { line, ...choice });
  } catch (err) {
    notice = importFailureMessage(err);
  }
  redirect(resultPath(id, notice));
}
