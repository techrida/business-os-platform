// Where uploaded bytes live: FILES_ROOT/{quarantine,clean}/<tenantId>/<versionId> on the files volume. An upload in
// progress streams into FILES_ROOT/staging/<tenantId>/<versionId>/<uuid> first, so bytes no row records never sit
// under a version key, and a staged file a crash left behind can be found and deleted.
// Serves NFR Security (an unscanned file sits in a folder nothing serves from) and Reliability (a file is
// moved into clean/ with one atomic rename, so a reader never sees a half-written clean file).
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readdir, rename, rm, rmdir, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Transform, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export const STORAGE_ADAPTER = Symbol('STORAGE_ADAPTER');

/** How much of the file's start is kept for the type check (CSV rule: no NUL byte in the first 64 KB). */
export const HEAD_BYTES = 64 * 1024;

/** Staged files this much older than any live upload can be are left by a crash, and are deleted. */
export const STAGING_ABANDONED_MS = 30 * 60_000;

/** The stream carried more bytes than the cap. Thrown while streaming, so the rest is never written. */
export class PayloadTooLargeError extends Error {
  constructor(readonly maxBytes: number) {
    super(`upload is larger than ${maxBytes} bytes`);
    this.name = 'PayloadTooLargeError';
  }
}

export class StoredFileNotFoundError extends Error {
  constructor() {
    super('stored file not found');
    this.name = 'StoredFileNotFoundError';
  }
}

export interface StorageAdapter {
  /** Streams `src` into staging/<stageKey>, counting bytes and hashing as it goes. Throws PayloadTooLargeError over the cap. */
  writeStaging(
    stageKey: string,
    src: Readable,
    maxBytes: number,
  ): Promise<{ bytes: number; sha256: Buffer; head: Buffer }>;
  stagingPath(stageKey: string): string;
  /** Moves staging/<stageKey> to quarantine/<versionKey>, one rename on the same volume. */
  commitStaging(stageKey: string, versionKey: string): Promise<void>;
  /** Deletes a staged file, whole or partial; fine when it is gone. */
  removeStaging(stageKey: string): Promise<void>;
  /** Deletes staged files last written before `before`, and the empty folders they leave. Answers how many. */
  removeStagedBefore(before: Date): Promise<number>;
  /** Moves quarantine/<key> to clean/<key>. Safe to repeat (a retried job finds it already moved). */
  promote(key: string): Promise<void>;
  openClean(key: string): Promise<Readable>;
  quarantinePath(key: string): string;
  removeQuarantine(key: string): Promise<void>;
  /** Deletes clean/<key>; fine on a missing file. Only for bytes that were never served (a generated file refused). */
  removeClean(key: string): Promise<void>;
}

// "<uuid>/<uuid>" (a version) or "<uuid>/<uuid>/<uuid>" (a staged upload) and nothing else: the key becomes a path, so
// this is also the path-traversal guard.
const UUID = '[0-9a-f]{8}-[0-9a-f-]{27}';
const KEY = new RegExp(`^${UUID}/${UUID}$`, 'i');
const STAGE_KEY = new RegExp(`^${UUID}/${UUID}/${UUID}$`, 'i');

function safeKey(key: string, shape = KEY): string {
  if (!shape.test(key)) throw new Error('invalid storage key');
  return key;
}

export class DiskStorageAdapter implements StorageAdapter {
  constructor(private readonly root: string) {}

  quarantinePath(key: string): string {
    return join(this.root, 'quarantine', safeKey(key));
  }

  private cleanPath(key: string): string {
    return join(this.root, 'clean', safeKey(key));
  }

  stagingPath(stageKey: string): string {
    return join(this.root, 'staging', safeKey(stageKey, STAGE_KEY));
  }

