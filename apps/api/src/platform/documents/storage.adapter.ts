// Where uploaded bytes live: FILES_ROOT/{quarantine,clean}/<tenantId>/<versionId> on the files volume. An upload in
// progress streams into FILES_ROOT/staging/<tenantId>/<versionId>/<uuid> first, so bytes no row records never sit
// under a version key, and a staged file's age tells a live upload from an abandoned one.
// Serves NFR Security (an unscanned file sits in a folder nothing serves from) and Reliability (a file is
// moved into clean/ with one atomic rename, so a reader never sees a half-written clean file).
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readdir, rename, rm, rmdir, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { Transform, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import { Logger } from '@nestjs/common';

export const STORAGE_ADAPTER = Symbol('STORAGE_ADAPTER');

/** How much of the file's start is kept for the type check (CSV rule: no NUL byte in the first 64 KB). */
export const HEAD_BYTES = 64 * 1024;

/**
 * The longest one upload PUT may stream. The receive aborts a PUT at this age (Node's own request timeout, 5 minutes by
 * default, usually ends it sooner), so a staged file last written longer ago than this belongs to no live upload.
 */
export const UPLOAD_MAX_MS = 10 * 60_000;

/** Staged files this much older than any live upload can be are left by a crash, and are deleted. */
export const STAGING_ABANDONED_MS = 3 * UPLOAD_MAX_MS;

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
  /** Creates the empty staged file before anything is read, so the upload counts as live from its start. */
  reserveStaging(stageKey: string): Promise<void>;
  /**
   * Streams `src` into staging/<stageKey>, counting bytes and hashing as it goes. Throws PayloadTooLargeError over the
   * cap, and the signal's reason when it aborts.
   */
  writeStaging(
    stageKey: string,
    src: Readable,
    maxBytes: number,
    signal?: AbortSignal,
  ): Promise<{ bytes: number; sha256: Buffer; head: Buffer }>;
  stagingPath(stageKey: string): string;
  /** Moves staging/<stageKey> to quarantine/<versionKey>, one rename on the same volume. */
  commitStaging(stageKey: string, versionKey: string): Promise<void>;
  /** Deletes a staged file, whole or partial; fine when it is gone. */
  removeStaging(stageKey: string): Promise<void>;
  /** When an upload of this version last wrote a staged byte, or null when none is staged. */
  lastStagedWrite(tenantId: string, versionId: string): Promise<Date | null>;
  /** Deletes staged files last written before `before`, and the empty folders they leave. Answers how many. */
  removeStagedBefore(before: Date): Promise<number>;
  /** Moves quarantine/<key> to clean/<key>. Safe to repeat (a retried job finds it already moved). */
  promote(key: string): Promise<void>;
  openClean(key: string): Promise<Readable>;
  quarantinePath(key: string): string;
  removeQuarantine(key: string): Promise<void>;
  /** Deletes clean/<key>; fine on a missing file. Only for bytes that were never served (a generated file refused). */
  removeClean(key: string): Promise<void>;
  /** True when clean/<key> exists. For the nightly invariants check; never throws for a missing file. */
  hasClean(key: string): Promise<boolean>;
  /** The file names (version ids) under clean/<tenantId>/, or [] when the folder does not exist. */
  listCleanNames(tenantId: string): Promise<string[]>;
}

// "<uuid>/<uuid>" (a version) or "<uuid>/<uuid>/<uuid>" (a staged upload) and nothing else: the key becomes a path, so
// this is also the path-traversal guard.
const UUID = '[0-9a-f]{8}-[0-9a-f-]{27}';
const KEY = new RegExp(`^${UUID}/${UUID}$`, 'i');
const STAGE_KEY = new RegExp(`^${UUID}/${UUID}/${UUID}$`, 'i');
const UUID_ONLY = new RegExp(`^${UUID}$`, 'i');

function safeKey(key: string, shape = KEY): string {
  if (!shape.test(key)) throw new Error('invalid storage key');
  return key;
}

