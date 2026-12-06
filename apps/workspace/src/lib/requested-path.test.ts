import { describe, expect, it } from 'vitest';

import { requestedPath } from './requested-path';

describe('requestedPath', () => {
  it.each([
    ['https://app.localhost/inbox/ee82db59?tab=history', '/inbox/ee82db59?tab=history'],
    ['https://app.localhost/inbox.rsc', '/inbox'],
    ['https://app.localhost/index.rsc', '/'],
    ['https://app.localhost/projects/7?_rsc=abc12', '/projects/7'],
    ['https://app.localhost/projects/7?tab=files&_rsc=abc12', '/projects/7?tab=files'],
    ['https://app.localhost/files/100%25?q=50%25', '/files/100%25?q=50%25'],
    ['https://app.localhost/x?_rscx=1', '/x?_rscx=1'],
  ])('forwards the page asked for without RSC parts (%s)', (input, expected) => {
    expect(requestedPath(new URL(input))).toBe(expected);
  });
});
