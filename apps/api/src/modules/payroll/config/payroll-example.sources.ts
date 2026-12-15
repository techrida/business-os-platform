// Example-config sources for payroll configuration (P7 F28; filled in Step 9).
import type { ExampleConfigSource } from '../../gl/engine/example-config.registry';

export const payrollComponentVersionsExampleSource: ExampleConfigSource = {
  table: 'payroll_component_versions',
  area: 'payroll',
  countExample(_tx, _scope) {
    throw new Error('not implemented');
  },
  markReviewed(_tx, _scope, _ids, _signoffId) {
    throw new Error('not implemented');
  },
};

export const payrollTablesExampleSource: ExampleConfigSource = {
  table: 'payroll_tables',
  area: 'payroll',
  countExample(_tx, _scope) {
    throw new Error('not implemented');
  },
  markReviewed(_tx, _scope, _ids, _signoffId) {
    throw new Error('not implemented');
  },
};
