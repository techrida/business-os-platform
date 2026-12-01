import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

/** Every fsync (by the path its handle was opened with) and rename, in call order. Passthrough otherwise. */
const fsEvents = vi.hoisted(() => [] as string[]);
/** fsync of a handle opened with this path fails with this errno code. */
const syncFailures = vi.hoisted(() => new Map<string, string>());
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    open: async (...args: Parameters<typeof actual.open>) => {
      const handle = await actual.open(...args);
      const sync = handle.sync.bind(handle);
      handle.sync = async () => {
        const code = syncFailures.get(String(args[0]));
        if (code) throw Object.assign(new Error(`${code}: fsync failed`), { code });
        await sync();
        fsEvents.push(`sync ${String(args[0])}`);
      };
      return handle;
    },
    rename: async (from: string, to: string) => {
      await actual.rename(from, to);
      fsEvents.push(`rename ${from} -> ${to}`);
    },
  };
});

import {
  DevDir,
  decodeJwtClaims,
  inspectToken,
  loadtestScope,
  parseEnv,
  renderEnv,
} from './outputs.js';

const jwt = (claims: unknown): string =>
  `${Buffer.from('{"alg":"RS256"}').toString('base64url')}.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.sig`;

describe('env files', () => {
  it('round-trips', () => {
    const values = { A: '1', B: 'two=2' };
    expect(parseEnv(renderEnv(values))).toEqual(values);
    expect(parseEnv(undefined)).toEqual({});
  });
});

describe('token inspection (R7)', () => {
  it('rejects opaque tokens', () => {
    expect(() => decodeJwtClaims('opaque-token-value')).toThrow(/not a JWT/);
  });

  it('reports claim keys, audience and the claim families U4 relies on', () => {
    const report = inspectToken(
      jwt({
        sub: 'u',
        aud: ['p1', 'c1'],
        'urn:zitadel:iam:org:project:roles': { sales: { o1: 'd' } },
        'urn:zitadel:iam:user:resourceowner:id': 'o1',
      }),
      'p1',
    );
    expect(report.audienceHasProject).toBe(true);
    expect(report.hasRoleClaim).toBe(true);
    expect(report.hasResourceOwnerClaim).toBe(true);
    expect(report.claimKeys).toContain('sub');
  });

  it('accepts a string aud and detects a missing project', () => {
    expect(inspectToken(jwt({ aud: 'p1' }), 'p1').audienceHasProject).toBe(true);
    expect(inspectToken(jwt({ aud: 'other' }), 'p1').audienceHasProject).toBe(false);
  });

  it('reports the token client as azp, else client_id, like the API verifier', () => {
    expect(inspectToken(jwt({ azp: 'a', client_id: 'c' }), 'p1').clientId).toBe('a');
    expect(inspectToken(jwt({ client_id: 'c' }), 'p1').clientId).toBe('c');
    expect(inspectToken(jwt({ sub: 'u' }), 'p1').clientId).toBeUndefined();
  });

  it('asks for the project audience, roles and resource owner', () => {
    const scope = loadtestScope('p1');
    expect(scope).toContain('urn:zitadel:iam:org:project:id:p1:aud');
    expect(scope).toContain('urn:zitadel:iam:org:projects:roles');
    expect(scope).toContain('urn:zitadel:iam:user:resourceowner');
  });
});

describe('DevDir bootstrap lock release', () => {
  let dir = '';
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it('keeps the run result when the lock was deleted by hand mid-run', async () => {
    dir = await mkdtemp(join(tmpdir(), 'bos-lock-'));
    const lock = join(dir, 'bootstrap-prod.lock');
    await new DevDir(dir).withBootstrapLock(async () => {
      await rm(lock);
    });
    expect(await readdir(dir)).toEqual([]);
  });

  it("keeps the run's own error when the lock was deleted by hand mid-run", async () => {
    dir = await mkdtemp(join(tmpdir(), 'bos-lock-'));
    const lock = join(dir, 'bootstrap-prod.lock');
    await expect(
      new DevDir(dir).withBootstrapLock(async () => {
        await rm(lock);
        throw new Error('the real failure');
      }),
    ).rejects.toThrow('the real failure');
  });

  it("leaves another run's lock in place", async () => {
    dir = await mkdtemp(join(tmpdir(), 'bos-lock-'));
    const lock = join(dir, 'bootstrap-prod.lock');
    await new DevDir(dir).withBootstrapLock(async () => {
      await rm(lock);
      await writeFile(lock, 'another run\n');
    });
    expect(await readFile(lock, 'utf8')).toBe('another run\n');
  });
});

