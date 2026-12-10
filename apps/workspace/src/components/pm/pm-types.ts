import type {
  MilestoneDto,
  PmCycleDto,
  PmLabelDto,
  PmSavedViewDto,
  PmStateDto,
  PmWorkItemDto,
  ProjectDto,
} from '@bos/contracts';
import type * as api from '@/lib/api-pm';

export type {
  MilestoneDto,
  PmCycleDto,
  PmLabelDto,
  PmLayout,
  PmPriority,
  PmRelationType,
  PmSavedViewDto,
  PmStateDto,
  PmWorkItemDto,
  ProjectDto,
} from '@bos/contracts';
export type {
  PmTeamMember,
  PmPortalCommentDto as PmPortalComment,
  PmWorkItemCommentDto as PmWorkItemComment,
  PmWorkItemRelationDto as PmWorkItemRelation,
} from '@/lib/api-pm';

export type PmUploadedFile = ReturnType<typeof api.pmFileView>;
export type PmSharedDocumentItem = Awaited<ReturnType<typeof api.hydrateSharedDocuments>>[number];
export type PmBillingScheduleLine = NonNullable<
  Awaited<ReturnType<typeof api.getProjectBillingSchedule>>
>[number];

export interface PmCapabilities {
  currentUserId: string;
  isProjectManager: boolean;
  projectEditable: boolean;
  canWriteWorkItems: boolean;
  canProgressWorkItems: boolean;
  canMoveWorkItems: boolean;
  /** Assigning on create needs assign reach; changing existing assignees additionally needs the PM. */
  canAssignOnCreate: boolean;
  canAssignWorkItems: boolean;
  canWriteViews: boolean;
  canWriteMilestones: boolean;
  canWriteCycles: boolean;
  /**
   * Which work items take this user's files (`documents.upload`, then the pm_work_item owner rule): every item for a
   * `pm.work_item.progress` grant at `all`; for a narrower one, only items of a project they manage or items they are
   * assigned to. Decide one item with `canUploadToWorkItem`.
   */
  workItemUploads: 'every_item' | 'own_items' | 'none';
  /** Upload a project file to share with the customer: also the `project.milestone.write` owner rule. */
  canShareDocuments: boolean;
}

export interface PmDisplayProperties {
  key: boolean;
  state: boolean;
  priority: boolean;
  assignees: boolean;
  labels: boolean;
  cycle: boolean;
  milestone: boolean;
  startDate: boolean;
  targetDate: boolean;
}

export type PmFilterState = PmSavedViewDto['displayFilters'] & {
  query: string;
  filters: PmSavedViewDto['filters'];
  displayProperties: PmDisplayProperties;
};

export interface PmBoardInitialData {
  project: ProjectDto;
  workItems: PmWorkItemDto[];
  states: PmStateDto[];
  labels: PmLabelDto[];
  cycles: PmCycleDto[];
  milestones: MilestoneDto[];
  views: PmSavedViewDto[];
  team: api.PmTeamMember[];
  billingSchedule: PmBillingScheduleLine[] | null;
  sharedDocuments: PmSharedDocumentItem[];
  portalComments: api.PmPortalCommentDto[];
  capabilities: PmCapabilities;
}
