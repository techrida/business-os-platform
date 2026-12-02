'use client';

import { useEffect, useId, useRef, useState, type ReactNode } from 'react';

import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
import { PopoverContainerContext } from '@/components/ui/popover-container';

import styles from './portal-dialog.module.css';

interface PortalDialogProps {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  size?: 'default' | 'wide';
  /** Set false for a dialog holding input, so a stray click on the backdrop cannot discard it. Escape still closes. */
  closeOnOutsideClick?: boolean;
}

export function PortalDialog({ open, ...props }: PortalDialogProps) {
  return open ? <OpenDialog {...props} /> : null;
}

function OpenDialog({
  onClose,
  title,
  description,
  children,
  footer,
  size = 'default',
  closeOnOutsideClick = true,
}: Omit<PortalDialogProps, 'open'>) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [panel, setPanel] = useState<HTMLDivElement | null>(null);
  const titleId = useId();
  const descriptionId = useId();

  useEffect(() => {
    const element = dialog.current!;
    const previousFocus = document.activeElement;
    element.showModal();
    return () => {
      element.close();
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus();
    };
  }, []);

  return (
    <dialog
      ref={dialog}
      className={styles.dialog}
      data-size={size}
      aria-labelledby={titleId}
      aria-describedby={description ? descriptionId : undefined}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClose={(event) => {
        if (!event.currentTarget.open) onClose();
      }}
      onClick={(event) => {
        if (closeOnOutsideClick && event.target === event.currentTarget) onClose();
      }}
    >
      <div ref={setPanel} className={styles.panel}>
        <header className={styles.header}>
          <div>
            <h2 id={titleId}>{title}</h2>
            {description && <p id={descriptionId}>{description}</p>}
          </div>
          <Button variant="ghost" size="small" onClick={onClose} aria-label="Close dialog">
            <Icon name="x" size={18} />
          </Button>
        </header>
        <PopoverContainerContext.Provider value={panel ?? undefined}>
          <div className={styles.body}>{children}</div>
          {footer && <footer className={styles.footer}>{footer}</footer>}
        </PopoverContainerContext.Provider>
      </div>
    </dialog>
  );
}
