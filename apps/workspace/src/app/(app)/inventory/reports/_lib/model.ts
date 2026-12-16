import type { InventoryReportName } from '@bos/contracts';

export interface ReportPageMeta {
  name: InventoryReportName;
  title: string;
  definition: string;
  filters: {
    asOf: boolean;
    dates: boolean;
    warehouse: boolean;
    category: boolean;
    item: boolean;
    withinDays: boolean;
  };
}

export const REPORT_PAGES: readonly ReportPageMeta[] = [
  {
    name: 'valuation',
    title: 'Stock valuation',
    definition: 'Quantity and value of stock by item and warehouse, as of a date.',
    filters: {
      asOf: true,
      dates: false,
      warehouse: true,
      category: true,
      item: true,
      withinDays: false,
    },
  },
  {
    name: 'movements',
    title: 'Stock movements',
    definition: 'Every stock movement in a period.',
    filters: {
      asOf: false,
      dates: true,
      warehouse: true,
      category: true,
      item: true,
      withinDays: false,
    },
  },
  {
    name: 'serials',
    title: 'Serial numbers',
    definition: 'Every serial-tracked unit with its status and place.',
    filters: {
      asOf: false,
      dates: false,
      warehouse: true,
      category: true,
      item: true,
      withinDays: false,
    },
  },
  {
    name: 'batches',
    title: 'Batches',
    definition: 'Every batch with its quantity and expiry date.',
    filters: {
      asOf: false,
      dates: false,
      warehouse: true,
      category: true,
      item: true,
      withinDays: false,
    },
  },
  {
    name: 'deliveries',
    title: 'Deliveries',
    definition: 'Delivery orders dispatched and delivered in a period.',
    filters: {
      asOf: false,
      dates: true,
      warehouse: true,
      category: true,
      item: true,
      withinDays: false,
    },
  },
  {
    name: 'returns',
    title: 'Returns',
    definition: 'Customer returns and returns to vendors in a period.',
    filters: {
      asOf: false,
      dates: true,
      warehouse: false,
      category: false,
      item: false,
      withinDays: false,
    },
  },
  {
    name: 'warranty',
    title: 'Warranty ending',
    definition: 'Delivered units whose customer or vendor warranty ends soon.',
    filters: {
      asOf: false,
      dates: false,
      warehouse: false,
      category: true,
      item: true,
      withinDays: true,
    },
  },
  {
    name: 'counts',
    title: 'Counts',
    definition: 'Each count with its variance in quantity, value and percent.',
    filters: {
      asOf: false,
      dates: true,
      warehouse: true,
      category: false,
      item: false,
      withinDays: false,
    },
  },
  {
    name: 'reorder',
    title: 'Reorder',
    definition: 'Items at or below their minimum, with quantity on order.',
    filters: {
      asOf: false,
      dates: false,
      warehouse: true,
      category: true,
      item: true,
      withinDays: false,
    },
  },
];

export function reportPageOf(name: string): ReportPageMeta | undefined {
  return REPORT_PAGES.find((page) => page.name === name);
}
