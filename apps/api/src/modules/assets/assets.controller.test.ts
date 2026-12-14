import { describe, expect, it, vi } from 'vitest';
import { AssetsController } from './assets.controller';
describe('assets controller', () => {
  it('passes parsed list filters to the service', async () => {
    const service = { list: vi.fn().mockResolvedValue({ items: [], total: 0 }) };
    const controller = new AssetsController(service as never);
    const response = { setHeader: vi.fn() };
    await expect(controller.list({ limit: '25' }, response as never)).resolves.toEqual([]);
    expect(service.list).toHaveBeenCalledWith(expect.objectContaining({ limit: 25 }));
    expect(response.setHeader).toHaveBeenCalled();
  });
  it('returns source search results through the service', async () => {
    const service = { searchSources: vi.fn().mockResolvedValue([]) };
    const controller = new AssetsController(service as never);
    await expect(controller.sources({ q: 'laptop' })).resolves.toEqual([]);
    expect(service.searchSources).toHaveBeenCalledWith({ q: 'laptop' });
  });
  it('routes audited exports through the POST export handler', async () => {
    const service = { export: vi.fn().mockResolvedValue([]) };
    const controller = new AssetsController(service as never);
    await expect(controller.export({ q: 'laptop' })).resolves.toEqual([]);
    expect(service.export).toHaveBeenCalledWith(
      expect.objectContaining({ q: 'laptop', limit: 25, offset: 0 }),
    );
  });
});
