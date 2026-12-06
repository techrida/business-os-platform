import type { MyTeamDto, MyWorkTileDto } from '@bos/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { textOf } from '@/test/api-fetch-stub';

import { MyTeamBlock } from './my-team-block';
import { WorkTile } from './work-tile';

const tile: MyWorkTileDto = {
  key: 'timesheets',
  title: 'Timesheets',
  headline: '12.5 hours this week',
  lines: ['1 not submitted', '1 returned to you'],
  links: [{ label: 'Open timesheets', href: '/timesheets' }],
};

const ref = (id: string, displayName: string) => ({
  id,
  employeeNo: `E-${id.slice(0, 3)}`,
  displayName,
  userId: null,
});

describe('WorkTile and MyTeamBlock', () => {
  it('a tile shows its title, headline, lines and links', () => {
    const html = renderToStaticMarkup(<WorkTile tile={tile} />);
    expect(html).toContain('aria-labelledby="tile-timesheets"');
    expect(html).toMatch(/<h2 id="tile-timesheets"[^>]*>Timesheets<\/h2>/);
    const text = textOf(html);
    expect(text).toContain('12.5 hours this week');
    expect(text).toContain('1 not submitted');
    expect(text).toContain('1 returned to you');
    expect(html).toMatch(/<a[^>]*href="\/timesheets"[^>]*>Open timesheets<\/a>/);

    const bare = renderToStaticMarkup(
      <WorkTile tile={{ ...tile, headline: null, lines: [], links: [] }} />,
    );
    expect(textOf(bare)).not.toContain('hours this week');
    expect(bare).not.toContain('<a');
  });

  it('the team block shows away names, the waiting count and the inbox link', () => {
    const team: MyTeamDto = {
      awayToday: [
        { employee: ref('11111111-1111-4111-8111-111111111111', 'Anita Break'), label: 'On leave' },
        { employee: ref('22222222-2222-4222-8222-222222222222', 'Tim Sheet'), label: 'Absent' },
      ],
      approvalsWaiting: 2,
    };
    const html = renderToStaticMarkup(<MyTeamBlock team={team} />);
    const text = textOf(html);
    expect(text).toContain('My team');
    expect(html).toMatch(/<h3[^>]*>Away today<\/h3>/);
    expect(html).toMatch(/<h3[^>]*>Waiting for your decision<\/h3>/);
    expect(html).toContain('<li>Anita Break · On leave</li>');
    expect(html).toContain('<li>Tim Sheet · Absent</li>');
    expect(text).not.toContain('Nobody is away today.');
    expect(text).toContain('2');
    expect(html).toMatch(/<a[^>]*href="\/inbox"[^>]*>Open inbox<\/a>/);

    const quiet = renderToStaticMarkup(
      <MyTeamBlock team={{ awayToday: [], approvalsWaiting: 0 }} />,
    );
    expect(textOf(quiet)).toContain('Nobody is away today.');
    expect(quiet).not.toContain('<li');
    expect(textOf(quiet)).toContain('0');
    expect(textOf(quiet)).not.toContain('Open inbox');
  });
});
