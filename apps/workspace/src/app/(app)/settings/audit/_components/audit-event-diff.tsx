// The record before and after one change, side by side (stacked on a phone). Shows what the API sent: it already
// removed the figures and People fields this person may not see.
import audit from '../audit.module.css';

const text = (value: unknown) =>
  value === null || value === undefined ? 'Nothing' : JSON.stringify(value, null, 2);

export function AuditEventDiff({
  before,
  after,
}: {
  before: unknown;
  after: unknown;
}): React.JSX.Element {
  return (
    <div className={audit.diff}>
      <section aria-labelledby="audit-before">
        <h2 id="audit-before">Before</h2>
        <pre className={audit.json}>{text(before)}</pre>
      </section>
      <section aria-labelledby="audit-after">
        <h2 id="audit-after">After</h2>
        <pre className={audit.json}>{text(after)}</pre>
      </section>
    </div>
  );
}
