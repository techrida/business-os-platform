// DiskStorageAdapter on a real temp dir: hashing, the byte cap, staging, promote, and the path guard.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';

import { Logger } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import {
  HEAD_BYTES,
  DiskStorageAdapter,
  PayloadTooLargeError,
  StoredFileNotFoundError,
} from './storage.adapter';

const MAX = 26_214_400; // 25 MiB, MAX_UPLOAD_BYTES

let root: string;
let storage: DiskStorageAdapter;
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'bos-storage-'));
  storage = new DiskStorageAdapter(root);
});
afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

const newKey = () => `${randomUUID()}/${randomUUID()}`;
const stageOf = (key: string) => `${key}/${randomUUID()}`;

/** Stores `bytes` at quarantine/<key> the way an upload does: staged, then committed. */
async function stored(key: string, bytes: Buffer): Promise<void> {
  const stage = stageOf(key);
  await storage.writeStaging(stage, Readable.from([bytes]), MAX);
  await storage.commitStaging(stage, key);
}
/** `count` bytes of one value, in 1 MiB chunks, without ever holding the whole thing. */
function repeat(count: number, value = 1): Readable {
  return Readable.from(
    (function* () {
      let left = count;
      while (left > 0) {
        const size = Math.min(left, 1024 * 1024);
        yield Buffer.alloc(size, value);
        left -= size;
      }
    })(),
  );
}

