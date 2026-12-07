// Registers how ledger rows are reached: `own` = rows of the employee whose login is the caller.
import { employees, leaveBalanceEntries } from '@bos/db';

import { defineRecordReach } from '../../platform/authz/record-reach';

defineRecordReach(leaveBalanceEntries, {
  id: leaveBalanceEntries.id,
  ownerVia: {
    parent: employees,
    key: leaveBalanceEntries.employeeId,
    parentId: employees.id,
    parentOwner: employees.userId,
  },
});
