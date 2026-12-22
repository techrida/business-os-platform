import { describe, expect, it } from 'vitest';
import { DocRecordSchema, DOC_ROLES } from './docs-schema';

describe('DocRecordSchema', () => {
  it('includes all 15 live Business OS roles plus all-staff', () => {
    expect(DOC_ROLES).toContain('customer_admin');
    expect(DOC_ROLES).toContain('hr');
    expect(DOC_ROLES).toContain('all-staff');
    expect(DOC_ROLES.length).toBe(16);
  });

  it('validates a minimal how-to record cleanly', () => {
    const parsed = DocRecordSchema.safeParse({
      frontmatter: {
        slug: 'workspace/crm/leads/create-a-lead',
        title: 'How to create a new lead',
        description: 'Capture a new customer inquiry with NPR estimate and BS follow-up date.',
        type: 'how-to',
        app: 'workspace',
        module: 'crm',
        roles: ['sales'],
        lastVerified: '2026-12-22',
      },
      steps: [
        {
          id: 'open-leads',
          title: 'Open CRM → Leads',
          summary: 'Open Leads from the sidebar and click Add lead.',
        },
      ],
    });
    expect(parsed.success).toBe(true);
  });
});
