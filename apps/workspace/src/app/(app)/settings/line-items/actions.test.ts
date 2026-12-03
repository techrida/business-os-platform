import { expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('../guard', () => ({ requireSection: vi.fn().mockResolvedValue({}) }));
const { call } = vi.hoisted(() => ({ call: vi.fn() }));
vi.mock('@/lib/api-procurement', () => ({ call, seg: encodeURIComponent }));
import { saveReference } from './actions';
it('sends the displayed version on catalog writes and addresses suggestions independently', async () => {
  for (const [table, op, method, path, body] of [
    ['titles', 'add', 'POST', 'sales-line-titles', { title: 'Cable' }],
    [
      'hs',
      'edit',
      'PATCH',
      'hs-codes/abc',
      { code: '8517', description: 'Equipment', expectedVersion: 3 },
    ],
    [
      'defaults',
      'edit',
      'PATCH',
      'sales-line-defaults/abc',
      { title: 'Cable', hsCode: null, unit: 'pcs', expectedVersion: 3 },
    ],
    ['units', 'edit', 'PATCH', 'units/abc', { code: 'pcs', expectedVersion: 3 }],
    ['units', 'delete', 'DELETE', 'units/abc', { expectedVersion: 3 }],
    ['suggestions', 'promote', 'POST', 'sales-line-suggestions/abc/add', {}],
    ['suggestions', 'clear', 'DELETE', 'sales-line-suggestions/abc', {}],
  ] as const) {
    const data = new FormData();
    for (const [k, v] of Object.entries({
      table,
      op,
      title: 'Cable',
      description: 'Equipment',
      unit: 'pcs',
      id: op === 'add' ? '' : '11111111-1111-4111-8111-111111111111',
      version: '3',
      code: table === 'hs' ? '8517' : 'pcs',
    }))
      data.set(k, v);
    await saveReference(data);
    expect(call).toHaveBeenLastCalledWith(
      {},
      '/v1/admin/' + path.replace('abc', '11111111-1111-4111-8111-111111111111'),
      expect.anything(),
      expect.objectContaining({ method, body: JSON.stringify(body) }),
    );
  }
});
