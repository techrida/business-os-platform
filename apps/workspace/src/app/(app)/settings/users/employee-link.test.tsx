import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { EmployeeRecordLink } from './employee-record-link';

describe('Employee record link on a user row', () => {
  it('links an employee id for an all reader and renders nothing when the scope map is empty', () => {
    expect(renderToStaticMarkup(<EmployeeRecordLink employeeId="employee-1" />)).toContain(
      'href="/people/employee-1"',
    );
    expect(renderToStaticMarkup(<EmployeeRecordLink employeeId={undefined} />)).not.toContain(
      'Employee record',
    );
  });
});
