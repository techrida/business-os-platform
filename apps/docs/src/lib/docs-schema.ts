import { z } from 'zod';

export const DOC_TYPES = ['overview', 'how-to', 'quickstart', 'portal', 'reference'] as const;
export type DocType = (typeof DOC_TYPES)[number];

export const DOC_APPS = ['workspace', 'portal-customer', 'portal-vendor', 'shared'] as const;
export type DocApp = (typeof DOC_APPS)[number];

export const DOC_MODULES = [
  'getting-started',
  'work',
  'crm',
  'sales',
  'purchasing',
  'inventory',
  'projects',
  'people',
  'finance',
  'insights',
  'settings',
  'portal',
] as const;
export type DocModule = (typeof DOC_MODULES)[number];

export const DOC_ROLES = [
  'all-staff',
  'founder',
  'management',
  'finance',
  'accountant',
  'sales',
  'marketing',
  'pmo',
  'operations_head',
  'procurement',
  'warehouse',
  'operations_officer',
  'hr',
  'customer_admin',
  'customer_user',
  'vendor_user',
] as const;
export type DocRole = (typeof DOC_ROLES)[number];

export const ROLE_LABELS: Record<DocRole, string> = {
  'all-staff': 'All Staff',
  founder: 'Founder',
  management: 'Management',
  finance: 'Finance',
  accountant: 'Accountant',
  sales: 'Sales',
  marketing: 'Marketing',
  pmo: 'PMO',
  operations_head: 'Operations Head',
  procurement: 'Procurement',
  warehouse: 'Warehouse',
  operations_officer: 'Operations Officer',
  hr: 'HR',
  customer_admin: 'Customer Admin',
  customer_user: 'Customer User',
  vendor_user: 'Vendor User',
};

export const MODULE_LABELS: Record<DocModule, string> = {
  'getting-started': 'Getting Started',
  work: 'Work',
  crm: 'CRM',
  sales: 'Sales',
  purchasing: 'Purchasing',
  inventory: 'Inventory',
  projects: 'Projects',
  people: 'People',
  finance: 'Finance',
  insights: 'Insights',
  settings: 'Settings',
  portal: 'Portal Guides',
};

export const AnnotationBoxSchema = z.object({
  id: z.string().min(1),
  stepNumber: z.number().int().min(1).max(99).optional(),
  label: z.string().min(1).max(80),
  /** Percentage coordinates (0–100) relative to image dimensions */
  xPct: z.number().min(0).max(100),
  yPct: z.number().min(0).max(100),
  wPct: z.number().min(0.5).max(100),
  hPct: z.number().min(0.5).max(100),
  /** Optional arrow direction pointing into the ring */
  arrow: z.enum(['none', 'top', 'right', 'bottom', 'left']).default('none'),
  /** Use subtle 22% slate spotlight scrim only on dense tables/menus */
  spotlight: z.boolean().default(false),
});
export type AnnotationBox = z.infer<typeof AnnotationBoxSchema>;

export const ShotSpecSchema = z.object({
  id: z.string().min(1),
  src: z.string().min(1),
  alt: z.string().min(5),
  caption: z.string().optional(),
  width: z.number().int().positive().default(1280),
  height: z.number().int().positive().default(720),
  spotlightScrim: z.boolean().default(false),
  annotations: z.array(AnnotationBoxSchema).default([]),
});
export type ShotSpec = z.infer<typeof ShotSpecSchema>;

export const DemoChapterSchema = z.object({
  step: z.number().int().min(1),
  label: z.string().min(2).max(48),
  startSec: z.number().min(0),
});
export type DemoChapter = z.infer<typeof DemoChapterSchema>;

export const WorkflowDemoSpecSchema = z.object({
  webmSrc: z.string().optional(),
  mp4Src: z.string().optional(),
  posterSrc: z.string().optional(),
  durationSec: z.number().min(1).max(60).default(12),
  caption: z.string().optional(),
  chapters: z.array(DemoChapterSchema).default([]),
});
export type WorkflowDemoSpec = z.infer<typeof WorkflowDemoSpecSchema>;

export const StepItemSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(3).max(120),
  summary: z.string().min(5),
  uiTargets: z.array(z.string()).default([]),
  callout: z
    .object({
      tone: z.enum(['info', 'warning', 'success', 'error']),
      title: z.string().optional(),
      body: z.string().min(3),
    })
    .optional(),
  shot: ShotSpecSchema.optional(),
});
export type StepItem = z.infer<typeof StepItemSchema>;

