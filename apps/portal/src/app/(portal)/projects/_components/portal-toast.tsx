'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';

import styles from './portal-toast.module.css';

const icons = {
  success: 'check-circle',
  error: 'x-circle',
  info: 'info',
  warning: 'alert-triangle',
} as const;

export interface PortalToast {
  id: number;
  status: keyof typeof icons;
  message: string;
}

export function usePortalToasts() {
  const [toasts, setToasts] = useState<PortalToast[]>([]);
  const nextId = useRef(0);
  const addToast = useCallback((status: PortalToast['status'], message: string) => {
    const toast = { id: ++nextId.current, status, message };
    setToasts((items) => [...items, toast]);
  }, []);
  const dismissToast = useCallback((id: number) => {
    setToasts((items) => items.filter((item) => item.id !== id));
  }, []);
  return { toasts, addToast, dismissToast };
}

type Dismiss = (id: number) => void;

function ToastItem({ toast, onDismiss }: { toast: PortalToast; onDismiss: Dismiss }) {
  useEffect(() => {
    const timer = window.setTimeout(() => onDismiss(toast.id), 5000);
    return () => window.clearTimeout(timer);
  }, [toast.id, onDismiss]);

  return (
    <li className={styles.toast} data-status={toast.status}>
      <Icon name={icons[toast.status]} className={styles.icon} />
      <span role={toast.status === 'error' ? 'alert' : 'status'}>{toast.message}</span>
      <Button
        variant="ghost"
        size="small"
        onClick={() => onDismiss(toast.id)}
        aria-label="Dismiss notification"
      >
        <Icon name="x" size={16} />
      </Button>
    </li>
  );
}

export function PortalToastRegion({
  toasts,
  onDismiss,
}: {
  toasts: readonly PortalToast[];
  onDismiss: Dismiss;
}) {
  return (
    <ul className={styles.region} aria-label="Notifications">
      {toasts.map((toast) => (
        <ToastItem key={toast.id} toast={toast} onDismiss={onDismiss} />
      ))}
    </ul>
  );
}
