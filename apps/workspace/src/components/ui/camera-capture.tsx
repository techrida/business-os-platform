'use client';

import { useRef, useState, type ChangeEvent } from 'react';

import { Button } from './button';
import styles from './camera-capture.module.css';
import { ImageRefusal, shrinkImage } from './image-resize';

export interface CameraCaptureProps {
  label: string;
  facing: 'user' | 'environment';
  allowFilePick: boolean;
  onCapture: (file: File) => void | Promise<void>;
  disabled?: boolean | undefined;
}

const CAMERA_BLOCKED = 'The camera is blocked. Allow it in the browser, or choose a file.';

/**
 * Takes a photo with the phone's own camera (a file input with `capture`, no live preview) or, when allowed, picks a
 * picture file. The picture is shrunk with `shrinkImage` before `onCapture` gets it.
 */
export function CameraCapture({
  label,
  facing,
  allowFilePick,
  onCapture,
  disabled,
}: CameraCaptureProps) {
  const cameraRef = useRef<HTMLInputElement>(null);
  const pickRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [taken, setTaken] = useState(false);
  const noCamera =
    typeof window !== 'undefined' && !('mediaDevices' in navigator) && !allowFilePick;

  async function handle(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      const shrunk = await shrinkImage(file);
      await onCapture(shrunk);
      setTaken(true);
    } catch (e) {
      setError(e instanceof ImageRefusal ? e.message : 'The photo could not be used. Try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <fieldset className={styles.capture}>
      <legend className={styles.legend}>{label}</legend>
      <input
        ref={cameraRef}
        type="file"
        accept="image/*"
        capture={facing}
        hidden
        onChange={(e) => void handle(e)}
      />
      {allowFilePick ? (
        <input
          ref={pickRef}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          hidden
          onChange={(e) => void handle(e)}
        />
      ) : null}
      <div className={styles.buttons}>
        <Button onClick={() => cameraRef.current?.click()} disabled={disabled || busy || noCamera}>
          {taken ? 'Retake' : 'Take photo'}
        </Button>
        {allowFilePick ? (
          <Button
            variant="secondary"
            onClick={() => pickRef.current?.click()}
            disabled={disabled || busy}
          >
            Choose a file
          </Button>
        ) : null}
      </div>
      {noCamera ? <p className={styles.hint}>{CAMERA_BLOCKED}</p> : null}
      {error ? (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      ) : null}
    </fieldset>
  );
}
