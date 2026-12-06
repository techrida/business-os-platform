import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { importsOf, read, rel, resolveLocal, sourceFiles, SRC } from './import-graph';

// tiptap is the largest client library. The rich text editor wrapper loads it with `import()` when a field mounts,
// so it must never be reachable through a static import: one static path would put it back in first-load JavaScript.

const CORE = 'components/ui/rich-text-editor-core.tsx';

describe('the rich text editor chunk', () => {
  it('tiptap is reachable only through the editor chunk', () => {
    const files = sourceFiles();
    expect(files.length).toBeGreaterThan(100);

    const staticToCore = files.filter((file) =>
      importsOf(read(file)).some((imp) => {
        // Only a specifier ending in the core's name can resolve to it; skipping the rest saves file-system calls.
        if (!/rich-text-editor-core(\.tsx)?$/.test(imp.spec)) return false;
        const target = resolveLocal(file, imp.spec);
        return target !== null && rel(target) === CORE;
      }),
    );
    expect(staticToCore.map(rel)).toEqual([]);

    const tiptapImporters = files.filter((file) =>
      importsOf(read(file)).some((imp) => imp.spec.startsWith('@tiptap/')),
    );
    expect(tiptapImporters.map(rel)).toEqual([CORE]);

    const wrapper = read(join(SRC, 'components', 'ui', 'rich-text-editor.tsx'));
    expect(wrapper).toContain("import('./rich-text-editor-core')");
  });
});
