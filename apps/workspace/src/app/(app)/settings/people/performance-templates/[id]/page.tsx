import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { kathmanduDateString } from '@bos/locale';
import { z } from 'zod';

import { PERFORMANCE_TEMPLATE_VERSION_STATUS_LABELS } from '@/components/people/labels/performance';
import {
  PublishVersionForm,
  SaveVersionForm,
} from '@/components/people/performance/template-editor';
import { Badge } from '@/components/ui/badge';
import { LinkButton } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Page, PageHeader } from '@/components/ui/page';
import { Panel } from '@/components/ui/panel';
import { Table, Td, Th } from '@/components/ui/table';
import { getPerformanceTemplate } from '@/lib/api-performance';

import styles from '../../../_components/settings.module.css';
import { requireSection } from '../../../guard';

// One performance template (P7 unit H24): edit and publish its latest version, see the earlier ones.

export const metadata: Metadata = { title: 'Performance template · Business OS' };

const PATH = '/settings/people/performance-templates';

const tone = (status: 'draft' | 'published') => (status === 'published' ? 'success' : 'pending');

export default async function PerformanceTemplatePage(props: {
  params: Promise<{ id: string }>;
}): Promise<React.JSX.Element> {
  const session = await requireSection('people.performance-templates');
  const { id } = await props.params;
  if (!z.guid().safeParse(id).success) notFound();
  const template = await getPerformanceTemplate(session, id);
  if (template === null) notFound();
  const [latest, ...earlier] = [...template.versions].sort((a, b) => b.versionNo - a.versionNo);
  if (latest === undefined) notFound();
  const published = latest.status === 'published';
  return (
    <Page>
      <PageHeader
        title={template.name}
        actions={
          <LinkButton href={PATH} variant="secondary">
            Back to templates
          </LinkButton>
        }
      />
      <div className={styles.column}>
        <Panel
          title={`Version ${latest.versionNo}`}
          actions={
            <Badge tone={tone(latest.status)}>
              {PERFORMANCE_TEMPLATE_VERSION_STATUS_LABELS[latest.status]}
            </Badge>
          }
        >
          <SaveVersionForm
            templateId={template.id}
            expectedVersion={template.version}
            spec={latest.spec}
            published={published}
          />
          {published ? null : (
            <PublishVersionForm
              templateId={template.id}
              versionId={latest.id}
              versionNo={latest.versionNo}
              expectedVersion={template.version}
            />
          )}
        </Panel>
        <Panel title="Earlier versions">
          {earlier.length === 0 ? (
            <EmptyState title="No earlier versions" headingLevel={3} />
          ) : (
            <Table caption="Earlier versions">
              <thead>
                <tr>
                  <Th>Version</Th>
                  <Th>Status</Th>
                  <Th>Published</Th>
                </tr>
              </thead>
              <tbody>
                {earlier.map((v) => (
                  <tr key={v.id}>
                    <Td>{`Version ${v.versionNo}`}</Td>
                    <Td>
                      <Badge tone={tone(v.status)}>
                        {PERFORMANCE_TEMPLATE_VERSION_STATUS_LABELS[v.status]}
                      </Badge>
                    </Td>
                    <Td>
                      {v.publishedAt
                        ? `Published on ${kathmanduDateString(new Date(v.publishedAt))}`
                        : ''}
                    </Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </Panel>
      </div>
    </Page>
  );
}
