import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/app/(app)/settings/people/retention/actions', () => ({
  saveRetentionAction: vi.fn(),
}));
vi.mock('@/components/ui/toast', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

const { RetentionRowForm } = await import('./retention-row-form');

/** The `<input>` whose id the "Keep for (months)" label points at. */
function monthsInput(html: string): string {
  const id = /<label[^>]*for="([^"]+)"[^>]*>[^<]*Keep for \(months\)/.exec(html)?.[1];
  expect(id).toBeTruthy();
  return html.match(/<input[^>]*>/g)?.find((tag) => tag.includes(`id="${id}"`)) ?? '';
}

describe('RetentionRowForm', () => {
  it('an empty period shows Retention not set and an empty field', () => {
    const html = renderToStaticMarkup(
      <RetentionRowForm
        dataClass="checkin_photo"
        label="Check-in photos"
        months={null}
        version={null}
        lastRun={null}
      />,
    );
    expect(html).toContain('Check-in photos</h2>');
    expect(html).toContain('Retention not set');
    const input = monthsInput(html);
    expect(input).toContain('name="months"');
    expect(input).not.toMatch(/value="[^"]+"/);
    expect(html).toContain('name="dataClass" value="checkin_photo"');
    expect(html).toMatch(/<input[^>]*name="expectedVersion"[^>]*value=""/);
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*>Save<\/button>/);
    expect(html).toMatch(/<form[^>]*noValidate|<form[^>]*novalidate/i);
  });

  it('a set period shows its months and the last run', () => {
    const html = renderToStaticMarkup(
      <RetentionRowForm
        dataClass="employee_file"
        label="Employee files"
        months={24}
        version={3}
        lastRun="Last run: nothing due"
      />,
    );
    expect(monthsInput(html)).toContain('value="24"');
    expect(html).toMatch(/<input[^>]*name="expectedVersion"[^>]*value="3"/);
    expect(html).toContain('Last run: nothing due');
    expect(html).not.toContain('Retention not set');
  });
});
