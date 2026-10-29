'use client';
import type { Finding } from '@/lib/advice/contracts';
import styles from './advisor.module.css';
import type { PictureModel } from './picture-model';

const SEVERITY: Record<Finding['severity'], string> = {
  act_now: 'Act now',
  soon: 'Soon',
  consider: 'Consider',
};

/** S5 options in engine order; the comparison and checklist build on this pane (B8). */
export function PlanPane({ model, findings }: { model: PictureModel; findings: Finding[] }) {
  return (
    <>
      {model.goals.map((g) => (
        <p key={g.id}>
          <strong>{g.name}:</strong> {g.verdict ?? g.needs}
        </p>
      ))}
      {findings.length ? (
        <ol className={styles.list}>
          {findings.map((f) => (
            <li key={f.id}>
              <span className={styles.tag}>{SEVERITY[f.severity]}</span> {f.rule.replace(/_/g, ' ')}
            </li>
          ))}
        </ol>
      ) : (
        <p className={styles.muted}>
          Options appear once your numbers, a goal and a monthly set-aside are confirmed.
        </p>
      )}
    </>
  );
}
