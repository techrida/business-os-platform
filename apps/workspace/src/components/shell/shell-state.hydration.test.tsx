// @vitest-environment jsdom
import { Writable } from 'node:stream';

import { act, Suspense, use } from 'react';
import { hydrateRoot, type Root } from 'react-dom/client';
import { renderToPipeableStream } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({ usePathname: () => '/payments/new' }));

import { ShellNavSearch } from './shell-nav';
import { CollapseToggle, ShellFrame, ShellMain } from './shell-state';

const pageStillStreaming = new Promise<never>(() => {});

function StreamingPage() {
  use(pageStillStreaming);
  return null;
}

function Shell() {
  return (
    <ShellFrame>
      <CollapseToggle />
      <ShellNavSearch />
      <ShellMain>
        <main>
          <Suspense fallback={<p>Loading</p>}>
            <StreamingPage />
          </Suspense>
        </main>
      </ShellMain>
    </ShellFrame>
  );
}

/** The direct-load HTML with the shell ready and the page boundary still streaming. */
async function serverShell(): Promise<string> {
  let html = '';
  const sink = new Writable({
    write(chunk: Buffer, _encoding, done) {
      html += chunk.toString();
      done();
    },
  });
  await new Promise<void>((resolve, reject) => {
    const stream = renderToPipeableStream(<Shell />, {
      onShellReady() {
        stream.pipe(sink);
        setTimeout(() => {
          stream.abort();
          resolve();
        }, 0);
      },
      onShellError: reject,
      onError: () => undefined,
    });
  });
  return html;
}

function typeInto(input: HTMLInputElement, value: string) {
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  setValue?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

let container: HTMLDivElement;
let root: Root | undefined;

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  Object.defineProperty(document, 'readyState', { configurable: true, get: () => 'loading' });
  container = document.createElement('div');
  document.body.append(container);
});

afterEach(async () => {
  await act(() => Promise.resolve(root?.unmount()));
  root = undefined;
  container.remove();
  Reflect.deleteProperty(document, 'readyState');
  vi.unstubAllGlobals();
});

it('typing in the menu search while the page streams keeps the server HTML', async () => {
  const html = await serverShell();
  expect(html).toContain('<template id="B:0"></template>');
  container.innerHTML = html;

  act(() => {
    root = hydrateRoot(container, <Shell />, { onRecoverableError: () => undefined });
  });
  const search = container.querySelector<HTMLInputElement>('input[aria-label="Search menu"]')!;
  await act(() => {
    typeInto(search, 'In');
    return Promise.resolve();
  });
  const collapse = container.querySelector<HTMLButtonElement>(
    'button[aria-label="Collapse sidebar"]',
  )!;
  await act(() => {
    collapse.click();
    return Promise.resolve();
  });

  expect(container.querySelector('[data-shell-collapsed="true"]')).not.toBeNull();
  expect(container.querySelector('template#B\\:0')).not.toBeNull();
});
