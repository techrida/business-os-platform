'use client';

import { useEffect, useRef, useState } from 'react';
import { CheckIcon, CopyIcon } from './icons';
import styles from './mcp.module.css';

export interface CopyButtonProps {
  text: string;
  label?: string;
  copiedLabel?: string;
  variant?: 'primary' | 'secondary';
  compact?: boolean;
  className?: string;
  ariaLabel?: string;
}

type CopyStatus = 'idle' | 'copied' | 'failed';

function fallbackCopy(value: string): boolean {
  try {
    const textarea = document.createElement('textarea');
    textarea.value = value;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.top = '-9999px';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.focus();
    textarea.select();
    const copied = document.execCommand('copy');
    document.body.removeChild(textarea);
    return copied;
  } catch {
    return false;
  }
}

export function CopyButton({
  text,
  label = 'Copy',
  copiedLabel = 'Copied!',
  variant = 'secondary',
  compact = false,
  className,
  ariaLabel,
}: CopyButtonProps) {
  const [status, setStatus] = useState<CopyStatus>('idle');
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timeoutRef.current) clearTimeout(timeoutRef.current);
    };
  }, []);

  async function handleCopy() {
    let copied = false;
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(text);
        copied = true;
      }
    } catch {
      copied = false;
    }
    if (!copied) copied = fallbackCopy(text);

    setStatus(copied ? 'copied' : 'failed');
    if (timeoutRef.current) clearTimeout(timeoutRef.current);
    timeoutRef.current = setTimeout(() => setStatus('idle'), 2000);
  }

  const variantClass =
    variant === 'primary' ? styles.copyButtonPrimary : styles.copyButtonSecondary;
  const statusClass =
    status === 'copied'
      ? styles.copyButtonCopied
      : status === 'failed'
        ? styles.copyButtonFailed
        : '';

  return (
    <button
      type="button"
      onClick={() => void handleCopy()}
      className={[
        styles.copyButton,
        variantClass,
        compact ? styles.copyButtonCompact : '',
        statusClass,
        className ?? '',
      ]
        .filter(Boolean)
        .join(' ')}
      aria-label={ariaLabel ?? (status === 'copied' ? copiedLabel : label)}
    >
      {status === 'copied' ? (
        <CheckIcon className={styles.copyButtonIcon} />
      ) : (
        <CopyIcon className={styles.copyButtonIcon} />
      )}
      <span className={styles.copyButtonLabel} aria-live="polite">
        {status === 'copied' ? copiedLabel : status === 'failed' ? 'Copy failed' : label}
      </span>
    </button>
  );
}
