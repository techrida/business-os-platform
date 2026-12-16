// Reach of attendance_corrections (P7 H22): own through the employee's login, team (read only) through the
// functional manager (H04), all. Same flags as H20's attendance_days, the other table of 'attendance.read'.
import { attendanceCorrections, employees } from '@bos/db';

import { defineRecordReach } from '../../../platform/authz/record-reach';

defineRecordReach(attendanceCorrections, {
  id: attendanceCorrections.id,
  ownerVia: {
    parent: employees,
    key: attendanceCorrections.employeeId,
    parentId: employees.id,
    parentOwner: employees.userId,
  },
  readPermission: 'attendance.read',
  managerVia: { employeeKey: attendanceCorrections.employeeId },
});
