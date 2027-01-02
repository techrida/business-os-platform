const ACTIVATION_TTL_MS = 10_000;

interface ActivationRecord {
  action: string;
  at: number;
}

const activations = new WeakMap<Element, ActivationRecord>();

/**
 * Remembers the action UUID created by a passive activation so the semantic follow-up (selection,
 * submit, dialog) can reuse it. Scoped to the element and its enclosing form, never a global
 * "last click".
 */
export function rememberActivation(element: Element, action: string, nowMs = Date.now()): void {
  const record = { action, at: nowMs };
  activations.set(element, record);
  const marked = element.closest?.('[data-activity]');
  if (marked && marked !== element) activations.set(marked, record);
  const form = element.closest?.('form');
  if (form) activations.set(form, record);
}

/** Returns the fresh action for an element (or its form), or null when absent/stale. */
export function pairedActionFor(
  ...elements: Array<Element | null | undefined>
): string | null {
  const now = Date.now();
  for (const element of elements) {
    if (!element) continue;
    const direct = activations.get(element);
    if (direct && now - direct.at <= ACTIVATION_TTL_MS) return direct.action;
    const marked = element.closest?.('[data-activity]');
    if (marked) {
      const found = activations.get(marked);
      if (found && now - found.at <= ACTIVATION_TTL_MS) return found.action;
    }
    const form = element.closest?.('form');
    if (form) {
      const found = activations.get(form);
      if (found && now - found.at <= ACTIVATION_TTL_MS) return found.action;
    }
  }
  return null;
}

export function clearActivations(): void {
  // WeakMap has no clear; tests create fresh elements.
}
