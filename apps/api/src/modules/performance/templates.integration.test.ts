// Integration test of review templates on a real Postgres (P7 unit H24, section 8c): create with its draft version
// 1, spec validation and the active-name key, publish freezing a version, saving again starting the next draft, the
// stale check and other entities. Real: migrations, bos_app queries, the service. Faked: the caller.
// Run: pnpm --filter @bos/api exec vitest run src/modules/performance/templates.integration.test.ts
import 'reflect-metadata';

import { PerformanceTemplateDtoSchema, type PerformanceTemplateSpec } from '@bos/contracts';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { performanceWorld, type PerformanceWorld } from './test/performance-world';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

/** DEFAULT_TEMPLATE_SPEC of the workspace, written out. */
const SPEC: PerformanceTemplateSpec = {
  ratingScale: {
    min: 1,
    max: 5,
    labels: [
      { value: 1, label: 'Below expectations' },
      { value: 3, label: 'Meets expectations' },
      { value: 5, label: 'Exceeds expectations' },
    ],
  },
  sections: [
    {
      id: 's1',
      title: 'Overall',
      answeredBy: ['self', 'manager'],
      questions: [
        { id: 'q1', label: 'Overall rating', kind: 'rating', required: true, weight: null },
        { id: 'q2', label: 'Highlights of the period', kind: 'text', required: true, weight: null },
      ],
    },
  ],
  goalsEnabled: true,
};

const withQuestion = (label: string): PerformanceTemplateSpec => {
  const spec = structuredClone(SPEC);
  spec.sections[0]!.questions.push({
    id: 'q3',
    label,
    kind: 'text',
    required: false,
    weight: null,
  });
  return spec;
};

let w: PerformanceWorld;
let templateId = '';
let v1 = '';

beforeAll(async () => {
  w = await performanceWorld(drizzle as never);
});

afterAll(async () => {
  await w?.close();
});

describe('performance templates', () => {
  it('T1 create makes the template and its draft version 1', async () => {
    const created = await w.templates.create({ name: 'Annual review', spec: SPEC });
    expect(PerformanceTemplateDtoSchema.parse(created)).toEqual(created);
    expect(created.versions).toHaveLength(1);
    expect(created.versions[0]).toMatchObject({ versionNo: 1, status: 'draft', spec: SPEC });
    templateId = created.id;
    v1 = created.versions[0]!.id;
    expect((await w.templates.list()).map((t) => t.id)).toContain(templateId);
  });

  it('T2 a bad spec and a taken name are refused', async () => {
    const weighted = structuredClone(SPEC);
    weighted.sections[0]!.questions = [
      { id: 'q1', label: 'A', kind: 'rating', required: true, weight: 60 },
      { id: 'q2', label: 'B', kind: 'rating', required: true, weight: 30 },
    ];
    await expect(w.templates.create({ name: 'Weighted', spec: weighted })).rejects.toMatchObject({
      status: 400,
      response: { code: 'bad_request', message: 'Weights must add up to 100.' },
    });
    await expect(w.templates.create({ name: ' annual REVIEW ', spec: SPEC })).rejects.toMatchObject(
      { status: 409, response: { code: 'template_name_taken' } },
    );
  });

  it('T3 publish freezes a version; saving again makes the next draft', async () => {
    const published = await w.templates.publish(templateId, v1, { expectedVersion: 1 });
    expect(published.versions[0]).toMatchObject({
      id: v1,
      status: 'published',
      publishedBy: w.hrUserId,
    });
    await expect(w.templates.publish(templateId, v1, { expectedVersion: 2 })).rejects.toMatchObject(
      { status: 409, response: { code: 'template_version_published' } },
    );

    const next = await w.templates.saveVersion(templateId, {
      expectedVersion: 2,
      spec: withQuestion('Growth'),
    });
    expect(next.versions.map((v) => [v.versionNo, v.status])).toEqual([
      [2, 'draft'],
      [1, 'published'],
    ]);
    expect(next.versions[1]!.spec).toEqual(SPEC);

    const edited = await w.templates.saveVersion(templateId, {
      expectedVersion: 3,
      spec: withQuestion('Growth and learning'),
    });
    expect(edited.versions).toHaveLength(2);
    expect(edited.versions[0]!.spec.sections[0]!.questions[2]!.label).toBe('Growth and learning');
    expect(edited.versions[0]!.id).toBe(next.versions[0]!.id);
  });

  it('T4 stale versions and other entities', async () => {
    await expect(
      w.templates.saveVersion(templateId, { expectedVersion: 7, spec: SPEC }),
    ).rejects.toMatchObject({
      status: 409,
      message: 'This record was changed by someone else; reload it and try again',
    });
    await expect(w.templatesA2.list()).resolves.toEqual([]);
    await expect(
      w.templatesA2.publish(templateId, v1, { expectedVersion: 1 }),
    ).rejects.toMatchObject({ status: 404 });
  });
});
