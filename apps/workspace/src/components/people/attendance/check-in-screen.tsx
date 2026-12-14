'use client';

import {
  CHECKIN_WORK_MODES,
  type AttendanceCheckinDto,
  type AttendanceTodayDto,
  type CheckinWorkMode,
  type CreateCheckinBody,
} from '@bos/contracts';
import Image from 'next/image';
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';

import {
  acceptConsentAction,
  checkInAction,
  withdrawConsentAction,
} from '@/app/(app)/attendance/check-in/actions';
import { Button } from '@/components/ui/button';
import { CameraCapture } from '@/components/ui/camera-capture';
import { ConfirmDialog } from '@/components/ui/dialog';
import { Field, Select, Textarea } from '@/components/ui/field';
import { PhoneTaskLayout } from '@/components/ui/phone-task-layout';
import {
  CHECKIN_DIRECTION_LABELS,
  CHECKIN_WORK_MODE_LABELS,
  LOCATION_REQUIRED,
  NOT_RECORDED,
  PHOTO_NOT_COLLECTED,
  formatCheckinTime,
} from '../labels/attendance-checkins';
import { ConsentPanel } from './consent-panel';
import { LocationState, type ClientLocation } from './location-state';
import styles from './check-in.module.css';

export interface CheckInScreenProps {
  today: AttendanceTodayDto;
}

