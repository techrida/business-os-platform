// Who a list that offers people to choose may show. PROD-U29 hides service users and the first-instance admin
// (app.users.hidden_reason) without deleting them: a record that already names one still shows the name, and checks
// by id (assignment, approver eligibility, the decide route) still take them. Only the choice lists leave them out.
import { users } from '@bos/db';
import { isNull, type SQL, sql } from 'drizzle-orm';

/** For a drizzle query over `users`. */
export const selectableUser = (): SQL => isNull(users.hiddenReason);

/** For raw SQL that names app.users `u`. */
export const SELECTABLE_U: SQL = sql`u.hidden_reason IS NULL`;
