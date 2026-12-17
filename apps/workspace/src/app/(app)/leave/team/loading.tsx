import { PeopleListLoading } from '@/components/people/list-loading';

export default function TeamLeaveLoading() {
  return <PeopleListLoading title="Leave" status="Loading team leave" rows={2} />;
}
