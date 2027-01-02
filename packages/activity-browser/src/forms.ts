import { safeCode } from './safety.js';
import { pairedActionFor, rememberActivation } from './pairing.js';
import { randomUuidV4 } from './types.js';
import type { ActivityClient } from './index.js';

interface FormMeta {
  uuid: string;
  code: string | null;
  route: string;
  begun: boolean;
  dirty: boolean;
  abandoned: boolean;
  lastAction: string | null;
}

const activeForms = new Map<HTMLFormElement, FormMeta>();
const TEXT_TYPES = new Set([
  'text',
  'email',
  'search',
  'tel',
  'url',
  'number',
  'password',
  'date',
  'datetime-local',
  'month',
  'week',
  'time',
]);

function ensureMeta(form: HTMLFormElement, client: ActivityClient): FormMeta | null {
  const existing = activeForms.get(form);
  if (existing) return existing;
  const code = safeCode(form.getAttribute('data-activity-form'));
  if (code === null) return null;
  const meta: FormMeta = {
    uuid: randomUuidV4(),
    code,
    route: client.currentRoute,
    begun: false,
    dirty: false,
    abandoned: false,
    lastAction: null,
  };
  activeForms.set(form, meta);
  return meta;
}

function fieldName(target: HTMLElement): string {
  const name = target.getAttribute('name');
  if (name === null || name === '') return 'field';
  return safeCode(name) ?? 'field';
}

function validityRule(validity: ValidityState): string {
  if (validity.valueMissing) return 'value_missing';
  if (validity.typeMismatch) return 'type_mismatch';
  if (validity.patternMismatch) return 'pattern_mismatch';
  if (validity.tooLong) return 'too_long';
  if (validity.tooShort) return 'too_short';
  if (validity.rangeUnderflow) return 'range_underflow';
  if (validity.rangeOverflow) return 'range_overflow';
  if (validity.stepMismatch) return 'step_mismatch';
  if (validity.badInput) return 'bad_input';
  if (validity.customError) return 'custom_error';
  return 'invalid';
}

function emitFormChange(client: ActivityClient, meta: FormMeta, field: string, action: string | null): void {
  const base = {
    route: client.currentRoute,
    form: meta.uuid,
    ...(meta.code ? { control: meta.code } : {}),
  };
  if (!meta.begun) {
    meta.begun = true;
    meta.abandoned = false;
    client.emit({
      ...base,
      kind: 'form',
      stage: 'begin',
      action: action ?? randomUuidV4(),
      detail: { field, dirty: false },
    });
  }
  meta.dirty = true;
  client.emit({
    ...base,
    kind: 'form',
    stage: 'change',
    action: action ?? randomUuidV4(),
    detail: { field, dirty: true },
  });
}

function isFormControl(target: EventTarget | null): target is HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement {
  return (
    target instanceof HTMLInputElement ||
    target instanceof HTMLSelectElement ||
    target instanceof HTMLTextAreaElement
  );
}

function isFileInput(target: EventTarget | null): target is HTMLInputElement {
  return target instanceof HTMLInputElement && target.type === 'file';
}

export interface DirtyFormHandle {
  abandoned: (reason: string) => void;
}

