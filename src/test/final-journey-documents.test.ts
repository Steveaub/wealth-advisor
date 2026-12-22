import { describe, expect, it } from 'vitest';
import { pictureModel } from '@/components/advisor/picture-model';
import { derive } from '@/lib/state/derive';
import { emergencyReported, homeReported, retirementReported } from './eval/starts';

/**
 * The final journey documents (S3.4 round-trip fixtures) end where the browser journeys end:
 * the same accepted steps, the same reported progress, and the same figures the journeys show
 * (golden-journey, emergency-journey and retirement-journey specs).
 */
const picture = (app: ReturnType<typeof homeReported>) => pictureModel(derive(app), app.goals);

describe('final journey documents match the browser journeys', () => {
  it('home (golden): option C, five steps accepted, the cut started, $2,000 reported', () => {
    const app = homeReported();
    expect(app.actions.filter((a) => a.decision === 'accepted')).toHaveLength(5);
    expect(app.actions.find((a) => a.id === 'C:assign-unallocated')?.decision).toBe('proposed');
    expect(app.progress.map((p) => p.kind).sort()).toEqual(['contribution', 'started'].sort());
    expect(picture(app).safety).toMatchObject({ status: 'ready', runway: '2.8', reported: true });
  });

  it('emergency: the $1,500 savings step accepted and $1,500 reported', () => {
    const app = emergencyReported();
    expect(app.progress).toHaveLength(1);
    expect(picture(app).safety).toMatchObject({ runway: '2.7', cash: '$13,500', reported: true });
  });

  it('retirement: the investment step accepted and $18,000 reported', () => {
    const app = retirementReported();
    expect(app.progress).toHaveLength(1);
    expect(picture(app).freedom).toMatchObject({
      investments: '$108,000',
      funded: '0.5',
      reported: true,
    });
  });
});
