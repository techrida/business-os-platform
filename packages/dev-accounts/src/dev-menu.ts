// Dev menu: a floating developer/QA widget. Vanilla DOM inside a Shadow DOM host so the app's
// CSS cannot reach it and it cannot reach the app's CSS. Identity inspection uses the real
// app session; Accounts uses the privileged local development login client. Loaded from src/instrumentation-client.ts behind a development-only
// guard, so it is absent from production builds.
import {
  formatDevMenuRole,
  formatWhoami,
  groupDevMenuAccounts,
  parseState,
  serializeState,
  type DevMenuAccount,
  type DevMenuState,
} from '@bos/dev-accounts/dev-menu-state';

const STORAGE_KEY = 'bos.dev.menu';
const WHOAMI_URL = '/dev/api/whoami';
const DISPOSE_KEY = Symbol.for('bos.dev.menu.dispose');
// An open modal (Radix dialogs carry role=dialog and data-state=open; a native <dialog> has [open]).
// The chip floats above the page, so it would sit on the dialog's own buttons.
const MODAL_SELECTOR =
  '[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"], dialog[open]';

const STYLES = `
:host {
  all: initial;
  --ease-out: cubic-bezier(0.23, 1, 0.32, 1);
}
[hidden] { display: none !important; }
* { box-sizing: border-box; }
.root {
  position: fixed;
  left: 12px;
  bottom: 84px;
  z-index: 2147483000;
  font: 12px/16px system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif;
  color: #f3f4f6;
  -webkit-font-smoothing: antialiased;
}
/* Beside the app's sidebar, never over it: at 12px from the left the chip covered the rail's
   Settings link on a tablet. The shell's sizes are custom properties, which reach the shadow root
   by inheritance (all: initial leaves them alone). Below 768px the sidebar is a drawer. */
@media (min-width: 768px) {
  .root { left: calc(var(--bos-rail-width, 108px) + 12px); }
}
@media (min-width: 1024px) {
  .root { left: calc(var(--bos-sidebar-width, 220px) + 12px); }
}
button {
  position: relative;
  margin: 0;
  padding: 0;
  border: 0;
  background: none;
  color: inherit;
  font: inherit;
  cursor: pointer;
  min-width: 40px;
  min-height: 40px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
button:focus-visible { outline: none; }
button:focus-visible .face,
button.acct-btn:focus-visible { outline: 2px solid #93c5fd; outline-offset: 2px; }
.face {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 28px;
  padding: 0 12px;
  border-radius: 999px;
  background: #111827;
  border: 1px solid rgba(255, 255, 255, 0.14);
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.35), inset 0 1px 0 rgba(255, 255, 255, 0.08);
  font-weight: 600;
  transition: transform 140ms var(--ease-out), background-color 140ms ease, border-color 140ms ease;
}
button:active .face { transform: scale(0.97); }
.pill { margin-left: -4px; }
.dot {
  position: absolute;
  left: -15px;
  bottom: -15px;
}
.dot .face {
  min-height: 10px;
  width: 10px;
  min-width: 10px;
  padding: 0;
  border: 0;
  box-shadow: none;
  background: #6b7280;
}
.panel {
  position: absolute;
  left: 0;
  bottom: calc(100% + 6px);
  width: min(344px, calc(100vw - 24px));
  max-height: min(72vh, 560px);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border-radius: 12px;
  background: #0f172a;
  border: 1px solid rgba(255, 255, 255, 0.11);
  box-shadow:
    0 0 0 1px rgba(0, 0, 0, 0.5),
    0 16px 36px rgba(0, 0, 0, 0.52),
    0 4px 10px rgba(0, 0, 0, 0.32),
    inset 0 1px 0 rgba(255, 255, 255, 0.07);
  transform-origin: bottom left;
  opacity: 0;
  transform: translateY(6px) scale(0.96);
  visibility: hidden;
  pointer-events: none;
  transition:
    opacity 180ms var(--ease-out),
    transform 180ms var(--ease-out),
    visibility 0s linear 180ms;
}
.panel.open {
  opacity: 1;
  transform: none;
  visibility: visible;
  pointer-events: auto;
  transition-delay: 0s;
}
.panel-top {
  flex: 0 0 auto;
  padding: 10px 12px 8px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
  background: rgba(15, 23, 42, 0.96);
}
.panel-body {
  flex: 1 1 auto;
  overflow-y: auto;
  padding: 10px 12px 12px;
  scrollbar-width: thin;
  scrollbar-color: rgba(148, 163, 184, 0.35) transparent;
}
.head, .section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.title {
  font-size: 13px;
  line-height: 18px;
  font-weight: 600;
  letter-spacing: -0.01em;
  margin: 0;
  color: #f8fafc;
}
.section { margin-top: 10px; padding-top: 10px; border-top: 1px solid rgba(255, 255, 255, 0.08); }
.section:first-child { margin-top: 0; padding-top: 0; border-top: 0; }
.section-title {
  margin: 0;
  font-size: 10.5px;
  font-weight: 600;
  color: #94a3b8;
  text-transform: uppercase;
  letter-spacing: 0.055em;
}
.count {
  font-size: 10px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  color: #cbd5e1;
  background: rgba(255, 255, 255, 0.07);
  border: 1px solid rgba(255, 255, 255, 0.08);
  border-radius: 999px;
  padding: 1px 6px;
  line-height: 14px;
}
.action .face {
  min-height: 24px;
  padding: 0 8px;
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.06);
  border: 1px solid rgba(255, 255, 255, 0.1);
  box-shadow: none;
  font-size: 11px;
  font-weight: 500;
  color: #e2e8f0;
}
.action::after { content: ''; position: absolute; inset: -8px -4px; }
.rows { margin: 6px 0 0; display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px 10px; }
.row { display: grid; gap: 1px; min-width: 0; }
.row dt { margin: 0; font-size: 10px; color: #94a3b8; }
.row dd {
  margin: 0;
  font-size: 11px;
  color: #e2e8f0;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  overflow-wrap: anywhere;
}
.search-wrap { margin-top: 8px; }
.search {
  width: 100%;
  height: 30px;
  padding: 0 10px;
  border-radius: 7px;
  border: 1px solid rgba(255, 255, 255, 0.12);
  background: rgba(2, 6, 23, 0.55);
  color: #f8fafc;
  font: 12px/16px inherit;
  outline: none;
}
.search::placeholder { color: #64748b; }
.search:focus { border-color: #60a5fa; box-shadow: 0 0 0 2px rgba(96, 165, 250, 0.25); }
.groups { margin-top: 8px; display: flex; flex-direction: column; gap: 10px; }
.group { display: flex; flex-direction: column; gap: 5px; }
.group-head { display: flex; align-items: center; justify-content: space-between; gap: 6px; padding: 0 2px; }
.group-title {
  margin: 0;
  font-size: 10px;
  font-weight: 600;
  color: #94a3b8;
  text-transform: uppercase;
  letter-spacing: 0.055em;
}
.group-list { display: grid; gap: 4px; }
.group-list form { margin: 0; display: flex; }
.acct-btn {
  width: 100%;
  min-height: 44px;
  padding: 6px 9px;
  border-radius: 8px;
  display: flex;
  flex-direction: column;
  align-items: stretch;
  justify-content: center;
  gap: 2px;
  text-align: left;
  background: rgba(255, 255, 255, 0.035);
  border: 1px solid rgba(255, 255, 255, 0.08);
  transition: transform 140ms var(--ease-out), background-color 140ms ease, border-color 140ms ease;
}
.acct-btn:active { transform: scale(0.98); }
.acct-btn:disabled { opacity: 0.55; cursor: progress; }
.acct-founder {
  background: linear-gradient(135deg, rgba(37, 99, 235, 0.22), rgba(15, 23, 42, 0.6));
  border-color: rgba(96, 165, 250, 0.42);
}
.acct-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  min-width: 0;
}
.acct-name {
  font-size: 12px;
  font-weight: 600;
  color: #f8fafc;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.acct-role {
  flex: 0 0 auto;
  font-size: 10px;
  font-weight: 600;
  line-height: 14px;
  padding: 1px 6px;
  border-radius: 999px;
  background: rgba(148, 163, 184, 0.16);
  color: #cbd5e1;
  border: 1px solid rgba(148, 163, 184, 0.22);
  white-space: nowrap;
}
.acct-role-founder {
  background: rgba(59, 130, 246, 0.22);
  color: #bfdbfe;
  border-color: rgba(96, 165, 250, 0.4);
}
.acct-role-portal {
  background: rgba(16, 185, 129, 0.18);
  color: #a7f3d0;
  border-color: rgba(52, 211, 153, 0.35);
}
.acct-login {
  font-size: 10.5px;
  line-height: 14px;
  color: #94a3b8;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.note { margin: 8px 0 0; color: #94a3b8; }
@media (hover: hover) and (pointer: fine) {
  .pill:hover .face { background: #1e293b; border-color: rgba(255, 255, 255, 0.24); }
  .action:hover .face { background: rgba(255, 255, 255, 0.12); border-color: rgba(255, 255, 255, 0.2); }
  .acct-btn:hover:not(:disabled) {
    background: rgba(255, 255, 255, 0.08);
    border-color: rgba(147, 197, 253, 0.45);
  }
  .acct-founder:hover:not(:disabled) {
    background: linear-gradient(135deg, rgba(37, 99, 235, 0.3), rgba(15, 23, 42, 0.7));
    border-color: rgba(147, 197, 253, 0.65);
  }
}
@media (prefers-reduced-motion: reduce) {
  .panel { transform: none; transition: opacity 150ms ease-out, visibility 0s linear 150ms; }
  .panel.open { transition-delay: 0s; }
  button:active .face, .acct-btn:active { transform: none; }
  .face, .acct-btn { transition: none; }
}
`;

