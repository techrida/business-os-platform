import type { AttachDocumentState, CaseFormState } from '@/app/(app)/verification/case-actions';

/**
 * The KYB server actions for the harness: each posts the form to `/__actions/<name>`, and the test answers
 * with the state the real action returns (case-actions.test.ts pins those states). A route that fails
 * makes the action throw, as a lost server action does.
 */
async function post<T>(name: string, form: FormData): Promise<T> {
  const response = await fetch(`/__actions/${name}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(Object.fromEntries(form.entries())),
  });
  return (await response.json()) as T;
}

export function attachDocumentAction(
  _prev: AttachDocumentState,
  form: FormData,
): Promise<AttachDocumentState> {
  return post('attach', form);
}

export function removeDocumentAction(form: FormData): Promise<CaseFormState> {
  return post('remove', form);
}

export type { AttachDocumentState, CaseFormState };
