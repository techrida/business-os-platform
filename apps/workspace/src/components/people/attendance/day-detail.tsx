import type { AttendanceDayDetailDto } from '@bos/contracts';
import Link from 'next/link';

import { Badge } from '@/components/ui/badge';
import { EventTimeline } from '@/components/ui/event-timeline';
import { FactList } from '@/components/ui/panel';
import { Panel } from '@/components/ui/panel';
import { Table, Td, Th } from '@/components/ui/table';

import {
  CHECKIN_DIRECTION_LABELS,
  CHECKIN_LOCATION_STATUS_LABELS,
  CHECKIN_PHOTO_STATUS_LABELS,
  CHECKIN_WORK_MODE_LABELS,
  formatCheckinTime,
} from '../labels/attendance-checkins';
import {
  ATTENDANCE_DAY_EXCEPTION_CODE_LABELS,
  ATTENDANCE_DAY_KIND_LABELS,
  ATTENDANCE_DAY_STATUS_LABELS,
} from '../labels/attendance-days';
import { badgeTone, sourceEvents, timeOrDash } from './attendance-views';

export interface DayDetailProps {
  day: AttendanceDayDetailDto;
}

export function DayDetail({ day }: DayDetailProps): React.JSX.Element {
  const facts = [
    {
      key: 'status',
      label: 'Status',
      value: <Badge tone={badgeTone(day.status)}>{ATTENDANCE_DAY_STATUS_LABELS[day.status]}</Badge>,
    },
    { key: 'kind', label: 'Day', value: ATTENDANCE_DAY_KIND_LABELS[day.dayKind] },
    { key: 'first-in', label: 'First in', value: timeOrDash(day.firstIn) },
    { key: 'last-out', label: 'Last out', value: timeOrDash(day.lastOut) },
    {
      key: 'worked',
      label: 'Worked',
      value: `${Math.floor(day.workedMinutes / 60)} h ${day.workedMinutes % 60} min`,
    },
    { key: 'late', label: 'Late', value: `${day.lateMinutes} min` },
    { key: 'early', label: 'Early', value: `${day.earlyMinutes} min` },
    { key: 'overtime', label: 'Overtime', value: `${day.overtimeMinutes} min` },
    {
      key: 'exceptions',
      label: 'Exceptions',
      value:
        day.exceptionCodes.length === 0
          ? 'None'
          : day.exceptionCodes.map((code) => ATTENDANCE_DAY_EXCEPTION_CODE_LABELS[code]).join(', '),
    },
    { key: 'period', label: 'Period', value: day.locked ? 'Locked' : 'Open' },
  ];

  return (
    <>
      <FactList facts={facts} />
      <Panel title="Punches">
        <EventTimeline
          label="Punches of this day"
          events={sourceEvents(day)}
          emptyText="No punches recorded."
        />
      </Panel>
      {day.checkins.length > 0 ? (
        <Panel title="Check-ins">
          <Table caption="Web check-ins">
            <thead>
              <tr>
                <Th>Time</Th>
                <Th>Direction</Th>
                <Th>Work mode</Th>
                <Th>Location</Th>
                <Th>Photo</Th>
                <Th>Note</Th>
              </tr>
            </thead>
            <tbody>
              {day.checkins.map((checkin) => {
                const hasCoordinates =
                  checkin.latitude !== undefined &&
                  checkin.latitude !== null &&
                  checkin.longitude !== undefined &&
                  checkin.longitude !== null;
                return (
                  <tr key={checkin.id}>
                    <Td>{formatCheckinTime(checkin.serverTime)}</Td>
                    <Td>{CHECKIN_DIRECTION_LABELS[checkin.direction]}</Td>
                    <Td>{CHECKIN_WORK_MODE_LABELS[checkin.workMode]}</Td>
                    <Td>
                      {CHECKIN_LOCATION_STATUS_LABELS[checkin.locationStatus]}
                      {hasCoordinates
                        ? ` (${checkin.latitude.toFixed(5)}, ${checkin.longitude.toFixed(5)})`
                        : ''}
                    </Td>
                    <Td>{CHECKIN_PHOTO_STATUS_LABELS[checkin.photoStatus]}</Td>
                    <Td>{checkin.note ?? '—'}</Td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
        </Panel>
      ) : null}
      {day.rawPunches && day.rawPunches.length > 0 ? (
        <Panel title="Device punches">
          <Table caption="Raw device punches">
            <thead>
              <tr>
                <Th>Time</Th>
                <Th>Device</Th>
                <Th>Type</Th>
              </tr>
            </thead>
            <tbody>
              {day.rawPunches.map((punch) => (
                <tr key={punch.id}>
                  <Td>{formatCheckinTime(punch.punchedAt)}</Td>
                  <Td>{punch.deviceName}</Td>
                  <Td>{punch.punchType ?? '—'}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        </Panel>
      ) : null}
      {day.corrections.length > 0 ? (
        <Panel title="Corrections">
          <ul>
            {day.corrections.map((correction) => (
              <li key={correction.id}>
                <Link href={`/attendance/corrections/${correction.id}`}>
                  {correction.number} ({correction.status})
                </Link>
              </li>
            ))}
          </ul>
        </Panel>
      ) : null}
    </>
  );
}
