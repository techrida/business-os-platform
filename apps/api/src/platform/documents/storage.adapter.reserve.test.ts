vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...real,
    writeFile: vi.fn(real.writeFile),
    mkdir: vi.fn(real.mkdir),
  };
});

import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { DiskStorageAdapter } from './storage.adapter';

let root: string;
let storage: DiskStorageAdapter;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'bos-staging-reserve-'));
  storage = new DiskStorageAdapter(root);
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

beforeEach(async () => {
  const real = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
  vi.mocked(writeFile).mockReset().mockImplementation(real.writeFile);
  vi.mocked(mkdir).mockReset().mockImplementation(real.mkdir);
});

describe('DiskStorageAdapter.reserveStaging', () => {
  it('makes the folder again and retries once when the write finds it gone', async () => {
    vi.mocked(writeFile).mockRejectedValueOnce(
      Object.assign(new Error('gone'), { code: 'ENOENT' }),
    );
    const key = `${randomUUID()}/${randomUUID()}/${randomUUID()}`;

    await expect(storage.reserveStaging(key)).resolves.toBeUndefined();

    expect((await stat(`${storage.stagingPath(key)}.part`)).isFile()).toBe(true);
    expect(writeFile).toHaveBeenCalledTimes(2);
    expect(mkdir).toHaveBeenCalledTimes(2);
  });

  it('gives up after the second failure', async () => {
    vi.mocked(writeFile)
      .mockRejectedValueOnce(Object.assign(new Error('gone'), { code: 'ENOENT' }))
      .mockRejectedValueOnce(Object.assign(new Error('gone again'), { code: 'ENOENT' }));
    const key = `${randomUUID()}/${randomUUID()}/${randomUUID()}`;

    await expect(storage.reserveStaging(key)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(writeFile).toHaveBeenCalledTimes(2);
  });

  it('does not retry any other error', async () => {
    vi.mocked(writeFile).mockRejectedValueOnce(
      Object.assign(new Error('permission denied'), { code: 'EACCES' }),
    );
    const key = `${randomUUID()}/${randomUUID()}/${randomUUID()}`;

    await expect(storage.reserveStaging(key)).rejects.toMatchObject({ code: 'EACCES' });
    expect(writeFile).toHaveBeenCalledTimes(1);
  });
});
