import { scoped, uatSessions } from '@bos/db';
import { eq } from 'drizzle-orm';
import type { Db, DbTransaction } from '../../platform/db/db.module';
import type { TxScope } from '../../platform/db/tx';
import type {
  CounterpartyPrincipal,
  DocumentOwnerPolicy,
} from '../../platform/documents/documents.ports';
import { currentPrincipal } from '../../platform/tenancy/request-context';
import {
  drizzleProjectOwnerLoader,
  projectRef,
  type PmOwnerProjectHead,
  type PmTeamLookup,
} from '../pm/milestones/shared-documents/pm-document-owner.policies';
import type { Session } from './uat-store';

export const UAT_PACKAGE_OWNER_TYPE = 'uat_package';
type Head = PmOwnerProjectHead & { sessionStatus: Session['status'] };
type Loader = (scope: TxScope, id: string, tx?: DbTransaction) => Promise<Head | undefined>;
export function uatOwnerLoader(db: Db): Loader {
  const projectHead = drizzleProjectOwnerLoader(db);
  return async (scope, id, tx) => {
    const query = (tx ?? db)
      .select({ projectId: uatSessions.projectId, status: uatSessions.status })
      .from(uatSessions)
      .where(scoped(scope).where(uatSessions, eq(uatSessions.id, id)));
    const [s] = await (tx ? query.for('share') : query);
    if (!s) return undefined;
    const project = await projectHead(scope, s.projectId, tx);
    return project && { ...project, sessionStatus: s.status };
  };
}
function open(head: Head | undefined): head is Head {
  return !!head && head.status !== 'completed' && head.status !== 'cancelled';
}
export class UatPackageDocumentOwnerPolicy implements DocumentOwnerPolicy {
  readonly ownerType = UAT_PACKAGE_OWNER_TYPE;
  readonly readPermission = 'uat.read';
  readonly uploadPermission = 'uat.write';
  constructor(
    private readonly load: Loader,
    private readonly team: PmTeamLookup,
  ) {}
  async resource(scope: TxScope, id: string) {
    const head = await this.load(scope, id);
    if (!head) return null;
    const user = currentPrincipal()?.userId;
    return projectRef(
      head,
      user && (await this.team(scope, head.projectId, user)) ? user : head.projectManagerUserId,
    );
  }
  async uploadGrants(scope: TxScope, id: string) {
    const head = await this.load(scope, id);
    return head ? ([{ action: this.uploadPermission, ref: projectRef(head) }] as const) : null;
  }
  async canAttach(scope: TxScope, id: string, tx?: DbTransaction) {
    const head = await this.load(scope, id, tx);
    return (
      open(head) && (head.sessionStatus === 'draft' || head.sessionStatus === 'sent_to_customer')
    );
  }
  async allowsCounterparty(p: CounterpartyPrincipal, id: string, tx: DbTransaction) {
    if (p.kind !== 'customer') return false;
    const head = await this.load(p, id, tx);
    return (
      open(head) && head.sessionStatus === 'sent_to_customer' && head.customerPartyId === p.partyId
    );
  }
  allowsSystemActor() {
    return Promise.resolve(false);
  }
}
