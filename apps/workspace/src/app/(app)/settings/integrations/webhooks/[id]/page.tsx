import { DEFAULT_ROWS, ROWS_OPTIONS, pageWindow } from '@bos/contracts';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { z } from 'zod';

import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { LinkButton } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Breadcrumb, Page, PageHeader } from '@/components/ui/page';
import { Panel } from '@/components/ui/panel';
import { TabNav } from '@/components/ui/tab-nav';
import { CellTitle, Table, Td, Th } from '@/components/ui/table';
import { listWebhookDeliveries, listWebhooks } from '@/lib/api-webhooks';
import { readList, type RawParams } from '@/lib/list-params';
import { getPermissionCheck } from '@/lib/live-permissions';

import { ListPager } from '../../../../invoices/_components/list-pager';
import { BackToSettings } from '../../../_components/back-link';
import styles from '../../../_components/settings.module.css';
import admin from '../../../admin.module.css';
import { formatInstant } from '../../../format';
import { requireSection } from '../../../guard';
import { section } from '../../../section';
import { SectionError } from '../../../ui';
import area from '../../integrations.module.css';
import { DELIVERY_STATUS, SUBSCRIPTION_STATUS } from '../labels';
import { ReplayButton } from '../webhook-forms';

export const metadata: Metadata = { title: 'Webhook deliveries · Business OS' };
export const dynamic = 'force-dynamic';

const PATH = '/settings/integrations/webhooks';
const LIST = {
  search: false,
  single: { status: ['dead'] },
  rows: { allowed: ROWS_OPTIONS, default: DEFAULT_ROWS },
} as const;

export default async function WebhookDeliveriesPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<RawParams>;
}) {
  throw new Error('not implemented');
}
