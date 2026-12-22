import type { StateFlowNode } from '@/lib/docs-schema';
import styles from './docs-components.module.css';

export interface StateFlowProps {
  nodes: StateFlowNode[];
}

const TONE_CLASS: Record<StateFlowNode['tone'], string> = {
  neutral: styles.stateNeutral ?? '',
  info: styles.stateInfo ?? '',
  success: styles.stateSuccess ?? '',
  warning: styles.stateWarning ?? '',
  error: styles.stateError ?? '',
};

export function StateFlow({ nodes }: StateFlowProps) {
  if (nodes.length === 0) return null;

  const mainNodes = nodes.filter((n) => n.branch === 'main');
  const exceptionNodes = nodes.filter((n) => n.branch === 'exception');
  const notes = nodes.filter((n) => Boolean(n.note?.trim()));

  if (mainNodes.length === 0 && exceptionNodes.length === 0) return null;

  return (
    <div className={styles.stateFlowWrap} role="region" aria-label="Status lifecycle">
      {mainNodes.length > 0 ? (
        <div className={styles.stateFlowRow}>
          <span className={styles.stateFlowLabel}>Main path</span>
          <div className={styles.stateFlowTrack}>
            {mainNodes.map((node, idx) => (
              <span key={`main-${idx}-${node.label}`} className={styles.stateNodeGroup}>
                {idx > 0 ? (
                  <span className={styles.stateArrow} aria-hidden="true">
                    →
                  </span>
                ) : null}
                <span className={`${styles.stateNode} ${TONE_CLASS[node.tone]}`}>{node.label}</span>
              </span>
            ))}
          </div>
        </div>
      ) : null}

      {exceptionNodes.length > 0 ? (
        <div className={styles.stateFlowRow}>
          <span className={styles.stateFlowLabel}>Exceptions</span>
          <div className={styles.stateFlowTrack}>
            {exceptionNodes.map((node, idx) => (
              <span key={`exc-${idx}-${node.label}`} className={styles.stateNodeGroup}>
                {idx > 0 ? (
                  <span className={styles.stateArrow} aria-hidden="true">
                    ·
                  </span>
                ) : null}
                <span className={`${styles.stateNode} ${TONE_CLASS[node.tone]}`}>{node.label}</span>
              </span>
            ))}
          </div>
        </div>
      ) : null}

      {notes.length > 0 ? (
        <ul className={styles.stateNotesList}>
          {notes.map((node, idx) => (
            <li key={`note-${idx}-${node.label}`}>
              <strong>{node.label}:</strong> {node.note}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
