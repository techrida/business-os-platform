export const INCOMPLETE_FORM = 'This form is incomplete. Reload the page and try again.';

export function formText(form: FormData, name: string, opts?: { trim?: boolean }): string {
  const value = form.get(name);
  if (typeof value !== 'string') return '';
  return opts?.trim ? value.trim() : value;
}

export function postedSerials(form: FormData, key: string): string[] {
  return form
    .getAll(`serials.${key}`)
    .filter((value): value is string => typeof value === 'string' && value !== '');
}

export function actionRefused(
  key: string,
  failure: { definite: boolean; message: string; reload?: boolean | undefined },
  nextUuid: () => string,
) {
  return {
    key: failure.definite ? nextUuid() : key,
    error: failure.message,
    ...(failure.reload ? { reload: true } : {}),
  };
}
