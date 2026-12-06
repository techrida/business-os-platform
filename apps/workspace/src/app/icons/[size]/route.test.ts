import { describe, expect, it } from 'vitest';

import { GET } from './route';

describe('/icons/[size]', () => {
  it.each(['64', 'abc', '193'])('I1 an icon size that is not offered is 404: %s', async (size) => {
    const res = await GET(new Request('https://app.localhost/icons/x'), {
      params: Promise.resolve({ size }),
    });
    expect(res.status).toBe(404);
  });
});
