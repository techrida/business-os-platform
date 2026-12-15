// Registers how expense claims are reached: `own` = claims whose employee's login is the caller.
import { employees, expenseClaims, travelAdvances } from '@bos/db';

import { defineRecordReach } from '../../platform/authz/record-reach';

defineRecordReach(expenseClaims, {
  id: expenseClaims.id,
  ownerVia: {
    parent: employees,
    key: expenseClaims.employeeId,
    parentId: employees.id,
    parentOwner: employees.userId,
  },
  readPermission: 'expense.read',
  managerVia: { employeeKey: expenseClaims.employeeId },
});

defineRecordReach(travelAdvances, {
  id: travelAdvances.id,
  ownerVia: {
    parent: employees,
    key: travelAdvances.employeeId,
    parentId: employees.id,
    parentOwner: employees.userId,
  },
  readPermission: 'expense.read',
  managerVia: { employeeKey: travelAdvances.employeeId },
});
