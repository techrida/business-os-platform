// Registers how attendance days are reached (P7 H20; team reach of H04): own = the employee's login; the
// functional manager today reads a direct report's days, read only.
import { attendanceDays, employees } from '@bos/db';

import { defineRecordReach } from '../../../platform/authz/record-reach';

defineRecordReach(attendanceDays, {
  id: attendanceDays.id,
  ownerVia: {
    parent: employees,
    key: attendanceDays.employeeId,
    parentId: employees.id,
    parentOwner: employees.userId,
  },
  readPermission: 'attendance.read',
  managerVia: { employeeKey: attendanceDays.employeeId },
});