describe('DevDir', () => {
  let dir: string | undefined;
  afterEach(async () => {
    syncFailures.clear();
    if (dir) await rm(dir, { recursive: true, force: true });
    dir = undefined;
  });

  it('writes once, reports unchanged on identical content, and locks the mode down', async () => {
    dir = await mkdtemp(join(tmpdir(), 'bos-dev-'));
    const files = new DevDir(dir);

    expect(await files.write('k6.env', 'A=1\n')).toBe(true);
    expect(await files.write('k6.env', 'A=1\n')).toBe(false);
    expect(await files.write('k6.env', 'A=2\n')).toBe(true);
    expect(await readFile(join(dir, 'k6.env'), 'utf8')).toBe('A=2\n');
    expect(await files.read('missing.env')).toBeUndefined();
    // Windows has no POSIX modes; the check matters on the Linux dev machine and in CI.
    if (process.platform !== 'win32') {
      expect((await stat(join(dir, 'k6.env'))).mode & 0o777).toBe(0o600);
    }
  });

  it('replaces a changed file by rename, so a crash mid-write never leaves it half written', async () => {
    dir = await mkdtemp(join(tmpdir(), 'bos-dev-'));
    const files = new DevDir(dir);
    await files.write('zitadel-api.env', 'A=1\n');
    const before = await stat(join(dir, 'zitadel-api.env'));
    await files.write('zitadel-api.env', 'A=2\n');
    const after = await stat(join(dir, 'zitadel-api.env'));
    expect(after.ino).not.toBe(before.ino);
    expect(after.mode & 0o777).toBe(0o600);
    expect(await readdir(dir)).toEqual(['zitadel-api.env']);
  });

  it('fsyncs the temp file before the rename and the directory after it, so the new file survives a power loss', async () => {
    dir = await mkdtemp(join(tmpdir(), 'bos-dev-'));
    const files = new DevDir(dir);
    fsEvents.length = 0;
    await files.write('zitadel-api.env', 'A=1\n');
    const temp = join(dir, `.zitadel-api.env.${process.pid}.tmp`);
    const target = join(dir, 'zitadel-api.env');
    const expected = [`sync ${temp}`, `rename ${temp} -> ${target}`];
    // Windows refuses to fsync a directory; Linux, where production runs, does not.
    if (process.platform !== 'win32') expected.push(`sync ${dir}`);
    expect(fsEvents).toEqual(expected);
    expect(await readFile(target, 'utf8')).toBe('A=1\n');
  });

  // Docker Desktop bind mounts can refuse to fsync a directory. By then the rename has happened and the new file is
  // whole, so only the fsync of the data before it decides whether the write succeeded.
  it('still reports a write when the directory fsync after the rename fails, but not when the file fsync does', async () => {
    dir = await mkdtemp(join(tmpdir(), 'bos-dev-'));
    const files = new DevDir(dir);
    syncFailures.set(dir, 'EIO');
    expect(await files.write('zitadel-api.env', 'A=1\n')).toBe(true);
    expect(await readFile(join(dir, 'zitadel-api.env'), 'utf8')).toBe('A=1\n');

    syncFailures.clear();
    syncFailures.set(join(dir, `.zitadel-api.env.${process.pid}.tmp`), 'EIO');
    await expect(files.write('zitadel-api.env', 'A=2\n')).rejects.toThrow(/EIO/);
    expect(await readFile(join(dir, 'zitadel-api.env'), 'utf8')).toBe('A=1\n');
    expect(await readdir(dir)).toEqual(['zitadel-api.env']);
  });
});
