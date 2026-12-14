import type { CheckinLocationInput } from '@bos/contracts';

import { LOCATION_NOT_COLLECTED, LOCATION_REQUIRED } from '../labels/attendance-checkins';
import styles from './check-in.module.css';

export type ClientLocation = { status: 'pending' } | CheckinLocationInput;

export interface LocationStateProps {
  location: ClientLocation;
  collects: boolean;
  required: boolean;
}

export function LocationState({
  location,
  collects,
  required,
}: LocationStateProps): React.JSX.Element {
  let status: string;
  if (!collects) {
    status = LOCATION_NOT_COLLECTED;
  } else if (location.status === 'pending') {
    status = 'Finding your location…';
  } else if (location.status === 'captured') {
    status = `Location captured${location.accuracyM === null ? '' : ` (about ${Math.round(location.accuracyM)} m)`}`;
  } else if (location.status === 'denied') {
    status = required ? LOCATION_REQUIRED : 'Location denied';
  } else {
    status = required ? LOCATION_REQUIRED : 'Location unavailable';
  }

  return (
    <p role="status" className={styles.state}>
      <strong>Location</strong> {status}
    </p>
  );
}
