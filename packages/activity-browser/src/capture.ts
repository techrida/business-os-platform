import { pairedActionFor, rememberActivation } from './pairing.js';
import { safeCode, safeSource } from './safety.js';
import { randomUuidV4 } from './types.js';
import type { ActivityClient } from './index.js';
import type { ActivityKind, ActivitySource } from '@bos/contracts/constants';

const MODALITY_TTL_MS = 1_000;

function fileFamily(mime: string | undefined): string {
  const type = (mime ?? '').toLowerCase();
  if (type === 'application/pdf') return 'pdf';
  if (type.startsWith('image/')) return 'image';
  return 'other';
}

function isTextEntry(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLTextAreaElement ||
    (target instanceof HTMLInputElement &&
      ['text', 'email', 'search', 'tel', 'url', 'number', 'password', 'date', 'time'].includes(
        target.type,
      )) ||
    (target instanceof HTMLElement && target.isContentEditable)
  );
}

function composedElements(event: Event): Element[] {
  const path =
    typeof event.composedPath === 'function' ? event.composedPath() : [];
  if (path.length > 0) return path.filter((node): node is Element => node instanceof Element);
  const out: Element[] = [];
  let node: Element | null = event.target instanceof Element ? event.target : null;
  while (node) {
    out.push(node);
    node = node.parentElement;
  }
  return out;
}

function isDisabled(element: Element): boolean {
  if (element.getAttribute('aria-disabled') === 'true') return true;
  if (element instanceof HTMLButtonElement || element instanceof HTMLInputElement) {
    return element.disabled;
  }
  return element.hasAttribute('disabled');
}

/**
 * Installs passive control and file capture. No layout reads, no network, no JSON/hashing and no
 * text values are touched: only stable `data-activity` codes and finite modality/file family.
 */
