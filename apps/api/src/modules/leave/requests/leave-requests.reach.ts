import { employees, leaveRequests } from '@bos/db';

import { defineRecordReach } from '../../../platform/authz/record-reach';

export const LEAVE_REQUEST_REACH = defineRecordReach(leaveRequests, {
  id: leaveRequests.id,
  readPermission: 'leave.read',
  ownerVia: {
    parent: employees,
    key: leaveRequests.employeeId,
    parentId: employees.id,
    parentOwner: employees.userId,
  },
  managerVia: { employeeKey: leaveRequests.employeeId },
});