type Attrs = Record<string, string>;

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Attrs = {},
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(className: string, label: string, attrs: Attrs = {}): HTMLButtonElement {
  const node = el('button', { type: 'button', class: className, ...attrs });
  node.append(el('span', { class: 'face' }, label));
  return node;
}

function readState(): DevMenuState {
  try {
    return parseState(window.localStorage.getItem(STORAGE_KEY));
  } catch {
    return parseState(null);
  }
}

function writeState(state: DevMenuState): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, serializeState(state));
  } catch {
    // Storage can be blocked or full. The menu still works for this page view.
  }
}

function mount(): () => void {
  document.querySelectorAll('[data-marker="BOS_DEV_MENU"]').forEach((node) => node.remove());

  const host = el('div', { 'data-marker': 'BOS_DEV_MENU' });
  const shadow = host.attachShadow({ mode: 'open' });
  shadow.append(el('style', {}, STYLES));

  const root = el('div', { class: 'root', id: 'bos-dev-root' });
  const pill = button('pill', 'Dev', {
    'aria-expanded': 'false',
    'aria-controls': 'bos-dev-panel',
    'aria-label': 'Dev menu',
  });
  const dot = button('dot', '', {
    'aria-expanded': 'false',
    'aria-controls': 'bos-dev-root',
    'aria-label': 'Show dev menu',
  });

  const panel = el('div', {
    class: 'panel',
    id: 'bos-dev-panel',
    role: 'region',
    'aria-label': 'Dev tools',
  });
  const hideButton = button('action', 'Hide', { 'aria-controls': 'bos-dev-root' });
  const refreshButton = button('action', 'Refresh', { 'aria-controls': 'bos-dev-whoami' });
  const whoami = el('div', { id: 'bos-dev-whoami', 'aria-live': 'polite' });

  const head = el('div', { class: 'head' });
  head.append(el('h2', { class: 'title' }, 'Dev tools'), hideButton);

  const panelTop = el('div', { class: 'panel-top' });
  panelTop.append(head);

  const panelBody = el('div', { class: 'panel-body' });

  const whoamiSection = el('section', { class: 'section' });
  const whoamiHead = el('div', { class: 'section-head' });
  whoamiHead.append(el('h3', { class: 'section-title' }, 'Who am I'), refreshButton);
  whoamiSection.append(whoamiHead, whoami);

  const accountsSection = el('section', { class: 'section' });
  const accountsHead = el('div', { class: 'section-head' });
  const accountsTitle = el('h3', { class: 'section-title' }, 'Accounts');
  const accountsCount = el('span', { class: 'count', hidden: '' });
  accountsHead.append(accountsTitle, accountsCount);
  const searchWrap = el('div', { class: 'search-wrap', hidden: '' });
  const searchInput = el('input', {
    type: 'search',
    class: 'search',
    placeholder: 'Filter by name, email, or role…',
    'aria-label': 'Filter development accounts',
  });
  searchWrap.append(searchInput);
  const accountsContainer = el('div', { class: 'groups' });
  accountsContainer.append(el('p', { class: 'note' }, 'Loading accounts…'));
  accountsSection.append(accountsHead, searchWrap, accountsContainer);

  panelBody.append(whoamiSection, accountsSection);
  panel.append(panelTop, panelBody);
  root.append(pill, dot, panel);
  shadow.append(root);
  document.body.append(host);

  let state = readState();
  let loadedOnce = false;
  let requestId = 0;
  let cachedAccounts: DevMenuAccount[] = [];

  function showNote(text: string): void {
    whoami.replaceChildren(el('p', { class: 'note' }, text));
  }

  function renderAccountGroups(): void {
    const sections = groupDevMenuAccounts(cachedAccounts, searchInput.value);
    if (sections.length === 0) {
      accountsContainer.replaceChildren(
        el(
          'p',
          { class: 'note' },
          searchInput.value.trim() ? 'No matching accounts.' : 'No active accounts.',
        ),
      );
      return;
    }
    const showGroupHeaders = sections.length > 1 || sections[0]!.id !== 'all';
    const nodes: HTMLElement[] = [];
    for (const section of sections) {
      const group = el('div', { class: 'group' });
      if (showGroupHeaders) {
        const gHead = el('div', { class: 'group-head' });
        gHead.append(
          el('h4', { class: 'group-title' }, section.title),
          el('span', { class: 'count' }, String(section.accounts.length)),
        );
        group.append(gHead);
      }
      const list = el('div', { class: 'group-list' });
      for (const account of section.accounts) {
        const form = el('form', { method: 'post', action: account.action });
        const input = el('input', { type: 'hidden', name: 'account', value: account.id });
        const returnTo = el('input', { type: 'hidden', name: 'returnTo', value: '/' });
        const hasMeta = Boolean(account.role || account.portalKind);
        let entry: HTMLButtonElement;
        if (hasMeta) {
          const isFounder = section.id === 'founder';
          const isPortal = section.id === 'portals';
          entry = el('button', {
            type: 'submit',
            class: isFounder ? 'acct-btn acct-founder' : 'acct-btn',
            'aria-label': account.label,
            title: `${account.label} · ${account.login}`,
          });
          const top = el('span', { class: 'acct-top' });
          const roleClass = isFounder
            ? 'acct-role acct-role-founder'
            : isPortal
              ? 'acct-role acct-role-portal'
              : 'acct-role';
          top.append(
            el('span', { class: 'acct-name' }, account.label),
            el('span', { class: roleClass }, formatDevMenuRole(account)),
          );
          entry.append(top, el('span', { class: 'acct-login' }, account.login));
        } else {
          entry = button('action', account.label, { title: account.login });
          entry.type = 'submit';
        }
        form.append(input, entry);
        if (account.action === '/dev/api/accounts') form.append(returnTo);
        form.addEventListener('submit', () => {
          // Read at submit, not when the list was built: client navigation moves the page since.
          // The server checks it again (devSwitchReturnTo).
          returnTo.value = location.pathname + location.search;
          accountsContainer.querySelectorAll('button').forEach((node) => {
            node.disabled = true;
          });
          entry.setAttribute('aria-busy', 'true');
        });
        list.append(form);
      }
      group.append(list);
      nodes.push(group);
    }
    accountsContainer.replaceChildren(...nodes);
  }

  searchInput.addEventListener('input', () => renderAccountGroups());

  async function loadAccounts(): Promise<void> {
    try {
      const response = await fetch('/dev/api/accounts', {
        credentials: 'same-origin',
        cache: 'no-store',
      });
      if (!response.ok) throw new Error('Unavailable');
      const data = (await response.json()) as { accounts: DevMenuAccount[] };
      cachedAccounts = data.accounts;
      accountsCount.textContent = String(cachedAccounts.length);
      accountsCount.hidden = cachedAccounts.length === 0;
      searchWrap.hidden = cachedAccounts.length < 6;
      renderAccountGroups();
    } catch {
      cachedAccounts = [];
      accountsCount.hidden = true;
      searchWrap.hidden = true;
      accountsContainer.replaceChildren(
        el('p', { class: 'note' }, 'Accounts unavailable. Check development login-client setup.'),
      );
    }
  }

  async function loadWhoami(): Promise<void> {
    const mine = ++requestId;
    showNote('Loading…');
    try {
      const response = await fetch(WHOAMI_URL, {
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { accept: 'application/json' },
      });
      if (mine !== requestId) return;
      if (response.status === 401) return showNote('Signed out');
      if (response.status !== 200) return showNote(`Could not load (${response.status})`);
      const view = formatWhoami(await response.json());
      if (mine !== requestId) return;
      if (view.kind === 'signed-out') return showNote('Signed out');
      if (view.kind === 'error') return showNote(`Could not load (${view.message})`);
      const list = el('dl', { class: 'rows' });
      for (const [label, value] of view.rows) {
        const row = el('div', { class: 'row' });
        row.append(el('dt', {}, label), el('dd', {}, value));
        list.append(row);
      }
      whoami.replaceChildren(list);
    } catch {
      if (mine === requestId) showNote('Could not load (network error)');
    }
  }

  let modalOpen = false;

  function render(): void {
    root.hidden = modalOpen;
    pill.hidden = state.hidden;
    dot.hidden = !state.hidden;
    panel.hidden = state.hidden;
    const open = state.open && !state.hidden;
    panel.classList.toggle('open', open);
    pill.setAttribute('aria-expanded', String(open));
    if (open && !loadedOnce) {
      loadedOnce = true;
      void loadWhoami();
      void loadAccounts();
    }
  }

  function update(next: Partial<DevMenuState>): void {
    state = { ...state, ...next };
    if (state.hidden) state.open = false;
    writeState(state);
    render();
  }

  pill.addEventListener('click', () => update({ open: !state.open }));
  hideButton.addEventListener('click', () => update({ hidden: true }));
  dot.addEventListener('click', () => {
    update({ hidden: false });
    pill.focus();
  });
  refreshButton.addEventListener('click', () => {
    void loadWhoami();
    void loadAccounts();
  });

  const abort = new AbortController();
  // Hide the whole widget while a modal is open and bring it back when the last one closes. Mutations
  // come in bursts, so the check runs once per frame.
  let modalCheck = 0;
  const checkModal = (): void => {
    modalCheck = 0;
    // A Radix popover also carries role=dialog; it sits in a popper wrapper and is not a modal.
    const open = [...document.querySelectorAll(MODAL_SELECTOR)].some(
      (node) => node.closest('[data-radix-popper-content-wrapper]') === null,
    );
    if (open === modalOpen) return;
    modalOpen = open;
    render();
  };
  const modalObserver = new MutationObserver(() => {
    if (modalCheck === 0) modalCheck = requestAnimationFrame(checkModal);
  });
  modalObserver.observe(document.body, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ['data-state', 'open', 'role'],
  });
  checkModal();
  document.addEventListener(
    'keydown',
    (event) => {
      // The chip is out of sight behind a modal, so its keys leave the dialog's Escape alone.
      if (modalOpen) return;
      if (event.ctrlKey && event.shiftKey && !event.altKey && event.key.toLowerCase() === 'd') {
        event.preventDefault();
        update({ hidden: !state.hidden });
        return;
      }
      if (event.key === 'Escape' && state.open && !state.hidden) {
        const hadFocus = shadow.activeElement !== null;
        update({ open: false });
        if (hadFocus) pill.focus();
      }
    },
    { signal: abort.signal },
  );

  render();

  return () => {
    abort.abort();
    modalObserver.disconnect();
    if (modalCheck !== 0) cancelAnimationFrame(modalCheck);
    host.remove();
  };
}

function start(): void {
  const globals = globalThis as Record<symbol, (() => void) | undefined>;
  globals[DISPOSE_KEY]?.();
  globals[DISPOSE_KEY] = mount();
}

/**
 * Mount only after the page has loaded and the browser is idle. Adding a child to <body> while
 * React is still hydrating makes React see an element it did not render and report a hydration
 * mismatch (Next's "1 Issue" badge). Loading first, then idling, lets hydration finish.
 */
function startWhenHydrated(): void {
  const idle = () => {
    if (typeof requestIdleCallback === 'function') requestIdleCallback(start, { timeout: 3000 });
    else setTimeout(start, 1000);
  };
  if (document.readyState === 'complete') idle();
  else window.addEventListener('load', idle, { once: true });
}

if (typeof document !== 'undefined') startWhenHydrated();
