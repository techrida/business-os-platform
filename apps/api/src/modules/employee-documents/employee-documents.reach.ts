// Registers how employee documents are reached: `own` = documents of the employee whose login is the caller.
// No team reach: managers see no employee documents ("Who sees what").
import { employeeDocuments, employees } from '@bos/db';

import { defineRecordReach } from '../../platform/authz/record-reach';

defineRecordReach(employeeDocuments, {
  id: employeeDocuments.id,
  ownerVia: {
    parent: employees,
    key: employeeDocuments.employeeId,
    parentId: employees.id,
    parentOwner: employees.userId,
  },
});
