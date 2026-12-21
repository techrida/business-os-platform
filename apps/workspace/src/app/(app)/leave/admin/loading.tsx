import { PeopleListLoading } from '@/components/people/list-loading';

/** Shown while the leave balances load: row-shaped placeholders so the page does not jump. */
export default function LeaveAdminLoading() {
  return <PeopleListLoading title="Leave" status="Loading leave balances" rows={4} />;
}
