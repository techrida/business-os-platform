import type { CheckinLocationInput } from '@bos/contracts';

import { LOCATION_NOT_COLLECTED, LOCATION_REQUIRED } from '../labels/attendance-checkins';
import styles from './check-in.module.css';

export type ClientLocation = { status: 'pending' } | CheckinLocationInput;

export interface LocationStateProps {
  location: ClientLocation;
  collects: boolean;
  required: boolean;
}

export function LocationState(_props: LocationStateProps): React.JSX.Element {
  void LOCATION_NOT_COLLECTED;
  void LOCATION_REQUIRED;
  void styles;
  throw new Error('not implemented');
}
