import { HandoverDtoSchema, type HandoverDto, type HandoverStatus } from '@bos/contracts';
import { z } from 'zod';

export const statusMeta = {
  draft: { label: 'Draft', tone: 'neutral' },
  submitted: { label: 'Submitted', tone: 'info' },
  returned: { label: 'Returned', tone: 'warning' },
  accepted: { label: 'Accepted', tone: 'success' },
} as const satisfies Record<HandoverStatus, { label: string; tone: string }>;

export async function command(
  path: string,
  method: 'POST' | 'PUT',
  body: unknown,
  key?: string,
): Promise<HandoverDto> {
  const response = await fetch(path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(key ? { 'Idempotency-Key': key } : {}) },
    body: JSON.stringify(body),
  });
  const result: unknown = await response.json();
  if (!response.ok) {
    const error = z.object({ error: z.object({ message: z.string() }) }).safeParse(result);
    throw new Error(error.data?.error.message ?? 'The request could not be completed.');
  }
  const parsed = HandoverDtoSchema.safeParse(result);
  if (!parsed.success) throw new Error('The handover response could not be read. Reload the page.');
  return parsed.data;
}
