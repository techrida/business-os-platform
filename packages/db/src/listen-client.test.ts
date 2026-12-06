import { describe, expect, it } from 'vitest';

import { createListenClient } from './listen-client.js';

// R-88: the LISTEN client is the only raw connection outside this package, so it must not be able to run a query.
// Nothing here connects: the port is closed, and every refusal happens before any connection is opened.
const UNREACHABLE = 'postgres://nobody:secret@127.0.0.1:1/none';

describe('createListenClient', () => {
  it('exposes LISTEN, UNLISTEN, events and end, and no query method', () => {
    const client = createListenClient(UNREACHABLE);
    expect(Object.keys(client).sort()).toEqual(
      ['connect', 'end', 'listen', 'on', 'unlisten'].sort(),
    );
    expect('query' in client).toBe(false);
  });

  it('refuses a channel that is not a plain identifier, so a channel cannot carry SQL', async () => {
    const client = createListenClient(UNREACHABLE);
    await expect(client.listen('bos_badge; select 1')).rejects.toThrow('plain identifier');
    await expect(client.listen('Bos_Badge')).rejects.toThrow('plain identifier');
    await expect(client.unlisten('x"; drop table app.notifications; --')).rejects.toThrow(
      'plain identifier',
    );
  });
});