  async writeStaging(
    stageKey: string,
    src: Readable,
    maxBytes: number,
  ): Promise<{ bytes: number; sha256: Buffer; head: Buffer }> {
    const finalPath = this.stagingPath(stageKey);
    // Written under a temporary name and renamed at the end, so stagingPath() only ever exists whole.
    const partPath = `${finalPath}.part`;
    await mkdir(dirname(finalPath), { recursive: true });

    const hash = createHash('sha256');
    const head: Buffer[] = [];
    let headLength = 0;
    let bytes = 0;
    const counter = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        bytes += chunk.length;
        if (bytes > maxBytes) {
          // Fail before the chunk is written: a hostile sender cannot fill the disk past the cap.
          callback(new PayloadTooLargeError(maxBytes));
          return;
        }
        hash.update(chunk);
        if (headLength < HEAD_BYTES) {
          const slice = chunk.subarray(0, HEAD_BYTES - headLength);
          head.push(slice);
          headLength += slice.length;
        }
        callback(null, chunk);
      },
    });

    try {
      await pipeline(src, counter, createWriteStream(partPath, { flags: 'w', mode: 0o640 }));
      await rename(partPath, finalPath);
    } catch (error) {
      await rm(partPath, { force: true });
      throw error;
    }
    return { bytes, sha256: hash.digest(), head: Buffer.concat(head) };
  }

  async commitStaging(stageKey: string, versionKey: string): Promise<void> {
    const to = this.quarantinePath(versionKey);
    await mkdir(dirname(to), { recursive: true });
    await rename(this.stagingPath(stageKey), to);
  }

  async removeStaging(stageKey: string): Promise<void> {
    const path = this.stagingPath(stageKey);
    await rm(path, { force: true });
    await rm(`${path}.part`, { force: true });
  }

  async removeStagedBefore(before: Date): Promise<number> {
    const root = join(this.root, 'staging');
    let removed = 0;
    for (const tenant of await namesIn(root)) {
      for (const version of await namesIn(join(root, tenant))) {
        const dir = join(root, tenant, version);
        for (const name of await namesIn(dir)) {
          const at = await mtimeOf(join(dir, name));
          if (at !== null && at < before) {
            await rm(join(dir, name), { force: true });
            removed += 1;
          }
        }
        // Only an empty folder goes, and only one left alone as long as its files would be.
        const at = await mtimeOf(dir);
        if (at !== null && at < before) await rmdir(dir).catch(ignoreNotEmpty);
      }
    }
    return removed;
  }

  async promote(key: string): Promise<void> {
    const from = this.quarantinePath(key);
    const to = this.cleanPath(key);
    await mkdir(dirname(to), { recursive: true });
    try {
      await rename(from, to);
    } catch (error) {
      // A retried job after a crash between the rename and the database update: already moved is fine.
      if (isNotFound(error) && (await exists(to))) return;
      throw error;
    }
  }

  async openClean(key: string): Promise<Readable> {
    const path = this.cleanPath(key);
    if (!(await exists(path))) throw new StoredFileNotFoundError();
    return createReadStream(path);
  }

  async removeQuarantine(key: string): Promise<void> {
    await rm(this.quarantinePath(key), { force: true });
  }

  async removeClean(key: string): Promise<void> {
    await rm(this.cleanPath(key), { force: true });
  }
}

async function namesIn(dir: string): Promise<string[]> {
  try {
    return await readdir(dir);
  } catch (error) {
    if (isNotFound(error)) return [];
    throw error;
  }
}

async function mtimeOf(path: string): Promise<Date | null> {
  try {
    return (await stat(path)).mtime;
  } catch (error) {
    if (isNotFound(error)) return null;
    throw error;
  }
}

function ignoreNotEmpty(error: unknown): void {
  const code = (error as { code?: unknown }).code;
  if (code !== 'ENOTEMPTY' && code !== 'EEXIST' && code !== 'ENOENT') throw error;
}

function isNotFound(error: unknown): boolean {
  return (
    typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'ENOENT'
  );
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}
