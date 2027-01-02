import { describe, expect, it, vi } from 'vitest';

import {
  activityBeginAction,
  activityEmit,
  activityFinish,
  activityRecord,
  installActivityBridge,
  isActivityActive,
  uninstallActivityBridge,
} from './activity-bridge';

function client(active: boolean) {
  return {
    active,
    stop: vi.fn(),
    navigate: vi.fn(),
    record: vi.fn(() => 'action-1'),
    beginAction: vi.fn(() => 'action-2'),
    emit: vi.fn(() => 'action-3'),
    finish: vi.fn(),
    createAction: vi.fn(() => 'action-4'),
    flush: vi.fn(async () => undefined),
  };
}

function bridge(active: boolean) {
  const c = client(active);
  return {
    c,
    bridge: {
      client: c,
      pairedActionFor: vi.fn(() => null),
      rememberActivation: vi.fn(),
      abandonForm: vi.fn(),
      markFormClean: vi.fn(),
    },
  };
}

describe('activity bridge', () => {
  it('is completely inert when disabled or uninstalled', () => {
    uninstallActivityBridge();
    expect(isActivityActive()).toBe(false);
    expect(activityRecord('form', 'change', { detail: { field: 'title' } })).toBeNull();
    expect(activityBeginAction('ws.leads.new.submit')).toBeNull();
    expect(activityEmit({})).toBeNull();
    activityFinish('a', 'success');
  });

  it('forwards calls only when installed and the client is active', () => {
    const { c, bridge: installed } = bridge(true);
    installActivityBridge(installed);
    expect(isActivityActive()).toBe(true);
    expect(activityRecord('form', 'change', { detail: { field: 'title' } })).toBe('action-1');
    expect(c.record).toHaveBeenCalledWith('form', 'change', { detail: { field: 'title' } });
    expect(activityBeginAction('ws.leads.new.submit', 'keyboard')).toBe('action-2');
    expect(c.beginAction).toHaveBeenCalledWith('ws.leads.new.submit', 'keyboard', undefined);
    expect(activityEmit({})).toBe('action-3');
    activityFinish('action-1', 'success', { choice: 'committed' });
    expect(c.finish).toHaveBeenCalledWith('action-1', 'success', { choice: 'committed' });
    uninstallActivityBridge();
    expect(c.stop).toHaveBeenCalledWith('unmounted', false);
    expect(isActivityActive()).toBe(false);
  });

  it('does not forward to an inactive installed client', () => {
    const { c, bridge: installed } = bridge(false);
    installActivityBridge(installed);
    expect(isActivityActive()).toBe(false);
    expect(activityRecord('form', 'change')).toBeNull();
    expect(activityBeginAction('ws.leads.new.submit')).toBeNull();
    expect(c.record).not.toHaveBeenCalled();
  });
});