// A second guard on top of the key shape: the resolved path must stay inside its area folder.
function inside(area: string, key: string): string {
  const path = resolve(area, key);
  if (!path.startsWith(area + sep)) throw new Error('invalid storage key');
  return path;
}

export class DiskStorageAdapter implements StorageAdapter {
  private readonly logger = new Logger(DiskStorageAdapter.name);

  constructor(private readonly root: string) {}

  quarantinePath(key: string): string {
    return inside(resolve(this.root, 'quarantine'), safeKey(key));
  }

  private cleanPath(key: string): string {
    return inside(resolve(this.root, 'clean'), safeKey(key));
  }

  stagingPath(stageKey: string): string {
    return inside(resolve(this.root, 'staging'), safeKey(stageKey, STAGE_KEY));
  }

  async reserveStaging(stageKey: string): Promise<void> {
    const path = this.stagingPath(stageKey);
    await mkdir(dirname(path), { recursive: true });
    try {
      await writeFile(`${path}.part`, '', { mode: 0o640 });
      return;
    } catch (error) {
      if (!isNotFound(error)) throw error;
    }
    // The scan sweep removed the empty folder between the mkdir and the write: make it again, once.
    await mkdir(dirname(path), { recursive: true });
    await writeFile(`${path}.part`, '', { mode: 0o640 });
  }

  async writeStaging(
    stageKey: string,
    src: Readable,
    maxBytes: number,
    signal?: AbortSignal,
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
      await pipeline(
        src,
        counter,
        createWriteStream(partPath, { flags: 'w', mode: 0o640 }),
        signal === undefined ? {} : { signal },
      );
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

  async lastStagedWrite(tenantId: string, versionId: string): Promise<Date | null> {
    const dir = join(
      this.root,
      'staging',
      safeKey(tenantId, UUID_ONLY),
      safeKey(versionId, UUID_ONLY),
    );
    let latest: Date | null = null;
    for (const name of await namesIn(dir)) {
      const at = await mtimeOf(join(dir, name));
      if (at !== null && (latest === null || at > latest)) latest = at;
    }
    return latest;
  }

  async removeStagedBefore(before: Date): Promise<number> {
    const root = join(this.root, 'staging');
    let removed = 0;
    const tenants = await namesIn(root);
    for (const tenant of tenants) {
      let versions: string[];
      try {
        versions = await namesIn(join(root, tenant));
      } catch (error) {
        this.skipped(tenant, error);
        continue;
      }
      for (const version of versions) {
        const dir = join(root, tenant, version);
        let names: string[];
        try {
          names = await namesIn(dir);
        } catch (error) {
          this.skipped(`${tenant}/${version}`, error);
          continue;
        }
        for (const name of names) {
          try {
            const path = join(dir, name);
            const at = await mtimeOf(path);
            if (at !== null && at < before) {
              await rm(path, { force: true });
              removed += 1;
            }
          } catch (error) {
            this.skipped(`${tenant}/${version}/${name}`, error);
          }
        }
        // Only an empty folder goes, and only one left alone as long as its files would be.
        try {
          const at = await mtimeOf(dir);
          if (at !== null && at < before) await rmdir(dir).catch(ignoreNotEmpty);
        } catch (error) {
          this.skipped(`${tenant}/${version}`, error);
        }
      }
    }
    return removed;
  }

  /** One staging entry the sweep could not handle: logged and left, so the rest is still cleaned. */
  private skipped(entry: string, error: unknown): void {
    this.logger.warn(`staging cleanup skipped ${entry}: ${errorCode(error)}`);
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

  async hasClean(key: string): Promise<boolean> {
    return exists(this.cleanPath(key));
  }

  async listCleanNames(tenantId: string): Promise<string[]> {
    return namesIn(inside(resolve(this.root, 'clean'), safeKey(tenantId, UUID_ONLY)));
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

function errorCode(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : String(error);
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}
