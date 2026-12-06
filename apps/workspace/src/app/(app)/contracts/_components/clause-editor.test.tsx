import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import { ClauseEditor } from './clause-editor';
import { CONTRACT_ID, versionOf } from './fixture';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/bff', () => ({ requireStaffSession: vi.fn() }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({ redirect: vi.fn(), useRouter: () => ({ refresh: vi.fn() }) }));

const KEY = '99999999-9999-4999-8999-999999999999';

describe('edits clauses of a draft and shows them read-only otherwise', () => {
  it('shows a title input and a text area per clause, the version and Save when editable', () => {
    const markup = renderToStaticMarkup(
      <ClauseEditor
        contractId={CONTRACT_ID}
        version={versionOf()}
        editable
        idempotencyKey={KEY}
      />,
    );
    expect(markup.match(/name="clauses\.\d+\.title"/g)).toHaveLength(2);
    expect(markup.match(/<textarea[^>]*name="clauses\.\d+\.body"/g)).toHaveLength(2);
    expect(markup).toContain('value="Confidentiality"');
    expect(markup).toContain('>Each party keeps it secret.</textarea>');
    expect(markup).toMatch(/name="expectedVersion"[^>]*value="4"|value="4"[^>]*name="expectedVersion"/);
    expect(markup).toContain('>Title<');
    expect(markup).toContain('>Text<');
    expect(markup).toContain('>Save<');
  });

  it('shows the clauses as headings with the template note when not editable', () => {
    const markup = renderToStaticMarkup(
      <ClauseEditor
        contractId={CONTRACT_ID}
        version={versionOf({ clausesEdited: true })}
        editable={false}
        idempotencyKey={KEY}
      />,
    );
    expect(markup).not.toContain('<input');
    expect(markup).not.toContain('<textarea');
    expect(markup).toContain('The clauses differ from the template.');
    expect(markup).toContain('<h3');
    expect(markup).toContain('Confidentiality');
    expect(markup).toContain('Term');
  });
});
