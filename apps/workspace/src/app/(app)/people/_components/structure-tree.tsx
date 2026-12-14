import Link from 'next/link';
import type { StructureNodeDto } from '@bos/contracts';
import { Badge } from '@/components/ui/badge';
import { EmptyState } from '@/components/ui/empty-state';
import styles from './people.module.css';

export function StructureTree({ nodes }: { nodes: readonly StructureNodeDto[] }) {
  if (!nodes.length) return <EmptyState title="No one is in the structure yet" />;
  const ids = new Set(nodes.map((node) => node.employee.id));
  const byManager = new Map<string | null, StructureNodeDto[]>();
  for (const node of nodes) {
    const parent =
      node.managerEmployeeId && ids.has(node.managerEmployeeId) ? node.managerEmployeeId : null;
    const group = byManager.get(parent) ?? [];
    group.push(node);
    byManager.set(parent, group);
  }
  for (const group of byManager.values())
    group.sort((a, b) => a.employee.displayName.localeCompare(b.employee.displayName));
  const visited = new Set<string>();
  const draw = (parent: string | null): React.ReactNode => {
    const children = (byManager.get(parent) ?? []).filter((node) => !visited.has(node.employee.id));
    if (!children.length) return null;
    return (
      <ul className={styles.tree} aria-label={parent === null ? 'Reporting lines' : undefined}>
        {children.map((node) => {
          visited.add(node.employee.id);
          const details = [node.positionTitle, node.departmentName].filter(Boolean).join(' · ');
          return (
            <li className={styles.treeItem} key={node.employee.id}>
              <Link href={`/people/${encodeURIComponent(node.employee.id)}`}>
                {node.employee.displayName}
              </Link>
              {details ? <span className={styles.muted}>{details}</span> : null}
              {node.isDepartmentHead ? <Badge tone="neutral">Head</Badge> : null}
              {draw(node.employee.id)}
            </li>
          );
        })}
      </ul>
    );
  };
  const rendered: React.ReactNode[] = [draw(null)];
  for (const node of nodes) {
    if (!visited.has(node.employee.id))
      rendered.push(
        draw(
          node.managerEmployeeId && ids.has(node.managerEmployeeId) ? node.managerEmployeeId : null,
        ),
      );
  }
  return <>{rendered}</>;
}
