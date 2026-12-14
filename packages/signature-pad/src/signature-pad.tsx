'use client';

import { useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import type * as React from 'react';

import './signature-pad.css';

export interface SignaturePadProps {
  /** A PNG of the drawing after each stroke; null after Clear. */
  onChange: (png: Blob | null) => void;
  disabled?: boolean;
}

export function SignaturePad({ onChange, disabled = false }: SignaturePadProps): React.JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false);
  const [empty, setEmpty] = useState(true);

  const coordinates = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const canvas = event.currentTarget;
    const rect = canvas.getBoundingClientRect();
    const cssWidth = rect.width || canvas.width;
    const cssHeight = rect.height || canvas.height;
    return {
      x: (event.clientX - rect.left) * (canvas.width / cssWidth),
      y: (event.clientY - rect.top) * (canvas.height / cssHeight),
    };
  };

  const handlePointerDown = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (disabled) return;
    const canvas = event.currentTarget;
    const context = canvas.getContext('2d');
    if (!context) return;
    canvas.setPointerCapture(event.pointerId);
    const point = coordinates(event);
    context.lineWidth = 2.5;
    context.lineCap = 'round';
    context.strokeStyle = '#111';
    context.beginPath();
    context.moveTo(point.x, point.y);
    drawing.current = true;
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (disabled || !drawing.current) return;
    const context = event.currentTarget.getContext('2d');
    if (!context) return;
    const point = coordinates(event);
    context.lineTo(point.x, point.y);
    context.stroke();
  };

  const finishStroke = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (disabled || !drawing.current) return;
    drawing.current = false;
    setEmpty(false);
    event.currentTarget.toBlob((png) => onChange(png), 'image/png');
  };

  const clear = () => {
    if (disabled) return;
    const canvas = canvasRef.current;
    const context = canvas?.getContext('2d');
    if (canvas && context) context.clearRect(0, 0, canvas.width, canvas.height);
    drawing.current = false;
    setEmpty(true);
    onChange(null);
  };

  return (
    <div className="bos-signature-pad">
      <canvas
        ref={canvasRef}
        width={600}
        height={200}
        aria-label="Signature drawing area"
        className="bos-signature-pad__canvas"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={finishStroke}
        onPointerLeave={finishStroke}
      />
      <button
        type="button"
        className="bos-signature-pad__clear"
        disabled={disabled || empty}
        onClick={clear}
      >
        Clear
      </button>
    </div>
  );
}
