// Registers how check-ins and consents are reached: `own` = rows whose employee's login is the caller.
import { attendanceCheckins, attendanceConsents, employees } from '@bos/db';

import { defineRecordReach } from '../../../platform/authz/record-reach';

defineRecordReach(attendanceCheckins, {
  id: attendanceCheckins.id,
  ownerVia: {
    parent: employees,
    key: attendanceCheckins.employeeId,
    parentId: employees.id,
    parentOwner: employees.userId,
  },
});

defineRecordReach(attendanceConsents, {
  id: attendanceConsents.id,
  ownerVia: {
    parent: employees,
    key: attendanceConsents.employeeId,
    parentId: employees.id,
    parentOwner: employees.userId,
  },
});
