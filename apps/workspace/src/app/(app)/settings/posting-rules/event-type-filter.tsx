'use client';

import { FilterBar, useFilterNavigation } from '@/components/ui/filter-bar';
import { Select } from '@/components/ui/select';

import { eventTypeLabel } from './_lib/rules-model';

export interface EventTypeFilterProps {
  eventTypes: readonly string[];
  value: string | null;
  setId: string;
}

function EventSelect({ eventTypes, value }: Pick<EventTypeFilterProps, 'eventTypes' | 'value'>) {
  const navigation = useFilterNavigation();
  return (
    <Select
      name="event"
      aria-label="Kind of document"
      value={value ?? ''}
      onChange={(event) => {
        navigation.setParam('event', event.target.value);
        navigation.setParam('doc', undefined);
        navigation.setParam('q', undefined);
      }}
    >
      {eventTypes.map((eventType) => (
        <option key={eventType} value={eventType}>
          {eventTypeLabel(eventType)}
        </option>
      ))}
    </Select>
  );
}

export function EventTypeFilter({ eventTypes, value, setId }: EventTypeFilterProps) {
  return (
    <FilterBar preserve={{ set: setId }}>
      <EventSelect eventTypes={eventTypes} value={value} />
    </FilterBar>
  );
}
