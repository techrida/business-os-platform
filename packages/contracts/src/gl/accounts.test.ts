// Chart of accounts contracts (P7 unit F04): the approval fact of a chart change and the payload union.
// Run with: pnpm --filter @bos/contracts exec vitest run src/gl/accounts.test.ts
import { describe, expect, it } from 'vitest';

import { APPROVAL_FACTS } from '../approval-facts.js';
import { GL_CONFIG_CHANGE_KINDS } from './accounts.js';

describe('gl_config_change approval facts', () => {
  it('lists the kind fact of gl_config_change with the six kinds', () => {
    const facts = APPROVAL_FACTS.gl_config_change;
    expect(facts?.map((f) => [f.key, f.kind])).toEqual([['kind', 'choice']]);
    expect(facts?.[0]?.options?.map((o) => o.value)).toEqual([...GL_CONFIG_CHANGE_KINDS]);
  });
});
