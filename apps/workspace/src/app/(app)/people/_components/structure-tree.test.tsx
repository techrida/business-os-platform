import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { StructureNodeDto } from '@bos/contracts';
import { StructureTree } from './structure-tree';

describe('StructureTree', () => {
  it('nests reports under their manager, marks heads, and draws loops only once', async () => {
    const nodes: StructureNodeDto[] = [
      { employee: { id: '00000000-0000-4000-8000-000000000001', displayName: 'Manny Jer' }, managerEmployeeId: null, positionTitle: 'Lead', departmentName: 'Ops', isDepartmentHead: true },
      { employee: { id: '00000000-0000-4000-8000-000000000002', displayName: 'Anita Break' }, managerEmployeeId: '00000000-0000-4000-8000-000000000001', positionTitle: null, departmentName: null, isDepartmentHead: false },
    ];
    const html = renderToStaticMarkup(await StructureTree({ nodes }));
    expect(html.indexOf('Anita Break')).toBeGreaterThan(html.indexOf('Manny Jer'));
    expect(html).toContain('Head');
    const loop = [
      { ...nodes[0]!, managerEmployeeId: nodes[1]!.employee.id },
      { ...nodes[1]!, managerEmployeeId: nodes[0]!.employee.id },
    ];
    const loopHtml = renderToStaticMarkup(await StructureTree({ nodes: loop }));
    expect(loopHtml.match(/Manny Jer/g)).toHaveLength(1);
    expect(loopHtml.match(/Anita Break/g)).toHaveLength(1);
  });
});
