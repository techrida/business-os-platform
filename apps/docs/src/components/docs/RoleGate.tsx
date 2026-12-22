import { ROLE_LABELS, type DocRole, type RolePermissionRow } from '@/lib/docs-schema';
import { Callout } from './Callout';
import styles from './docs-components.module.css';

export interface RoleGateProps {
  roles?: DocRole[] | undefined;
  matrix?: RolePermissionRow[] | undefined;
  makerCheckerNote?: string | undefined;
}

export function RoleGate({ roles = [], matrix = [], makerCheckerNote }: RoleGateProps) {
  const trimmedNote = makerCheckerNote?.trim();
  if (roles.length === 0 && matrix.length === 0 && !trimmedNote) {
    return null;
  }

  return (
    <div className={styles.roleGate}>
      {roles.length > 0 ? (
        <div className={styles.roleBadgeStrip} aria-label="Roles that use this feature">
          {roles.map((role, idx) => (
            <span key={`${role}-${idx}`} className={styles.roleChip}>
              {ROLE_LABELS[role] ?? role}
            </span>
          ))}
        </div>
      ) : null}

      {matrix.length > 0 ? (
        <div className={styles.roleTableOuter}>
          <div className={styles.roleScrollHint} aria-hidden="true">
            Scroll horizontally to view all permissions →
          </div>
          <div
            className={styles.roleTableWrap}
            role="region"
            aria-label="Role permissions table"
            tabIndex={0}
          >
            <table className={styles.roleTable}>
              <thead>
                <tr>
                  <th scope="col" className={styles.roleStickyCol}>
                    Role
                  </th>
                  <th scope="col" className={styles.roleCellCenter}>
                    View
                  </th>
                  <th scope="col" className={styles.roleCellCenter}>
                    Create / Edit
                  </th>
                  <th scope="col" className={styles.roleCellCenter}>
                    Approve
                  </th>
                  <th scope="col">Notes</th>
                </tr>
              </thead>
              <tbody>
                {matrix.map((row, idx) => (
                  <tr key={`${row.role}-${idx}`}>
                    <td className={styles.roleStickyCol}>
                      <strong>{ROLE_LABELS[row.role] ?? row.role}</strong>
                    </td>
                    <td className={styles.roleCellCenter}>
                      {row.view ? (
                        <span className={styles.roleCheck} aria-label="Allowed">
                          ✓
                        </span>
                      ) : (
                        <span className={styles.srOnly}>Not allowed</span>
                      )}
                    </td>
                    <td className={styles.roleCellCenter}>
                      {row.create ? (
                        <span className={styles.roleCheck} aria-label="Allowed">
                          ✓
                        </span>
                      ) : (
                        <span className={styles.srOnly}>Not allowed</span>
                      )}
                    </td>
                    <td className={styles.roleCellCenter}>
                      {row.approve ? (
                        <span className={styles.roleCheck} aria-label="Allowed">
                          ✓
                        </span>
                      ) : (
                        <span className={styles.srOnly}>Not allowed</span>
                      )}
                    </td>
                    <td className={styles.roleNote}>{row.note ?? ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}

      {trimmedNote ? (
        <Callout tone="warning" title="Separation of duties (maker-checker)" body={trimmedNote} />
      ) : null}
    </div>
  );
}
