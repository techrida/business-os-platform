import { HttpException } from '@nestjs/common';
import { expect } from 'vitest';

export async function expectHttpError(
  run: () => Promise<unknown>,
  status: number,
  expected?: string | { code?: string; message?: string },
): Promise<void> {
  let caught: { status: number; body: unknown } | undefined;
  try {
    await run();
  } catch (error) {
    if (error instanceof HttpException) {
      caught = { status: error.getStatus(), body: error.getResponse() };
    } else {
      throw error;
    }
  }
  expect(caught).toBeDefined();
  expect(caught?.status).toBe(status);
  const matcher = typeof expected === 'string' ? { code: expected } : expected;
  if (matcher?.code !== undefined) {
    expect(caught?.body).toMatchObject({ code: matcher.code });
  }
  if (matcher?.message !== undefined) {
    if (typeof caught?.body === 'string') {
      expect(caught.body).toBe(matcher.message);
    } else {
      expect(caught?.body).toMatchObject({ message: matcher.message });
    }
  }
}

/** `status:code` of a refused call, or `'ok'`. */
export async function refusalOf(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
    return 'ok';
  } catch (error) {
    const e = error as { getStatus?: () => number; getResponse?: () => { code?: string } };
    return `${e.getStatus?.()}:${e.getResponse?.().code}`;
  }
}
