import { PeopleListLoading } from '@/components/people/list-loading';

/** Shown while the expense claim list loads. */
export default function ExpensesLoading() {
  return <PeopleListLoading title="Expenses" status="Loading expense claims" />;
}
