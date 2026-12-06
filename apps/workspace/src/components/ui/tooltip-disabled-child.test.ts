import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { expect, it } from 'vitest';

// A native `disabled` element gets no pointer or focus events, so a Tooltip around it can never show.
// Each allowed file was checked: the button is natively disabled only while a request runs or while the
// editor is read-only, and its tooltip is its name, not a reason.
const ALLOWED = new Set([
  'app/(app)/projects/[id]/_components/plan-editor.tsx',
  'components/pm/pm-document-upload.tsx',
  // The toolbar moved here from rich-text-editor.tsx when the editor became its own chunk (X-C24).
  'components/ui/rich-text-editor-core.tsx',
]);

const ROOT = join(__dirname, '..', '..');

function sourceFiles(dir: string): string[] {
  const files: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) files.push(...sourceFiles(path));
    else if (name.endsWith('.tsx') && !/\.test\.tsx$/.test(name)) files.push(path);
  }
  return files;
}

/**
 * The end (index after `>`) of the JSX opening tag that starts at `start`. A `>` inside `{...}` (an arrow, a
 * comparison) or inside a quoted attribute value does not end the tag. Linear, so no file can make it slow.
 */
function tagEnd(source: string, start: number): number {
  let depth = 0;
  let quote: string | null = null;
  for (let i = start + 1; i < source.length; i++) {
    const c = source[i];
    if (quote) {
      if (c === quote && source[i - 1] !== '\\') quote = null;
    } else if (c === '"' || c === "'" || c === '`') {
      quote = c;
    } else if (c === '{') {
      depth++;
    } else if (c === '}') {
      depth--;
    } else if (c === '>' && depth === 0) {
      return i + 1;
    }
  }
  return source.length;
}

/** The first JSX opening tag inside each `<Tooltip ...>` (one that is not self-closing). */
function wrappedTags(source: string): string[] {
  const tags: string[] = [];
  for (const match of source.matchAll(/<Tooltip[\s>]/g)) {
    const openEnd = tagEnd(source, match.index);
    if (source[openEnd - 2] === '/') continue;
    const child = /<[A-Za-z]/g;
    child.lastIndex = openEnd;
    const first = child.exec(source);
    if (first) tags.push(source.slice(first.index, tagEnd(source, first.index)));
  }
  return tags;
}

// The attribute name only: preceded by whitespace, so `aria-disabled` and `aria-disabled={disabled}` do not count.
const NATIVE_DISABLED = /(?<=\s)disabled(?=[=\s/>]|$)/;

it('no Tooltip wraps a natively disabled element outside the allowed list', () => {
  const offenders = sourceFiles(ROOT)
    .map((path) => relative(ROOT, path).split(sep).join('/'))
    .filter((file) => !ALLOWED.has(file))
    .filter((file) =>
      wrappedTags(readFileSync(join(ROOT, file), 'utf8')).some((tag) => NATIVE_DISABLED.test(tag)),
    );
  expect(
    offenders,
    offenders
      .map(
        (file) =>
          `${file}: a Tooltip wraps a natively disabled element, so its text can never show. Use <Button disabledReason=...> instead.`,
      )
      .join('\n'),
  ).toEqual([]);
});
