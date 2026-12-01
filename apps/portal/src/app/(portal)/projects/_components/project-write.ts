import type { z } from 'zod';

export async function postProject<T>(
  url: string,
  body: unknown,
  schema: z.ZodType<T>,
  key?: string,
): Promise<T> {
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(key ? { 'Idempotency-Key': key } : {}),
    },
    body: JSON.stringify(body),
  });
  const result: unknown = await response.json().catch(() => null);
  if (!response.ok || result === null) {
    throw new Error(
      result && typeof result === 'object' && 'error' in result && typeof result.error === 'string'
        ? result.error
        : 'We could not confirm this update. Please try again.',
    );
  }
  const parsed = schema.safeParse(result);
  if (!parsed.success)
    throw new Error('We could not confirm this update. Refresh the project to check its status.');
  return parsed.data;
}

export function projectWriteKey() {
  let previous = '';
  let key = '';
  return (body: unknown) => {
    const current = JSON.stringify(body);
    if (current !== previous) {
      previous = current;
      key = crypto.randomUUID();
    }
    return key;
  };
}
