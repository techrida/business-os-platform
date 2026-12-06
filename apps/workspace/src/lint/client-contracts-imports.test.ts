import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { importsOf, read, rel, resolveLocal, sourceFiles, SRC } from './import-graph';

// The signed-in shell loads on every page. The root of @bos/contracts is a large bundle of zod schemas, so a
// client file that takes a value from it drags all of it into every route. Shell code takes constants and pure
// helpers from `@bos/contracts/constants` instead; a type-only import from the root is erased and is fine.

const SHELL = join(SRC, 'components', 'shell');

function shellRoots(): string[] {
  return readdirSync(SHELL)
    .filter((n) => /\.tsx?$/.test(n) && !/\.test\.tsx?$/.test(n))
    .map((n) => join(SHELL, n));
}

/** Every non-test file the shell reaches, with the files that import the contracts root for a value. */
function offenders(): { file: string; spec: string }[] {
  const seen = new Set<string>();
  const bad: { file: string; spec: string }[] = [];
  const queue = shellRoots();
  while (queue.length > 0) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    for (const imp of importsOf(read(file))) {
      if (imp.spec === '@bos/contracts' && !imp.typeOnly) bad.push({ file, spec: imp.spec });
      const next = resolveLocal(file, imp.spec);
      if (next !== null && /\.tsx?$/.test(next) && !/\.test\.tsx?$/.test(next)) queue.push(next);
    }
  }
  return bad.map((b) => ({ ...b, file: rel(b.file) }));
}

describe('shell imports of @bos/contracts', () => {
  it('walks the shell and the files it reaches', () => {
    expect(shellRoots().length).toBeGreaterThan(5);
  });

  it('takes no value from the contracts root', () => {
    expect(offenders()).toEqual([]);
  });

  it('classifies type-only and value imports', () => {
    expect(importsOf("import type { A } from '@bos/contracts';")[0]?.typeOnly).toBe(true);
    expect(importsOf("import { type A, type B } from '@bos/contracts';")[0]?.typeOnly).toBe(true);
    expect(importsOf("import { a, type B } from '@bos/contracts';")[0]?.typeOnly).toBe(false);
  });
});

// Every client file, not just the shell: a file whose root value imports are all names the constants entry also
// exports should import them from there. A file that also needs a schema or a helper that stays in the root keeps its
// root import; moving that name later makes the file an offender here by itself, with no list to keep.

const CONSTANTS: ReadonlySet<string> = new Set(
  Object.keys(await import('@bos/contracts/constants')),
);

/** True when the source takes at least one value from the contracts root and every such value is in `constants`. */
function onlyConstantsFromRoot(source: string, constants: ReadonlySet<string>): boolean {
  const names = importsOf(source)
    .filter((imp) => imp.spec === '@bos/contracts' && !imp.typeOnly)
    .flatMap((imp) => imp.valueNames);
  return names.length > 0 && names.every((name) => constants.has(name));
}

const firstStatement = (source: string): string =>
  source.replace(/^(?:\s+|\/\/[^\n]*\n|\/\*[\s\S]*?\*\/)*/, '');
const isClientRoot = (source: string): boolean =>
  /^['"]use client['"]/.test(firstStatement(source));
const isServerFile = (source: string): boolean =>
  /^['"]use server['"]/.test(firstStatement(source)) || /^import ['"]server-only['"]/m.test(source);

/** Every file reachable from a `'use client'` file by static imports, stopping at server files. */
function clientFiles(): string[] {
  const seen = new Set<string>();
  const queue = sourceFiles().filter((file) => isClientRoot(read(file)));
  while (queue.length > 0) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    const source = read(file);
    if (isServerFile(source)) continue;
    seen.add(file);
    for (const imp of importsOf(source)) {
      const next = resolveLocal(file, imp.spec);
      if (next !== null && /\.tsx?$/.test(next) && !/\.test\.tsx?$/.test(next)) queue.push(next);
    }
  }
  return [...seen];
}

describe('client imports of @bos/contracts', () => {
  it('no client file imports from the root only names the constants entry exports', () => {
    const files = clientFiles();
    expect(files.length).toBeGreaterThan(100);
    const bad = files
      .filter((file) => onlyConstantsFromRoot(read(file), CONSTANTS))
      .map(rel)
      .sort();
    expect(bad).toEqual([]);
  });

  it('a file that also imports a schema is not an offender', () => {
    const constants = new Set(['LEAD_STAGES']);
    expect(
      onlyConstantsFromRoot(
        "import { LEAD_STAGES, LeadDtoSchema } from '@bos/contracts';",
        constants,
      ),
    ).toBe(false);
    expect(onlyConstantsFromRoot("import { LEAD_STAGES } from '@bos/contracts';", constants)).toBe(
      true,
    );
  });

  it('type-only root imports are ignored', () => {
    const constants = new Set(['LEAD_STAGES']);
    expect(onlyConstantsFromRoot("import type { LeadDto } from '@bos/contracts';", constants)).toBe(
      false,
    );
    expect(onlyConstantsFromRoot("import { type LeadDto } from '@bos/contracts';", constants)).toBe(
      false,
    );
    expect(
      onlyConstantsFromRoot(
        "import { LEAD_STAGES, type LeadDto } from '@bos/contracts';",
        constants,
      ),
    ).toBe(true);
  });
});
