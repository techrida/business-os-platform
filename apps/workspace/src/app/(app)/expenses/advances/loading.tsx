import { PeopleListLoading } from '@/components/people/list-loading';

/** Shown while the travel advance list loads. */
export default function AdvancesLoading(): React.JSX.Element {
  return <PeopleListLoading title="Advances" status="Loading travel advances" />;
}
