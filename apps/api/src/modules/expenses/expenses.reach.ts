// Registers how expense claims are reached: `own` = claims whose employee's login is the caller.
import { employees, expenseClaims } from '@bos/db';

import { defineRecordReach } from '../../platform/authz/record-reach';

defineRecordReach(expenseClaims, {
  id: expenseClaims.id,
  ownerVia: {
    parent: employees,
    key: expenseClaims.employeeId,
    parentId: employees.id,
    parentOwner: employees.userId,
  },
});
