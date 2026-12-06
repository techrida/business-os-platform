import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

import { describe, expect, it, vi } from 'vitest';

const ORIGIN = 'https://app.localhost/';
const WORKER_FILES = [
  ['workspace', '../../public/sw.js'],
  ['portal', '../../../portal/public/sw.js'],
] as const;

const OFFLINE_HTML =
  '<html><head><link rel="stylesheet" href="/_next/static/css/a1.css"></head><body><script src="/_next/static/chunks/b2.js"></script><script>self.__next_f.push([1,"\\"/_next/static/chunks/c3.js\\""])</script></body></html>';

function offlineFixture(): Response {
  return new Response(OFFLINE_HTML, { status: 200, headers: { 'content-type': 'text/html' } });
}

interface FakeRequest {
  method: string;
  mode: string;
  url: string;
}

interface FakeEvent {
  request?: FakeRequest;
  respondWith: ReturnType<typeof vi.fn>;
  waitUntil: ReturnType<typeof vi.fn>;
}

function absolute(key: string | { url: string }): string {
  return typeof key === 'string' ? new URL(key, ORIGIN).href : key.url;
}

function loadWorker(file: string) {
  const source = readFileSync(fileURLToPath(new URL(file, import.meta.url)), 'utf8');
  const handlers = new Map<string, (event: unknown) => void>();
  const self = {
    location: new URL(ORIGIN),
    addEventListener: (type: string, fn: (event: unknown) => void) => handlers.set(type, fn),
    skipWaiting: vi.fn(() => Promise.resolve()),
    clients: { claim: vi.fn(() => Promise.resolve()) },
  };
  const stores = new Map<string, Map<string, Response>>();
  const fetch = vi.fn<(input: string | { url: string }, init?: unknown) => Promise<Response>>();
  const caches = {
    open(name: string) {
      let store = stores.get(name);
      if (store === undefined) {
        store = new Map();
        stores.set(name, store);
      }
      const inner = store;
      return Promise.resolve({
        put(key: string | { url: string }, res: Response) {
          inner.set(absolute(key), res);
          return Promise.resolve();
        },
        match(key: string | { url: string }) {
          return Promise.resolve(inner.get(absolute(key)));
        },
        async addAll(urls: string[]) {
          for (const url of urls) inner.set(absolute(url), await fetch(url));
        },
        keys() {
          return Promise.resolve([...inner.keys()].map((url) => ({ url })));
        },
      });
    },
    keys() {
      return Promise.resolve([...stores.keys()]);
    },
    delete(name: string) {
      return Promise.resolve(stores.delete(name));
    },
  };
  vm.runInNewContext(source, { self, caches, fetch, URL, Response, Set, Promise, Error });
  function fire(type: string, request?: FakeRequest): FakeEvent {
    const event: FakeEvent = {
      respondWith: vi.fn(),
      waitUntil: vi.fn(),
      ...(request === undefined ? {} : { request }),
    };
    const handler = handlers.get(type);
    if (handler === undefined) throw new Error(`no ${type} listener`);
    handler(event);
    return event;
  }
  async function install(): Promise<void> {
    fetch.mockImplementation((input) =>
      Promise.resolve(
        absolute(input) === `${ORIGIN}offline` ? offlineFixture() : new Response('x'),
      ),
    );
    const event = fire('install');
    await event.waitUntil.mock.calls[0]?.[0];
  }
  function stored(name: string): string[] {
    return [...(stores.get(name)?.keys() ?? [])];
  }
  return { self, stores, fetch, fire, install, stored };
}

