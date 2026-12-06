import { MODE_LABELS, type AdvisorMode } from '@/lib/advisor/contracts';
import { TEST_IDS } from '@/lib/testids';
import styles from './advisor.module.css';

/** Every advisor bubble says what produced it; only 'gemini' and 'openai' may read as AI. */
export function ModeBadge({ mode }: { mode: AdvisorMode }) {
  return (
    <span className={styles.badge} data-testid={TEST_IDS.modeBadge} data-mode={mode}>
      {MODE_LABELS[mode]}
    </span>
  );
}
