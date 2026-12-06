'use client';

export interface CameraCaptureProps {
  label: string;
  facing: 'user' | 'environment';
  allowFilePick: boolean;
  onCapture: (file: File) => void | Promise<void>;
  disabled?: boolean | undefined;
}

/**
 * Takes a photo with the phone's own camera (a file input with `capture`, no live preview) or, when allowed, picks a
 * picture file. The picture is shrunk with `shrinkImage` before `onCapture` gets it.
 */
export function CameraCapture(_props: CameraCaptureProps): React.JSX.Element {
  throw new Error('not implemented');
}