/** Installs delegated form capture on the document for forms marked `data-activity-form`. */
export function installFormCapture(client: ActivityClient): () => void {
  if (typeof document === 'undefined') return () => undefined;

  const onSubmit = (event: Event) => {
    if (!client.active) return;
    const target = event.target;
    if (!(target instanceof HTMLFormElement)) return;
    const meta = ensureMeta(target, client);
    if (!meta) return;
    const action = pairedActionFor(target) ?? randomUuidV4();
    meta.lastAction = action;
    rememberActivation(target, action);
    client.emit({
      route: client.currentRoute,
      kind: 'form',
      stage: 'submit',
      action,
      form: meta.uuid,
      ...(meta.code ? { control: meta.code } : {}),
      detail: { dirty: meta.dirty },
    });
  };

  const onInput = (event: Event) => {
    if (!client.active) return;
    const target = event.target;
    if (!isFormControl(target) || isFileInput(target)) return;
    if (target instanceof HTMLInputElement) {
      if (target.type === 'hidden' || target.type === 'checkbox' || target.type === 'radio') return;
      if (!TEXT_TYPES.has(target.type)) return;
    }
    const form = target.closest('form');
    if (!(form instanceof HTMLFormElement)) return;
    const meta = ensureMeta(form, client);
    if (!meta) return;
    const action = pairedActionFor(target, form);
    emitFormChange(client, meta, fieldName(target), action);
  };

  const onChange = (event: Event) => {
    if (!client.active) return;
    const target = event.target;
    if (!isFormControl(target) || isFileInput(target)) return;
    const isToggle =
      (target instanceof HTMLInputElement && (target.type === 'checkbox' || target.type === 'radio')) ||
      target instanceof HTMLSelectElement;
    if (!isToggle) return;
    const form = target.closest('form');
    if (!(form instanceof HTMLFormElement)) return;
    const meta = ensureMeta(form, client);
    if (!meta) return;
    emitFormChange(client, meta, fieldName(target), pairedActionFor(target, form));
  };

  const onInvalid = (event: Event) => {
    if (!client.active) return;
    const target = event.target;
    if (!isFormControl(target)) return;
    const form = target.closest('form');
    if (!(form instanceof HTMLFormElement)) return;
    const meta = ensureMeta(form, client);
    if (!meta) return;
    const action = meta.lastAction ?? pairedActionFor(target, form) ?? randomUuidV4();
    client.emit({
      route: client.currentRoute,
      kind: 'validation',
      stage: 'invalid',
      action,
      form: meta.uuid,
      ...(meta.code ? { control: meta.code } : {}),
      detail: { field: fieldName(target), rule: validityRule(target.validity) },
    });
  };

  const onPageShow = (event: PageTransitionEvent) => {
    if (!client.active || !event.persisted) return;
    for (const meta of activeForms.values()) {
      if (!meta.dirty) continue;
      client.emit({
        route: client.currentRoute,
        kind: 'form',
        stage: 'restored',
        action: meta.lastAction ?? randomUuidV4(),
        form: meta.uuid,
        ...(meta.code ? { control: meta.code } : {}),
        detail: { dirty: true },
      });
    }
  };

  document.addEventListener('submit', onSubmit, true);
  document.addEventListener('input', onInput, true);
  document.addEventListener('change', onChange, true);
  document.addEventListener('invalid', onInvalid, true);
  window.addEventListener('pageshow', onPageShow);
  return () => {
    document.removeEventListener('submit', onSubmit, true);
    document.removeEventListener('input', onInput, true);
    document.removeEventListener('change', onChange, true);
    document.removeEventListener('invalid', onInvalid, true);
    window.removeEventListener('pageshow', onPageShow);
    activeForms.clear();
  };
}

/** Emits `form abandon` for dirty forms on another route (navigated away), never on visibilitychange. */
export function abandonDirtyFormsOutside(client: ActivityClient, nextRoute: string): void {
  for (const meta of activeForms.values()) {
    if (!meta.dirty || meta.abandoned || meta.route === nextRoute) continue;
    meta.dirty = false;
    meta.abandoned = true;
    client.emit({
      route: meta.route,
      kind: 'form',
      stage: 'abandon',
      action: meta.lastAction ?? randomUuidV4(),
      form: meta.uuid,
      ...(meta.code ? { control: meta.code } : {}),
      detail: { reason: 'navigated_away', dirty: true },
    });
  }
}

/** Explicit cancel: marks the form clean and emits one abandon with the finite cancel cause. */
export function abandonFormElement(
  client: ActivityClient,
  form: HTMLFormElement | null | undefined,
  reason = 'cancelled',
): void {
  if (!form || !client.active) return;
  const meta = activeForms.get(form);
  if (!meta || meta.abandoned) return;
  const dirty = meta.dirty;
  meta.dirty = false;
  meta.abandoned = true;
  client.emit({
    route: meta.route,
    kind: 'form',
    stage: 'abandon',
    action: meta.lastAction ?? pairedActionFor(form) ?? randomUuidV4(),
    form: meta.uuid,
    ...(meta.code ? { control: meta.code } : {}),
    detail: { reason, ...(dirty ? { dirty: true } : {}) },
  });
}

/** Marks a form clean after a confirmed save (used by route components on visible success). */
export function markFormClean(form: HTMLFormElement | null | undefined): void {
  if (!form) return;
  const meta = activeForms.get(form);
  if (meta) {
    meta.dirty = false;
    meta.abandoned = false;
  }
}