export function CheckInScreen({ today }: CheckInScreenProps): React.JSX.Element {
  const router = useRouter();
  const [location, setLocation] = useState<ClientLocation>(() =>
    today.collectsLocation ? { status: 'pending' } : { status: 'not_collected' },
  );
  const [photo, setPhoto] = useState<File | null>(null);
  const [photoUrl, setPhotoUrl] = useState<string | null>(null);
  const [workMode, setWorkMode] = useState<CheckinWorkMode>('office');
  const [note, setNote] = useState('');
  const [attemptKey, setAttemptKey] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [done, setDone] = useState<AttendanceCheckinDto | null>(null);
  const [photoFailed, setPhotoFailed] = useState(false);

  useEffect(() => {
    if (!today.collectsLocation) return;
    if (!navigator.geolocation) {
      let active = true;
      queueMicrotask(() => {
        if (active) setLocation({ status: 'unavailable' });
      });
      return () => {
        active = false;
      };
    }
    let active = true;
    navigator.geolocation.getCurrentPosition(
      (position) =>
        active &&
        setLocation({
          status: 'captured',
          latitude: position.coords.latitude,
          longitude: position.coords.longitude,
          accuracyM: position.coords.accuracy ?? null,
        }),
      (error) => active && setLocation({ status: error.code === 1 ? 'denied' : 'unavailable' }),
      { enableHighAccuracy: true, timeout: 10_000, maximumAge: 0 },
    );
    return () => {
      active = false;
    };
  }, [today.collectsLocation]);

  useEffect(() => {
    if (photoUrl === null) return;
    const url = photoUrl;
    return () => URL.revokeObjectURL(url);
  }, [photoUrl]);

  const direction = today.state === 'checked_in' ? 'out' : 'in';
  const statusLine = done
    ? `${done.direction === 'in' ? 'Checked in' : 'Checked out'} at ${formatCheckinTime(done.serverTime)}.`
    : today.state === 'not_checked_in'
      ? 'Not checked in'
      : `${today.state === 'checked_in' ? 'Checked in' : 'Checked out'} at ${formatCheckinTime(today.lastCheckin!.serverTime)}`;

  async function agree() {
    const { consent } = today;
    if (consent.consentVersion === null || consent.textSha256 === null) return;
    setBusy(true);
    setMessage(null);
    try {
      const result = await acceptConsentAction(consent.consentVersion, consent.textSha256);
      if (result.status === 'error') {
        setMessage(result.message);
        if (result.message === 'The check-in terms changed. Read them again.') router.refresh();
      } else {
        router.refresh();
      }
    } catch {
      setMessage('Not saved. Try again.');
    } finally {
      setBusy(false);
    }
  }

  async function sendPhoto(checkin: AttendanceCheckinDto) {
    if (photo === null) return;
    setPhotoFailed(false);
    try {
      const response = await fetch(`/api/attendance/checkins/${checkin.id}/photo`, {
        method: 'POST',
        headers: {
          'content-type': photo.type || 'image/jpeg',
          'x-file-name': encodeURIComponent(photo.name || 'selfie.jpg'),
        },
        body: photo,
      });
      setPhotoFailed(!response.ok);
    } catch {
      setPhotoFailed(true);
    }
  }

  async function submit() {
    const key = attemptKey ?? crypto.randomUUID();
    setAttemptKey(key);
    setBusy(true);
    setMessage(null);
    const body: CreateCheckinBody = {
      direction,
      clientTime: new Date().toISOString(),
      workMode,
      location: location.status === 'pending' ? { status: 'unavailable' } : location,
      note: note.trim() === '' ? null : note.trim(),
    };
    try {
      let result;
      try {
        result = await checkInAction(body, key);
      } catch {
        setMessage(NOT_RECORDED);
        return;
      }
      if (result.status === 'error') {
        setMessage(result.message);
        if (!result.retry) setAttemptKey(null);
        return;
      }
      setDone(result.checkin);
      setAttemptKey(null);
      if (today.collectsPhoto && photo) await sendPhoto(result.checkin);
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  async function withdraw() {
    try {
      const result = await withdrawConsentAction();
      if (result.status === 'error') {
        setMessage(result.message);
        return false;
      }
      router.refresh();
    } catch {
      setMessage('Not saved. Try again.');
      return false;
    }
  }

  if (!today.consent.accepted) {
    return (
      <PhoneTaskLayout
        title="Check in"
        backHref="/"
        primaryAction={
          <Button onClick={() => void agree()} disabled={busy}>
            I agree
          </Button>
        }
      >
        <ConsentPanel text={today.consent.text ?? ''} version={today.consent.consentVersion ?? 0} />
        {message ? <p role="alert">{message}</p> : null}
      </PhoneTaskLayout>
    );
  }

  const blocked =
    today.collectsPhoto && photo === null
      ? 'Take a photo first'
      : location.status === 'pending'
        ? 'Finding your location'
        : today.collectsLocation && today.policy.locationRequired && location.status !== 'captured'
          ? LOCATION_REQUIRED
          : null;

  return (
    <PhoneTaskLayout
      title={direction === 'in' ? 'Check in' : 'Check out'}
      backHref="/"
      primaryAction={
        <Button
          onClick={() => void submit()}
          disabled={busy || blocked !== null}
          disabledReason={busy ? undefined : (blocked ?? undefined)}
        >
          {CHECKIN_DIRECTION_LABELS[direction]}
        </Button>
      }
    >
      <p role="status" className={styles.state}>
        {statusLine}
      </p>
      <LocationState
        location={location}
        collects={today.collectsLocation}
        required={today.policy.locationRequired}
      />
      {today.collectsPhoto ? (
        <>
          <CameraCapture
            label="Selfie"
            facing="user"
            allowFilePick={false}
            onCapture={(file) => {
              setPhoto(file);
              setPhotoUrl(URL.createObjectURL(file));
              setPhotoFailed(false);
            }}
            disabled={busy}
          />
          {photoUrl ? (
            <Image
              src={photoUrl}
              width={160}
              height={160}
              unoptimized
              alt="Your selfie"
              className={styles.preview}
            />
          ) : null}
        </>
      ) : (
        <p className={styles.muted}>{PHOTO_NOT_COLLECTED}</p>
      )}
      <Field label="Work mode">
        {(control) => (
          <Select
            {...control}
            name="workMode"
            value={workMode}
            options={CHECKIN_WORK_MODES.map((mode) => ({
              value: mode,
              label: CHECKIN_WORK_MODE_LABELS[mode],
            }))}
            onChange={(event) => setWorkMode(event.target.value as CheckinWorkMode)}
          />
        )}
      </Field>
      <Field label="Note" optional>
        {(control) => (
          <Textarea
            {...control}
            name="note"
            maxLength={500}
            rows={2}
            value={note}
            onChange={(event) => setNote(event.target.value)}
          />
        )}
      </Field>
      {message ? <p role="alert">{message}</p> : null}
      {photoFailed && done ? (
        <div>
          <p role="status">Checked in. The photo was not sent.</p>
          <Button variant="secondary" onClick={() => void sendPhoto(done)}>
            Send photo again
          </Button>
        </div>
      ) : null}
      <ConfirmDialog
        trigger={<Button variant="ghost">Withdraw consent</Button>}
        title="Withdraw consent?"
        description="You cannot check in on the web until you agree again."
        confirmLabel="Withdraw"
        destructive
        onConfirm={withdraw}
      />
    </PhoneTaskLayout>
  );
}