export function installControlCapture(client: ActivityClient): () => void {
  if (typeof document === 'undefined' || typeof window === 'undefined') return () => undefined;

  let lastInputSource: ActivitySource = 'pointer';
  let lastInputAt = 0;
  const recentDrop = new WeakMap<Element, number>();

  const noteInput = (source: ActivitySource) => {
    lastInputSource = source;
    lastInputAt = Date.now();
  };

  const onPointerDown = (event: Event) => {
    if (!client.active) return;
    const pointer = event as PointerEvent;
    if (pointer.pointerType === 'touch') noteInput('touch');
    else noteInput('pointer');
  };
  const onTouchStart = () => {
    if (!client.active) return;
    noteInput('touch');
  };
  const onKeyDown = (event: Event) => {
    if (!client.active) return;
    if (isTextEntry(event.target)) {
      // Text entry is not a transient activation modality for the next click.
      lastInputAt = 0;
      return;
    }
    noteInput('keyboard');
  };

  const onClick = (event: Event) => {
    if (!client.active) return;
    const mouse = event as MouseEvent;
    if (typeof mouse.button === 'number' && mouse.button > 0) return;
    // Fast path for unmarked controls (baseline pages): one closest() lookup, no composedPath walk.
    const rawTarget = event.target instanceof Element ? event.target : null;
    let marked: Element | null = rawTarget ? rawTarget.closest('[data-activity]') : null;
    let elements: Element[] | null = null;
    if (marked === null) {
      // Shadow DOM or non-Element targets: only then walk the composed path.
      if (rawTarget !== null && rawTarget.getRootNode() === document) return;
      elements = composedElements(event);
      marked =
        elements.find((el) => {
          const value = el.getAttribute('data-activity');
          return value !== null && value.trim() !== '';
        }) ?? null;
    }
    if (!marked) return;
    // Text-entry controls are covered by form metadata, not activation events.
    if (
      isTextEntry(marked) ||
      (marked instanceof HTMLInputElement && marked.type === 'file')
    ) {
      return;
    }
    const control = safeCode(marked.getAttribute('data-activity'));
    if (control === null) return;

    const detail = typeof mouse.detail === 'number' ? mouse.detail : 0;
    let source: ActivitySource;
    if (detail === 0) source = 'keyboard';
    else if (Date.now() - lastInputAt <= MODALITY_TTL_MS) source = lastInputSource;
    else source = 'pointer';
    source = safeSource(source) ?? 'pointer';

    if (isDisabled(marked)) {
      client.emit({
        route: client.currentRoute,
        kind: 'control' as ActivityKind,
        stage: 'blocked',
        action: client.createAction(),
        control,
        source,
        detail: { reason: 'disabled' },
      });
      return;
    }
    if (marked instanceof HTMLAnchorElement || marked.closest('a') !== null) {
      // Link navigation is a normal control activation; do not read its href.
    }
    const action = client.beginAction(control, source);
    if (action !== null) rememberActivation(marked, action);
  };

  const emitFileUpload = (element: Element, control: string, family: string, trigger: string, action: string) => {
    client.emit({
      route: client.currentRoute,
      kind: 'file' as ActivityKind,
      stage: 'upload',
      action,
      control,
      detail: { family, trigger },
    });
  };

  const onChange = (event: Event) => {
    if (!client.active) return;
    const target = event.target;
    if (!(target instanceof HTMLInputElement) || target.type !== 'file') return;
    const marked = target.closest('[data-activity]') ?? target;
    const control = safeCode(marked.getAttribute('data-activity'));
    if (control === null) return;
    const droppedAt = recentDrop.get(target);
    if (droppedAt !== undefined && Date.now() - droppedAt <= 1_500) return;
    const action = pairedActionFor(target) ?? randomUuidV4();
    const family = fileFamily(target.files?.[0]?.type);
    emitFileUpload(marked, control, family, 'picker', action);
    rememberActivation(marked, action);
  };

  const onDrop = (event: Event) => {
    if (!client.active) return;
    const drag = event as DragEvent;
    const elements = composedElements(event);
    const dropHost = elements.find((el) => el.hasAttribute('data-activity-file-drop'));
    const fileInput =
      elements.find(
        (el) => el instanceof HTMLInputElement && el.type === 'file' && el.hasAttribute('data-activity'),
      ) ?? elements.find((el) => el.hasAttribute('data-activity-file-drop'));
    const host = dropHost ?? fileInput;
    if (!host) return;
    const code = safeCode(
      dropHost?.getAttribute('data-activity-file-drop') ??
        host.closest('[data-activity]')?.getAttribute('data-activity') ??
        host.getAttribute('data-activity'),
    );
    if (code === null) return;
    const first = drag.dataTransfer?.files?.[0];
    if (!first) return;
    if (host instanceof HTMLInputElement) recentDrop.set(host, Date.now());
    const action = pairedActionFor(host) ?? randomUuidV4();
    emitFileUpload(host, code, fileFamily(first.type), 'drop', action);
    rememberActivation(host.closest('[data-activity]') ?? host, action);
  };

  const onDragOver = (event: Event) => {
    if (!client.active) return;
    const elements = composedElements(event);
    if (elements.some((el) => el.hasAttribute('data-activity-file-drop'))) {
      // Allow the drop on an explicitly instrumented file target without altering other handlers.
      event.preventDefault();
    }
  };

  document.addEventListener('pointerdown', onPointerDown, { capture: true, passive: true });
  document.addEventListener('touchstart', onTouchStart, { capture: true, passive: true });
  document.addEventListener('keydown', onKeyDown, true);
  document.addEventListener('click', onClick, { capture: true, passive: true });
  document.addEventListener('change', onChange, true);
  document.addEventListener('dragover', onDragOver, true);
  document.addEventListener('drop', onDrop, true);
  return () => {
    document.removeEventListener('pointerdown', onPointerDown, { capture: true });
    document.removeEventListener('touchstart', onTouchStart, { capture: true });
    document.removeEventListener('keydown', onKeyDown, true);
    document.removeEventListener('click', onClick, { capture: true });
    document.removeEventListener('change', onChange, true);
    document.removeEventListener('dragover', onDragOver, true);
    document.removeEventListener('drop', onDrop, true);
  };
}
