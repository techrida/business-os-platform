import 'server-only';

// Server-only call to the setup status route behind the Overview "Finish setting up" card. The user's session
// goes with the call and the answer is parsed with Zod, so a drifting API shape fails here (502).
import { type SetupStatusDto, SetupStatusDtoSchema } from '@bos/contracts';

import { call } from './api-procurement';
import type { Session } from './session';

export function getSetupStatus(session: Session): Promise<SetupStatusDto> {
  return call(session, '/v1/admin/setup-status', SetupStatusDtoSchema);
}
