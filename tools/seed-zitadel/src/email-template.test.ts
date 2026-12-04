import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

const root = join(import.meta.dirname, '../../..');
const upstream = readFileSync(
  join(root, 'tools/seed-zitadel/scripts/zitadel-email-template-v4.20.8.html'),
  'utf8',
);
const yaml = readFileSync(join(root, 'infra/zitadel/email-template.yaml'), 'utf8');
const encoded = /^ {2}EmailTemplate: ([A-Za-z0-9+/=]+)$/m.exec(yaml)?.[1] ?? '';
const ours = Buffer.from(encoded, 'base64').toString('utf8');

/** The style of the div that holds `{{.Name}}`. */
const styleOf = (html: string, name: string): string =>
  new RegExp(`style="([^"]*)"\\s*>\\{\\{\\.${name}\\}\\}</div>`).exec(html)?.[1] ?? '';

describe('ZITADEL email template for new instances (infra/zitadel/email-template.yaml)', () => {
  it('is set as DefaultInstance.EmailTemplate', () => {
    expect(yaml).toMatch(/^DefaultInstance:\n {2}EmailTemplate: /m);
    expect(ours).toContain('{{.Text}}');
  });

  it('left-aligns the body text and footer, keeps the greeting centred', () => {
    expect(styleOf(upstream, 'Text')).toContain('text-align:center;');
    expect(styleOf(ours, 'Text')).toContain('text-align:left;');
    expect(styleOf(ours, 'FooterText')).toContain('text-align:left;');
    expect(styleOf(ours, 'Greeting')).toContain('text-align:center;');
  });

  it('changes nothing but the alignment of the text, button and footer cells', () => {
    const a = upstream.split('\n');
    const b = ours.split('\n');
    expect(b).toHaveLength(a.length);
    const changed = a.flatMap((line, i) => (line === b[i] ? [] : [[line.trim(), b[i]?.trim()]]));
    expect(changed).toEqual([
      [
        'align="center" style="font-size:0px;padding:10px 25px;word-break:break-word;"',
        'align="left" style="font-size:0px;padding:10px 25px;word-break:break-word;"',
      ],
      [
        expect.stringContaining(
          'font-size:16px;font-weight:light;line-height:1.5;text-align:center;',
        ),
        expect.stringContaining(
          'font-size:16px;font-weight:light;line-height:1.5;text-align:left;',
        ),
      ],
      [
        expect.stringMatching(/^align="center" vertical-align="middle" class="shadow"/),
        expect.stringMatching(/^align="left" vertical-align="middle" class="shadow"/),
      ],
      [
        'align="center" style="font-size:0px;padding:16px;word-break:break-word;"',
        'align="left" style="font-size:0px;padding:16px 25px;word-break:break-word;"',
      ],
      [
        expect.stringContaining('font-size:13px;line-height:1;text-align:center;'),
        expect.stringContaining('font-size:13px;line-height:1;text-align:left;'),
      ],
    ]);
  });
});
