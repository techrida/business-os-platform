import type { Metadata } from 'next';
import Link from 'next/link';

import { Badge } from '@/components/ui/badge';
import { Breadcrumb, Page, PageHeader } from '@/components/ui/page';
import { EmptyState } from '@/components/ui/empty-state';
import { CellTitle, Table, Td, Th } from '@/components/ui/table';
import { listWebhooks } from '@/lib/api-webhooks';
import { getPermissionCheck } from '@/lib/live-permissions';

import { BackToSettings } from '../../_components/back-link';
import styles from '../../_components/settings.module.css';
import admin from '../../admin.module.css';
import { formatInstant } from '../../format';
import { requireSection } from '../../guard';
import { section } from '../../section';
import { SectionError } from '../../ui';
import area from '../integrations.module.css';
import { DELIVERY_STATUS, SUBSCRIPTION_STATUS, eventChoices } from './labels';
import {
  AddWebhookButton,
  DeleteWebhookButton,
  PauseButton,
  ResumeButton,
  SendTestButton,
} from './webhook-forms';

export const metadata: Metadata = { title: 'Webhooks · Business OS' };
export const dynamic = 'force-dynamic';

const PATH = '/settings/integrations/webhooks';

export default async function WebhooksPage() {
  throw new Error('not implemented');
}