describe('DiskStorageAdapter', () => {
  it('stages the bytes outside quarantine, and the returned SHA-256, byte count and head match', async () => {
    const data = randomBytes(300 * 1024);
    const key = newKey();
    const stage = stageOf(key);
    const written = await storage.writeStaging(
      stage,
      Readable.from([data.subarray(0, 100_000), data.subarray(100_000)]),
      MAX,
    );
    expect(written.bytes).toBe(data.length);
    expect(written.sha256.toString('hex')).toBe(createHash('sha256').update(data).digest('hex'));
    expect(written.head.equals(data.subarray(0, HEAD_BYTES))).toBe(true);
    expect(storage.stagingPath(stage).startsWith(join(root, 'staging'))).toBe(true);
    await expect(stat(storage.quarantinePath(key))).rejects.toMatchObject({ code: 'ENOENT' });
    await storage.commitStaging(stage, key);
    expect((await readFile(storage.quarantinePath(key))).equals(data)).toBe(true);
    await expect(stat(storage.stagingPath(stage))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('accepts exactly 25 MiB and refuses 25 MiB + 1 byte, leaving no file behind', async () => {
    expect((await storage.writeStaging(stageOf(newKey()), repeat(MAX), MAX)).bytes).toBe(MAX);

    const bad = stageOf(newKey());
    await expect(storage.writeStaging(bad, repeat(MAX + 1), MAX)).rejects.toBeInstanceOf(
      PayloadTooLargeError,
    );
    await expect(stat(storage.stagingPath(bad))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(stat(`${storage.stagingPath(bad)}.part`)).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });

  it('stops a stream when its signal aborts and removes the partial file', async () => {
    const stage = stageOf(newKey());
    const src = new Readable({ read() {} });
    src.push(Buffer.from('a first chunk'));
    const stop = new AbortController();
    const writing = storage.writeStaging(stage, src, MAX, stop.signal);
    stop.abort();
    await expect(writing).rejects.toThrow();
    await expect(stat(`${storage.stagingPath(stage)}.part`)).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });

  it("reports when a version's upload last wrote a staged byte, null when none is staged", async () => {
    const [tenant = '', version = ''] = newKey().split('/');
    expect(await storage.lastStagedWrite(tenant, version)).toBeNull();
    const stage = `${tenant}/${version}/${randomUUID()}`;
    await storage.reserveStaging(stage);
    const at = new Date('2026-01-01T10:00:00Z');
    await utimes(`${storage.stagingPath(stage)}.part`, at, at);
    expect(await storage.lastStagedWrite(tenant, version)).toEqual(at);
    await storage.removeStaging(stage);
    expect(await storage.lastStagedWrite(tenant, version)).toBeNull();
  });

  it('removes only staged files last written before the cutoff, and their emptied folders', async () => {
    const old = stageOf(newKey());
    const live = stageOf(newKey());
    await storage.writeStaging(old, Readable.from([Buffer.from('crashed')]), MAX);
    await storage.reserveStaging(live);
    const long = new Date('2026-01-01T10:00:00Z');
    await utimes(storage.stagingPath(old), long, long);
    const cutoff = new Date('2026-01-01T11:00:00Z');

    expect(await storage.removeStagedBefore(cutoff)).toBe(1);
    await expect(stat(storage.stagingPath(old))).rejects.toMatchObject({ code: 'ENOENT' });
    expect((await stat(`${storage.stagingPath(live)}.part`)).isFile()).toBe(true);

    // The emptied folder goes once it, too, is older than the cutoff.
    const folder = join(storage.stagingPath(old), '..');
    await utimes(folder, long, long);
    await storage.removeStagedBefore(cutoff);
    await expect(stat(folder)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('skips an entry it cannot clean, warns, and cleans the rest', async () => {
    const oddRoot = await mkdtemp(join(tmpdir(), 'bos-staging-odd-'));
    const oddStorage = new DiskStorageAdapter(oddRoot);
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

    try {
      const staging = join(oddRoot, 'staging');
      const tenantFile = join(staging, randomUUID());
      const tenant = randomUUID();
      const versionFile = join(staging, tenant, randomUUID());
      const badVersionDir = join(staging, tenant, randomUUID());
      const stagedFolder = join(badVersionDir, randomUUID());
      const stageKey = `${randomUUID()}/${randomUUID()}/${randomUUID()}`;
      const stagedFile = oddStorage.stagingPath(stageKey);
      const long = new Date('2026-01-01T10:00:00Z');
      const cutoff = new Date('2026-01-01T11:00:00Z');

      await mkdir(staging, { recursive: true });
      await writeFile(tenantFile, 'unexpected tenant entry');
      await mkdir(join(staging, tenant), { recursive: true });
      await writeFile(versionFile, 'unexpected version entry');
      await mkdir(stagedFolder, { recursive: true });
      await oddStorage.writeStaging(
        stageKey,
        Readable.from([Buffer.from('crashed')]),
        MAX,
      );
      await Promise.all(
        [tenantFile, versionFile, stagedFolder, stagedFile].map((path) =>
          utimes(path, long, long),
        ),
      );

      expect(await oddStorage.removeStagedBefore(cutoff)).toBe(1);
      await expect(stat(stagedFile)).rejects.toMatchObject({ code: 'ENOENT' });
      expect((await stat(tenantFile)).isFile()).toBe(true);
      expect((await stat(versionFile)).isFile()).toBe(true);
      expect((await stat(stagedFolder)).isDirectory()).toBe(true);
      expect(warn).toHaveBeenCalledTimes(3);
      for (const [message] of warn.mock.calls) {
        expect(message).toMatch(/^staging cleanup skipped [0-9a-f-]+(\/[0-9a-f-]+){0,2}: \S+$/);
        expect(message).not.toContain(oddRoot);
      }
    } finally {
      warn.mockRestore();
      await rm(oddRoot, { recursive: true, force: true });
    }
  });

  it('removes the partial file when the source stream breaks', async () => {
    const key = newKey();
    const src = new Readable({
      read() {
        this.push(Buffer.from('some bytes'));
        this.destroy(new Error('connection reset'));
      },
    });
    const stage = stageOf(key);
    await expect(storage.writeStaging(stage, src, MAX)).rejects.toThrow('connection reset');
    await expect(stat(`${storage.stagingPath(stage)}.part`)).rejects.toMatchObject({
      code: 'ENOENT',
    });
    await expect(stat(storage.quarantinePath(key))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('promote moves quarantine to clean; openClean reads it; promote can be repeated', async () => {
    const key = newKey();
    await stored(key, Buffer.from('hello'));
    await storage.promote(key);
    await expect(stat(storage.quarantinePath(key))).rejects.toMatchObject({ code: 'ENOENT' });
    const chunks: Buffer[] = [];
    for await (const c of await storage.openClean(key)) chunks.push(c as Buffer);
    expect(Buffer.concat(chunks).toString()).toBe('hello');
    await expect(storage.promote(key)).resolves.toBeUndefined(); // a retried job after a crash
  });

  it('promote fails when the file is in neither folder; openClean says not found for quarantined files', async () => {
    await expect(storage.promote(newKey())).rejects.toMatchObject({ code: 'ENOENT' });
    const key = newKey();
    await stored(key, Buffer.from('x'));
    await expect(storage.openClean(key)).rejects.toBeInstanceOf(StoredFileNotFoundError); // not clean yet
  });

  it('removeQuarantine deletes, and is fine on a missing file', async () => {
    const key = newKey();
    await stored(key, Buffer.from('x'));
    await storage.removeQuarantine(key);
    await storage.removeQuarantine(key);
    await expect(stat(storage.quarantinePath(key))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('removeClean deletes a promoted file, and is fine on a missing file', async () => {
    const key = newKey();
    await stored(key, Buffer.from('x'));
    await storage.promote(key);
    await storage.removeClean(key);
    await storage.removeClean(key);
    await expect(storage.openClean(key)).rejects.toBeInstanceOf(StoredFileNotFoundError);
  });

  it('hasClean tells a promoted file from a missing one', async () => {
    const key = newKey();
    const [tenantId = ''] = key.split('/');
    await stored(key, Buffer.from('x'));
    await storage.promote(key);

    expect(await storage.hasClean(key)).toBe(true);
    expect(await storage.hasClean(`${tenantId}/${randomUUID()}`)).toBe(false);
  });

  it('listCleanNames lists only one tenant and returns [] for an unknown tenant', async () => {
    const tenantA = randomUUID();
    const tenantB = randomUUID();
    const versionA1 = randomUUID();
    const versionA2 = randomUUID();
    const versionB = randomUUID();

    for (const [tenantId, versionId] of [
      [tenantA, versionA1],
      [tenantA, versionA2],
      [tenantB, versionB],
    ]) {
      const key = `${tenantId}/${versionId}`;
      await stored(key, Buffer.from('x'));
      await storage.promote(key);
    }

    expect((await storage.listCleanNames(tenantA)).sort()).toEqual([versionA1, versionA2].sort());
    expect(await storage.listCleanNames(randomUUID())).toEqual([]);
    await expect(storage.listCleanNames('../x')).rejects.toThrow('invalid storage key');
  });

  it('refuses keys that are not <uuid>/<uuid> (path traversal guard)', () => {
    for (const key of [
      '../../etc/passwd',
      `${randomUUID()}/../x`,
      `${randomUUID()}`,
      '',
      `${randomUUID()}/${randomUUID()}/extra`,
    ]) {
      expect(() => storage.quarantinePath(key)).toThrow('invalid storage key');
    }
    for (const key of [`${randomUUID()}/${randomUUID()}`, `${randomUUID()}/../${randomUUID()}`]) {
      expect(() => storage.stagingPath(key)).toThrow('invalid storage key');
    }
  });
});
