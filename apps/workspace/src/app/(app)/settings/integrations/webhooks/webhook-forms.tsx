'use client';

import { useActionState, useId, useRef, useState, useTransition } from 'react';

import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { ConfirmDialog, Dialog, DialogClose } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/field';
import { toast } from '@/components/ui/toast';

import { FormStatus } from '../../ui';
import { TokenOnce } from '../_components/token-once';
import area from '../integrations.module.css';
import {
  addWebhookAction,
  deleteWebhookAction,
  pauseWebhookAction,
  replayDeliveryAction,
  resumeWebhookAction,
  sendWebhookTestAction,
} from './actions';
import {
  DELETE_EXPLAINED,
  NO_EVENT_TYPES,
  RESUME_EXPLAINED,
  SECRET_NOTICE,
  WEBHOOK_EVENTS_MAX,
  WEBHOOK_NAME_MAX,
  WEBHOOK_URL_MAX,
} from './copy';
import type { EventChoice } from './labels';
import { ADD_WEBHOOK_IDLE } from './state';

/** The header button that opens the Add dialog. Every opening mounts a fresh dialog with a new form key. */
export function AddWebhookButton({ eventTypes }: { eventTypes: readonly EventChoice[] }) {
  throw new Error('not implemented');
}

export function SendTestButton({ id, name }: { id: string; name: string }) {
  throw new Error('not implemented');
}

export function PauseButton({ id, name, version }: { id: string; name: string; version: number }) {
  throw new Error('not implemented');
}

export function ResumeButton({ id, name, version }: { id: string; name: string; version: number }) {
  throw new Error('not implemented');
}

export function DeleteWebhookButton({ id, name }: { id: string; name: string }) {
  throw new Error('not implemented');
}

export function ReplayButton({
  subscriptionId,
  deliveryId,
  label,
}: {
  subscriptionId: string;
  deliveryId: string;
  label: string;
}) {
  throw new Error('not implemented');
}