describe.each(WORKER_FILES)('service worker (%s)', (_app, file) => {
  it('S1 install stores the offline page and exactly the files it names', async () => {
    const worker = loadWorker(file);
    await worker.install();
    expect(worker.stored('bos-shell-v1').sort()).toEqual(
      [
        'https://app.localhost/offline',
        'https://app.localhost/_next/static/css/a1.css',
        'https://app.localhost/_next/static/chunks/b2.js',
        'https://app.localhost/_next/static/chunks/c3.js',
      ].sort(),
    );
    expect(worker.self.skipWaiting).toHaveBeenCalledTimes(1);
  });

  it('S2 install fails when the offline page does not load', async () => {
    const worker = loadWorker(file);
    worker.fetch.mockImplementation(() => Promise.resolve(new Response('boom', { status: 500 })));
    const event = worker.fire('install');
    await expect(event.waitUntil.mock.calls[0]?.[0]).rejects.toThrow();
  });

  it('S3 activate drops old shells only and takes control', async () => {
    const worker = loadWorker(file);
    for (const name of ['bos-shell-v0', 'bos-shell-v1', 'other-cache']) {
      worker.stores.set(name, new Map());
    }
    const event = worker.fire('activate');
    await event.waitUntil.mock.calls[0]?.[0];
    expect([...worker.stores.keys()]).toEqual(['bos-shell-v1', 'other-cache']);
    expect(worker.self.clients.claim).toHaveBeenCalledTimes(1);
  });

  it('S4 an online navigation is passed through and nothing is stored', async () => {
    const worker = loadWorker(file);
    await worker.install();
    const before = worker.stored('bos-shell-v1');
    const page = new Response('page', { status: 200 });
    worker.fetch.mockResolvedValue(page);
    const event = worker.fire('fetch', {
      method: 'GET',
      mode: 'navigate',
      url: 'https://app.localhost/inbox',
    });
    expect(await event.respondWith.mock.calls[0]?.[0]).toBe(page);
    expect(worker.stored('bos-shell-v1')).toEqual(before);
    expect([...worker.stores.keys()]).toEqual(['bos-shell-v1']);
  });

  it('S5 an offline navigation gets the offline page', async () => {
    const worker = loadWorker(file);
    await worker.install();
    worker.fetch.mockRejectedValue(new TypeError('Failed to fetch'));
    const event = worker.fire('fetch', {
      method: 'GET',
      mode: 'navigate',
      url: 'https://app.localhost/memos',
    });
    const response = (await event.respondWith.mock.calls[0]?.[0]) as Response;
    expect(await response.text()).toBe(OFFLINE_HTML);
  });

  it.each<FakeRequest>([
    { method: 'GET', mode: 'cors', url: 'https://app.localhost/api/notifications' },
    { method: 'GET', mode: 'cors', url: 'https://app.localhost/inbox?_rsc=1' },
    { method: 'POST', mode: 'navigate', url: 'https://app.localhost/auth/logout' },
    { method: 'GET', mode: 'navigate', url: 'https://auth.localhost/ui/login' },
    { method: 'GET', mode: 'no-cors', url: 'https://app.localhost/icons/192' },
  ])(
    'S6 API calls, posts and other sites are never answered by the worker: $method $url',
    (request) => {
      const worker = loadWorker(file);
      const event = worker.fire('fetch', request);
      expect(event.respondWith).not.toHaveBeenCalled();
      expect(worker.fetch).not.toHaveBeenCalled();
    },
  );

  it('S7 a stored static file is served from the store, another one from the network and not stored', async () => {
    const worker = loadWorker(file);
    await worker.install();
    worker.fetch.mockClear();
    const hit = worker.fire('fetch', {
      method: 'GET',
      mode: 'no-cors',
      url: 'https://app.localhost/_next/static/css/a1.css',
    });
    const served = (await hit.respondWith.mock.calls[0]?.[0]) as Response;
    expect(await served.text()).toBe('x');
    expect(worker.fetch).not.toHaveBeenCalled();

    const fresh = new Response('new');
    worker.fetch.mockResolvedValue(fresh);
    const miss = worker.fire('fetch', {
      method: 'GET',
      mode: 'no-cors',
      url: 'https://app.localhost/_next/static/chunks/new.js',
    });
    expect(await miss.respondWith.mock.calls[0]?.[0]).toBe(fresh);
    expect(worker.fetch).toHaveBeenCalledTimes(1);
    expect(worker.stored('bos-shell-v1')).toHaveLength(4);
  });
});

it('S8 both apps ship the same worker', () => {
  const [workspace, portal] = WORKER_FILES.map(([, file]) =>
    readFileSync(fileURLToPath(new URL(file, import.meta.url)), 'utf8'),
  );
  expect(portal).toBe(workspace);
});