export const StateFlowNodeSchema = z.object({
  label: z.string().min(1),
  tone: z.enum(['neutral', 'info', 'success', 'warning', 'error']).default('neutral'),
  branch: z.enum(['main', 'exception']).default('main'),
  note: z.string().optional(),
});
export type StateFlowNode = z.infer<typeof StateFlowNodeSchema>;

export const RolePermissionRowSchema = z.object({
  role: z.enum(DOC_ROLES),
  view: z.boolean().default(false),
  create: z.boolean().default(false),
  approve: z.boolean().default(false),
  note: z.string().optional(),
});
export type RolePermissionRow = z.infer<typeof RolePermissionRowSchema>;

export const BlockedIssueSchema = z.object({
  question: z.string().min(4),
  answer: z.string().min(5),
});
export type BlockedIssue = z.infer<typeof BlockedIssueSchema>;

export const RelatedLinkSchema = z.object({
  slug: z.string().min(1),
  title: z.string().min(3),
  type: z.enum(DOC_TYPES),
  estimatedMinutes: z.number().int().min(1).max(60).optional(),
  description: z.string().optional(),
});
export type RelatedLink = z.infer<typeof RelatedLinkSchema>;

export const DocFrontmatterSchema = z.object({
  slug: z.string().min(1),
  title: z.string().min(4).max(100),
  shortTitle: z.string().max(40).optional(),
  description: z.string().min(12).max(220),
  type: z.enum(DOC_TYPES),
  app: z.enum(DOC_APPS),
  module: z.enum(DOC_MODULES),
  roles: z.array(z.enum(DOC_ROLES)).min(1),
  estimatedMinutes: z.number().int().min(1).max(45).optional(),
  appRoute: z.string().optional(),
  sidebarPath: z.string().optional(),
  permissions: z.array(z.string()).default([]),
  prerequisites: z.array(z.string()).default([]),
  keywords: z.array(z.string()).default([]),
  lastVerified: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  order: z.number().int().default(100),
  status: z.enum(['published', 'draft']).default('published'),
  mediaStatus: z.enum(['text-only', 'screenshots', 'full-media']).default('text-only'),
});
export type DocFrontmatter = z.infer<typeof DocFrontmatterSchema>;

export const DocRecordSchema = z.object({
  frontmatter: DocFrontmatterSchema,
  /** Optional rich prose markdown sections */
  bodyMarkdown: z.string().default(''),
  /** Overview archetype fields */
  atAGlance: z
    .object({
      where: z.string(),
      who: z.string(),
      connectsTo: z.string(),
    })
    .optional(),
  anatomyShot: ShotSpecSchema.optional(),
  stateFlow: z.array(StateFlowNodeSchema).default([]),
  roleMatrix: z.array(RolePermissionRowSchema).default([]),
  makerCheckerNote: z.string().optional(),
  keyRules: z.array(z.object({ title: z.string(), body: z.string() })).default([]),
  /** How-To archetype fields */
  demo: WorkflowDemoSpecSchema.optional(),
  steps: z.array(StepItemSchema).default([]),
  outcome: z
    .object({
      stateChange: z.string(),
      toastCopy: z.string().optional(),
      redirectPath: z.string().optional(),
      downstreamEffects: z.array(z.string()).default([]),
    })
    .optional(),
  blockedIssues: z.array(BlockedIssueSchema).default([]),
  /** Quickstart archetype fields */
  checklist: z
    .array(
      z.object({
        id: z.string(),
        title: z.string(),
        href: z.string(),
        summary: z.string(),
      }),
    )
    .default([]),
  handoffs: z
    .object({
      from: z.array(z.string()).default([]),
      to: z.array(z.string()).default([]),
    })
    .optional(),
  /** Portal archetype fields */
  portalScope: z
    .object({
      canDo: z.array(z.string()).default([]),
      staysInternal: z.array(z.string()).default([]),
    })
    .optional(),
  /** Shared bottom links */
  related: z.array(RelatedLinkSchema).default([]),
});
export type DocRecord = z.infer<typeof DocRecordSchema>;

export interface TocHeading {
  id: string;
  title: string;
  depth: 2 | 3;
}
