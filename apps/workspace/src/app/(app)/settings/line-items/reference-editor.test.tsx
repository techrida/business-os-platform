// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { click, fill, mountForm } from '@/test/form-interactions';
import { ReferenceEditor } from './reference-editor';
import { saveReference } from './actions';
vi.mock('./actions', () => ({ saveReference: vi.fn() }));
let mounted: Awaited<ReturnType<typeof mountForm>>;
async function openEditor() {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const row = { id: 'title', title: 'Switch', version: 1, createdAt: '2026-01-01' };
  mounted = await mountForm(<ReferenceEditor mode="optional" version={1} catalog={{
    hs: [], units: [], defaults: [], titles: [row], suggestions: [{ ...row, unit: 'pcs', hsCode: null }],
  }} />);
}
const button = (label: string) => [...document.querySelectorAll('button')].find(b => b.textContent === label)!;
afterEach(async () => { await mounted?.unmount(); vi.unstubAllGlobals(); vi.clearAllMocks(); });
it('asks before clearing the named suggestion', async () => {
  await openEditor();
  await click(button('Clear'));
  expect(document.querySelector('[role="alertdialog"],[role="dialog"]')?.textContent).toContain('Clear Switch?');
  expect(saveReference).not.toHaveBeenCalled();
});
