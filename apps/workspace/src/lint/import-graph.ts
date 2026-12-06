import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';

// The static import graph of the workspace source, read with regular expressions (no compiler): enough for the
// lint tests that ask which files a client file reaches and what it takes from a package.

export const SRC = join(__dirname, '..');

const EXTENSIONS = ['.ts', '.tsx', '/index.ts', '/index.tsx'];

const resolved = new Map<string, string | null>();

/** The file a local specifier (`@/x` or `./x`) names, or null for a package or a path that does not exist. */
export function resolveLocal(from: string, spec: string): string | null {
  let base: string;
  if (spec.startsWith('@/')) base = join(SRC, spec.slice(2));
  else if (spec.startsWith('.')) base = join(dirname(from), spec);
  else return null;
  // A walk over every client file asks for the same paths thousands of times; each check is a file-system call.
  const known = resolved.get(base);
  if (known !== undefined) return known;
  let file: string | null = null;
  if (existsSync(base) && statSync(base).isFile()) file = base;
  else file = EXTENSIONS.map((ext) => base + ext).find((path) => existsSync(path)) ?? null;
  resolved.set(base, file);
  return file;
}

export interface Import {
  spec: string;
  /** `import type`, or every named binding is `type`: erased at build time. */
  typeOnly: boolean;
  /** The imported value names (original names, not local aliases); `*` for a namespace or `default`. */
  valueNames: string[];
}

/** Static `import ... from 'x'` and `export ... from 'x'` statements. Side-effect imports and `import()` are not listed. */
export function importsOf(source: string): Import[] {
  const out: Import[] = [];
  // The clause holds no quote or semicolon, so a side-effect import (`import 'server-only';`) never swallows the next one.
  const re = /^(?:import|export)\s+(type\s+)?([^;'"]*?)\s*from\s*['"]([^'"]+)['"]/gm;
  for (const m of source.matchAll(re)) {
    const clause = (m[2] ?? '').trim();
    const typeOnly = m[1] !== undefined;
    const valueNames: string[] = [];
    if (!typeOnly) {
      const named = /\{([\s\S]*)\}/.exec(clause);
      const head = named === null ? clause : clause.slice(0, named.index).replace(/,\s*$/, '');
      if (head.startsWith('*')) valueNames.push('*');
      else if (head !== '') valueNames.push('default');
      for (const raw of (named?.[1] ?? '').split(',')) {
        const name = raw.trim();
        if (name === '' || name.startsWith('type ')) continue;
        valueNames.push(name.split(/\s+as\s+/)[0] ?? name);
      }
    }
    out.push({ spec: m[3] ?? '', typeOnly: typeOnly || valueNames.length === 0, valueNames });
  }
  return out;
}

/** Every non-test `.ts`/`.tsx` file under `dir`. */
export function sourceFiles(dir: string = SRC): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...sourceFiles(path));
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) && !name.endsWith('.d.ts')) {
      out.push(path);
    }
  }
  return out;
}

const texts = new Map<string, string>();

/** The file's text, read once per test run. */
export function read(file: string): string {
  let text = texts.get(file);
  if (text === undefined) {
    text = readFileSync(file, 'utf8');
    texts.set(file, text);
  }
  return text;
}

/** The path relative to the workspace `src/`, with forward slashes. */
export const rel = (file: string): string => file.slice(SRC.length + 1).replace(/\\/g, '/');
