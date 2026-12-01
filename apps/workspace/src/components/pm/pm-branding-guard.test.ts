import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { expect, it } from 'vitest';

const src = fileURLToPath(new URL('../../', import.meta.url));
const components = join(src, 'components/pm');
const brand = ['pl', 'ane'].join('');
const forbidden = new RegExp(`\\b${brand}\\b|${brand}\\.so`, 'i');

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.(?:tsx?|css)$/.test(path) && !/\.(?:spec|test)\.[^.]+$/.test(path) ? [path] : [];
  });
}

it('keeps project management source and copy free of external product branding', () => {
  const files = [
    ...sources(components),
    ...sources(join(src, 'app/(app)/projects')),
    ...sources(join(src, 'app/api/pm')),
    join(src, 'lib/api-pm.ts'),
  ];
  const violations = files.flatMap((file) =>
    readFileSync(file, 'utf8')
      .split('\n')
      .flatMap((line, index) =>
        forbidden.test(line) ? [`${relative(src, file)}:${index + 1}`] : [],
      ),
  );
  expect(violations).toEqual([]);
});

it('keeps native title attributes off project management controls', () => {
  const violations: string[] = [];
  for (const file of sources(components).filter((path) => path.endsWith('.tsx'))) {
    const source = ts.createSourceFile(
      file,
      readFileSync(file, 'utf8'),
      ts.ScriptTarget.Latest,
      true,
    );
    function visit(node: ts.Node) {
      if (
        (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) &&
        ts.isIdentifier(node.tagName) &&
        /^[a-z]/.test(node.tagName.text)
      ) {
        for (const prop of node.attributes.properties) {
          if (ts.isJsxAttribute(prop) && prop.name.getText(source) === 'title') {
            const { line } = source.getLineAndCharacterOfPosition(prop.getStart(source));
            violations.push(`${relative(src, file)}:${line + 1}`);
          }
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
  }
  expect(violations).toEqual([]);
});

it('keeps internal decision, phase and story tags out of project management screens', () => {
  const internalTag = /\bD15\b|\bD-P5-\d+\b|\bP5-U\d+\b|\bUS-2\d\d\b|\bPhase\s+5\b/i;
  const screens = [...sources(components), ...sources(join(src, 'app/(app)/projects'))].filter(
    (path) => path.endsWith('.tsx'),
  );
  expect(
    screens
      .filter((path) => internalTag.test(readFileSync(path, 'utf8')))
      .map((path) => relative(src, path)),
  ).toEqual([]);
});
