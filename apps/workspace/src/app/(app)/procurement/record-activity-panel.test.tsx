import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { RecordActivityPanel } from './record-activity-panel';

const row = {
  id: '1',
  occurredAt: '2026-12-01T04:00:00.000Z',
  actorName: 'Asha Rai',
  label: 'Sent for approval',
  detail: 'Kind: local to foreign',
};
const html = (element: React.ReactElement) => renderToStaticMarkup(element);

describe('RecordActivityPanel', () => {
  it('shows the time, person, label and safe detail; names an unknown actor System', () => {
    const out = html(
      <RecordActivityPanel
        title="History"
        result={{ status: 'fulfilled', value: [row] }}
        what="history"
        retry="/record"
      />,
    );
    expect(out).toContain('Asha Rai');
    expect(out).toContain('Sent for approval');
    expect(out).toContain('Kind: local to foreign');
    expect(out).toContain('2026-12-01T04:00:00.000Z');

    const system = html(
      <RecordActivityPanel
        title="Changes"
        result={{ status: 'fulfilled', value: [{ ...row, actorName: null, detail: null }] }}
        what="changes"
        retry="/record"
      />,
    );
    expect(system).toContain('System');
  });

  it('shows the empty state and a retry message after a failed read', () => {
    const empty = html(
      <RecordActivityPanel
        title="History"
        result={{ status: 'fulfilled', value: [] }}
        what="history"
        retry="/record"
      />,
    );
    expect(empty).toContain('Nothing recorded yet.');

    const failed = html(
      <RecordActivityPanel
        title="History"
        result={{ status: 'rejected', reason: new Error('offline') }}
        what="history"
        retry="/record"
      />,
    );
    expect(failed).toContain('The history did not load');
    expect(failed).toContain('href="/record"');
  });
});
