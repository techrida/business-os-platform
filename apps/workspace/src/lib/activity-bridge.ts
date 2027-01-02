// Tiny zero-import bridge for pilot instrumentation. It does nothing (and pulls in no library,
// network or enum constants) until the signed-in provider enables activity telemetry and installs
// the lazily imported client. Components call these functions with plain string codes only.

export type ActivityDetail = Record<string, string | number | boolean | null>;

export interface ActivityRecordInput {
  action?: string | undefined;
  parent?: string | undefined;
  control?: string | undefined;
  source?: string | undefined;
  request?: string | undefined;
  form?: string | undefined;
  durationMs?: number | undefined;
  detail?: ActivityDetail | undefined;
  route?: string | undefined;
}

interface ActivityClientLike {
  readonly active: boolean;
  stop: (reason: string, permanent?: boolean) => void;
  navigate: (pathname: string, searchToken?: string) => void;
  record: (kind: string, stage: string, fields?: ActivityRecordInput) => string | null;
  beginAction: (
    control: string,
    source?: string,
    detail?: ActivityDetail,
  ) => string | null;
  emit: (draft: Record<string, unknown>) => string | null;
  finish: (
    action: string | null | undefined,
    stage: 'success' | 'failure' | 'unknown' | 'visible',
    detail?: ActivityDetail,
  ) => void;
  createAction: () => string;
  flush: (reason?: string) => Promise<void>;
}

interface InstalledBridge {
  client: ActivityClientLike;
  pairedActionFor: (...elements: Array<Element | null | undefined>) => string | null;
  rememberActivation: (element: Element, action: string) => void;
  abandonForm: (client: ActivityClientLike, form: HTMLFormElement | null | undefined, reason?: string) => void;
  markFormClean: (form: HTMLFormElement | null | undefined) => void;
}

let installed: InstalledBridge | null = null;

export function installActivityBridge(bridge: InstalledBridge): void {
  installed = bridge;
}

export function uninstallActivityBridge(): void {
  const current = installed;
  installed = null;
  if (current) current.client.stop('unmounted', false);
}

export function isActivityActive(): boolean {
  return installed?.client.active === true;
}

export function activityCreateAction(): string | null {
  return installed?.client.createAction() ?? null;
}

export function activityRecord(
  kind: string,
  stage: string,
  fields?: ActivityRecordInput,
): string | null {
  if (!installed || !installed.client.active) return null;
  return installed.client.record(kind, stage, fields);
}

export function activityBeginAction(
  control: string,
  source?: string,
  detail?: ActivityDetail,
): string | null {
  if (!installed || !installed.client.active) return null;
  return source === undefined
    ? installed.client.beginAction(control)
    : installed.client.beginAction(control, source, detail);
}

export function activityEmit(draft: Record<string, unknown>): string | null {
  if (!installed || !installed.client.active) return null;
  return installed.client.emit(draft);
}

export function activityFinish(
  action: string | null | undefined,
  stage: 'success' | 'failure' | 'unknown' | 'visible',
  detail?: ActivityDetail,
): void {
  if (!installed || !installed.client.active) return;
  installed.client.finish(action, stage, detail);
}

export function activityFlush(reason?: string): Promise<void> {
  if (!installed) return Promise.resolve();
  return installed.client.flush(reason);
}

export function activityPairedAction(
  ...elements: Array<Element | null | undefined>
): string | null {
  return installed?.pairedActionFor(...elements) ?? null;
}

export function activityRememberActivation(element: Element, action: string): void {
  installed?.rememberActivation(element, action);
}

export function activityNavigate(pathname: string, searchToken = ''): void {
  installed?.client.navigate(pathname, searchToken);
}

export function activityAbandonForm(form: HTMLFormElement | null | undefined, reason?: string): void {
  if (!installed) return;
  installed.abandonForm(installed.client, form, reason);
}

export function activityMarkFormClean(form: HTMLFormElement | null | undefined): void {
  installed?.markFormClean(form);
}
