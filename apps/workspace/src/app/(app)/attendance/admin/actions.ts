'use server';

export type RecalculateActionResult =
  | { ok: true; queued: number; message: string }
  | { ok: false; message: string };

export async function recalculateAction(_input: {
  from: string;
  to: string;
}): Promise<RecalculateActionResult> {
  throw new Error('not implemented');
}
