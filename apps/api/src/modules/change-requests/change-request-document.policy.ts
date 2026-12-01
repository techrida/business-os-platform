import { projectChangeRequests as requests, scoped } from '@bos/db';
import { eq } from 'drizzle-orm';
import type { Db, DbTransaction } from '../../platform/db/db.module';
import type { TxScope } from '../../platform/db/tx';
import type {
  CounterpartyPrincipal,
  DocumentOwnerPolicy,
} from '../../platform/documents/documents.ports';
import {
  drizzleProjectOwnerLoader,
  ProjectSharedDocumentOwnerPolicy,
  projectRef,
  type PmOwnerProjectHead,
  type PmTeamLookup,
} from '../pm/milestones/shared-documents/pm-document-owner.policies';
import type { Cr } from './change-request-state';

export const CHANGE_REQUEST_OWNER_TYPE = 'change_request';
type Head = PmOwnerProjectHead &
  Pick<Cr, 'signedAddendumDocumentId' | 'documentIds'> & { crStatus: Cr['status'] };
type Loader = (scope: TxScope, id: string, tx?: DbTransaction) => Promise<Head | undefined>;

export function crOwnerLoader(db: Db): Loader {
  const loadProject = drizzleProjectOwnerLoader(db);
  return async (scope, id, tx) => {
    const query = (tx ?? db)
      .select({
        projectId: requests.projectId,
        crStatus: requests.status,
        signedAddendumDocumentId: requests.signedAddendumDocumentId,
        documentIds: requests.documentIds,
      })
      .from(requests)
      .where(scoped(scope).where(requests, eq(requests.id, id)));
    // Hold the CR state stable until the document mutation commits.
    const [cr] = await (tx ? query.for('share') : query);
    if (!cr) return undefined;
    const project = await loadProject(scope, cr.projectId, tx);
    return project && { ...project, ...cr };
  };
}

export class ChangeRequestDocumentOwnerPolicy implements DocumentOwnerPolicy {
  readonly ownerType = CHANGE_REQUEST_OWNER_TYPE;
  readonly readPermission = 'change_request.read';
  private readonly projectPolicy: ProjectSharedDocumentOwnerPolicy;
  constructor(
    private readonly load: Loader,
    onTeam: PmTeamLookup,
  ) {
    this.projectPolicy = new ProjectSharedDocumentOwnerPolicy(load, onTeam);
  }
  resource(scope: TxScope, id: string) {
    return this.projectPolicy.resource(scope, id);
  }
  async uploadGrants(scope: TxScope, id: string) {
    const head = await this.load(scope, id);
    if (!head) return null;
    const ref = projectRef(head);
    return (
      ['change_request.create', 'change_request.assess', 'change_request.submit'] as const
    ).map((action) => ({ action, ref }));
  }
  private attachable(head: Head | undefined, documentId?: string) {
    if (!head || head.status === 'completed' || head.status === 'cancelled') return false;
    if (head.crStatus === 'submitted' || head.crStatus === 'assessing') return true;
    return (
      head.crStatus === 'pending_customer_approval' &&
      (!documentId ||
        (head.signedAddendumDocumentId !== documentId.toLowerCase() &&
          !head.documentIds.includes(documentId.toLowerCase())))
    );
  }
  async canAttach(scope: TxScope, id: string, tx?: DbTransaction, documentId?: string) {
    return this.attachable(await this.load(scope, id, tx), documentId);
  }
  async allowsCounterparty(p: CounterpartyPrincipal, id: string, tx: DbTransaction) {
    if (p.kind !== 'customer') return false;
    const head = await this.load(p, id, tx);
    return head?.customerPartyId === p.partyId && this.attachable(head);
  }
  allowsSystemActor() {
    return Promise.resolve(false);
  }
}
