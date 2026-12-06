import { describe, expect, it } from 'vitest';

import manifest from './manifest';

describe('manifest', () => {
  it('M1 the staff manifest names the app, opens on / and lists 192, 512 and a maskable icon', () => {
    const result = manifest();
    expect(result).toMatchObject({
      name: 'Business OS',
      start_url: '/',
      scope: '/',
      display: 'standalone',
      theme_color: '#2563eb',
    });
    expect(result.icons).toEqual([
      { src: '/icons/192', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/icons/512', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: '/icons/512', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ]);
  });
});
