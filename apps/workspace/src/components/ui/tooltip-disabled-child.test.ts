import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { expect, it } from 'vitest';

// A native `disabled` element gets no pointer or focus events, so a Tooltip around it can never show.
// Each allowed file was checked: the button is natively disabled only while a request runs or while the
// editor is read-only, and its tooltip is its name, not a reason.
const ALLOWED = new Set([
  'app/(app)/projects/[id]/_components/plan-editor.tsx',
  'components/pm/pm-document-upload.tsx',
  'components/ui/rich-text-editor.tsx',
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

/** The first JSX opening tag inside each `<Tooltip ...>...</Tooltip>` block. */
function wrappedTags(source: string): string[] {
  const tags: string[] = [];
  const block = /<Tooltip\b[^>]*>([\s\S]*?)<\/Tooltip>/g;
  for (const match of source.matchAll(block)) {
    const first = /<[A-Za-z][\w.]*(?:\s(?:[^>{]|\{[^}]*\})*)?\/?>/.exec(match[1]!);
    if (first) tags.push(first[0]);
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
