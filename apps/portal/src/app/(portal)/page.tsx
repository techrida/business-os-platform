import type { PortalProjectSummary } from '@bos/contracts';
import { formatKathmandu } from '@bos/locale';
import Link from 'next/link';
import { redirect } from 'next/navigation';

import styles from '@/components/portal/page.module.css';
import { TodoList } from '@/components/portal/todo-list';
import list from '@/components/portal/todo-list.module.css';
import { ApiError } from '@/lib/api';
import { homeProjects, recentDocuments } from '@/lib/home/projects';
import { loadPortalTodos } from '@/lib/home/sources';
import { getPortalDisplay } from '@/lib/portal-display';
import { getSession, type Session } from '@/lib/session';

import { projectStatus } from './projects/_components/project-summary';

export const dynamic = 'force-dynamic';

/** Open projects, or null when the read is refused or fails: the page then renders without them. */
async function readProjects(session: Session): Promise<PortalProjectSummary[] | null> {
  try {
    return await homeProjects(session);
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) redirect('/auth/login?returnTo=%2F');
    return null;
  }
}

/** The customer's Home: what needs them first, then their open projects and recent project files. A vendor who opens `/` is sent on to /vendor. */
export default async function HomePage() {
  const session = await getSession();
  if (!session) redirect('/auth/login?returnTo=%2F');
  if (session.orgKind !== 'customer') redirect('/vendor');

  const isAdmin = session.roles.includes('customer_admin');
  // Started early (cached per request, never throws), so the to-do sources share this one read.
  void getPortalDisplay(session);
  const [todos, projects] = await Promise.all([
    loadPortalTodos(session, 'customer', isAdmin),
    readProjects(session),
  ]);
  const documents = projects === null ? [] : await recentDocuments(session, projects);

  return (
    <main className={styles.main}>
      <div className={styles.head}>
        <h1 className={styles.title}>Home</h1>
      </div>
      <TodoList items={todos} emptyText="Nothing needs you right now." />
      {projects === null ? null : (
        <>
          <section className={list.section} aria-labelledby="projects-heading">
            <h2 id="projects-heading" className={list.heading}>
              Your projects
            </h2>
            {projects.length === 0 ? (
              <p className={list.empty}>No open projects.</p>
            ) : (
              <ul className={list.list}>
                {projects.map((p) => (
                  <li key={p.id} className={list.item}>
                    <span className={list.text}>
                      <Link href={`/projects/${p.id}`} prefetch={false}>
                        {p.name}
                      </Link>
                      <span className={list.detail}>
                        {`${p.code} · ${projectStatus[p.status].label} · ${p.progressPct}% of milestones signed off`}
                      </span>
                    </span>
                  </li>
                ))}
              </ul>
            )}
            <p>
              <Link href="/projects" prefetch={false}>
                All projects
              </Link>
            </p>
          </section>
          <section className={list.section} aria-labelledby="documents-heading">
            <h2 id="documents-heading" className={list.heading}>
              Recent documents
            </h2>
            {documents.length === 0 ? (
              <p className={list.empty}>No documents yet.</p>
            ) : (
              <ul className={list.list}>
                {documents.map(({ document, project }) => (
                  <li key={document.id} className={list.item}>
                    <span className={list.text}>
                      <Link href={`/projects/${project.id}`} prefetch={false}>
                        {document.fileName}
                      </Link>
                      <span className={list.detail}>
                        {`${project.name} · ${formatKathmandu(new Date(document.createdAt), 'date')}`}
                      </span>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </main>
  );
}
