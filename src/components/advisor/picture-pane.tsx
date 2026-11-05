'use client';
import { useState } from 'react';
import { FlowPyramid } from '@/components/picture/flow-pyramid';
import type { FinancialFact } from '@/lib/profile/facts';
import type { Goal } from '@/lib/profile/goals';
import type { AppAction } from '@/lib/state/reducer';
import { TEST_IDS } from '@/lib/testids';
import styles from './advisor.module.css';
import { HowCalculated } from './how-calculated';
import type { GoalModel, PictureModel } from './picture-model';
import { parseDollars } from './quick-numbers';

function Figure({
  label,
  value,
  unit,
  testId,
}: {
  label: string;
  value: string;
  /** Smaller words after the number, e.g. "months per year"; part of the same text. */
  unit?: string;
  testId?: string;
}) {
  return (
    <div className={styles.figure}>
      <span>{label}</span>
      <strong data-testid={testId}>
        {value}
        {unit && <small> {unit}</small>}
      </strong>
    </div>
  );
}

const REPORTED = 'reported · not verified';

/** S4: Today / Safety / Freedom from engine results, with goals beside the triangle. */
export function PicturePane({
  model,
  ledger,
  goals,
  dispatch,
}: {
  model: PictureModel;
  ledger: readonly FinancialFact[];
  goals: readonly Goal[];
  dispatch: (a: AppAction) => void;
}) {
  const [layer, setLayer] = useState('today');
  const { today, safety, freedom } = model;
  // Inside the triangle only short labels fit; the full "Needs: …" list stays in each card
  // below and in the layer's accessible name, so nothing is hidden.
  const todayDetail =
    today.status === 'complete'
      ? `${today.room} to save`
      : today.status === 'preliminary'
        ? 'Preliminary'
        : 'Needs numbers';
  const todayNeeds = today.status === 'blocked' ? today.needs : todayDetail;
  const safetyDetail = safety.status === 'ready' ? `${safety.runway} months covered` : null;
  const freedomDetail =
    freedom.status === 'ready' ? `${freedom.funded} of 12 months per year` : null;
  // The triangle appears once there is a number to place in it; before that, goals lead.
  const numbers = ledger.some((f) => f.status !== 'discarded');
  return (
    <>
      {!numbers && (
        <p className={styles.muted} data-testid={TEST_IDS.pictureWaiting}>
          Your picture of Today, Safety and Freedom fills in as you share numbers.
        </p>
      )}
      {numbers && (
        <FlowPyramid
          income={today.status === 'blocked' ? 'Not confirmed' : today.income}
          spending={
            today.status === 'complete'
              ? today.spending
              : today.status === 'preliminary'
                ? `${today.knownSpending}+`
                : 'Not confirmed'
          }
          toSafety={today.status === 'complete' && today.setAside ? `${today.setAside}/mo` : '—'}
          toLongTerm="—"
          safetyFlowLabel="Planned savings"
          layers={[
            {
              id: 'today',
              title: 'Today',
              detail: todayDetail,
              ariaLabel: `Today: ${todayNeeds}`,
            },
            {
              id: 'safety',
              title: 'Safety',
              detail: safetyDetail ?? 'Needs numbers',
              ariaLabel: `Safety: ${safetyDetail ?? (safety.status === 'ready' ? '' : safety.needs)}`,
            },
            {
              id: 'freedom',
              title: 'Freedom',
              detail: freedomDetail ?? 'Needs numbers',
              ariaLabel: `Freedom: ${freedomDetail ?? (freedom.status === 'ready' ? '' : freedom.needs)}`,
            },
          ]}
          layer={layer}
          onLayer={setLayer}
        />
      )}
      <div className={styles.layers} id="layer-detail">
        {numbers && (
          <>
            <section className={styles.layer} aria-labelledby="today-title">
              <h3 id="today-title">
                Today
                {today.status === 'preliminary' && (
                  <span className={styles.tag} data-testid={TEST_IDS.todayPreliminary}>
                    {today.label}
                  </span>
                )}
                {today.status === 'complete' && today.preliminary && (
                  <span className={styles.tag} data-testid={TEST_IDS.todayPreliminary}>
                    Preliminary — includes unconfirmed or estimated numbers
                  </span>
                )}
              </h3>
              {today.status === 'complete' && (
                <>
                  <div className={styles.figures}>
                    <Figure label="Monthly income" value={today.income} />
                    <Figure
                      label="Monthly spending"
                      value={today.spending}
                      testId={TEST_IDS.todaySpending}
                    />
                    <Figure
                      label="Available to save"
                      value={today.room}
                      testId={TEST_IDS.todayRoom}
                    />
                    {today.setAside && (
                      <Figure label="Planned monthly savings" value={today.setAside} />
                    )}
                    {today.unassigned && (
                      <Figure
                        label="Not yet allocated"
                        value={today.unassigned}
                        testId={TEST_IDS.todayUnassigned}
                      />
                    )}
                  </div>
                  {!today.setAside && (
                    <p className={styles.needs}>Needs: planned monthly savings</p>
                  )}
                  {today.setAsideExceedsRoom && (
                    <p className={styles.reason}>
                      Your planned monthly savings are more than you have available to save.
                    </p>
                  )}
                </>
              )}
              {today.status === 'preliminary' && (
                <div className={styles.figures}>
                  <Figure label="Monthly income" value={today.income} />
                  <Figure
                    label={`Available to save before ${today.missing}`}
                    value={today.roomBeforeMissing}
                  />
                  <Figure label={today.missing} value="not given" />
                </div>
              )}
              {today.status === 'blocked' && <p className={styles.needs}>{today.needs}</p>}
              <HowCalculated trace={model.traces['today.room']} ledger={ledger} />
            </section>

            <section className={styles.layer} aria-labelledby="safety-title">
              <h3 id="safety-title">
                Safety
                {safety.status === 'ready' && safety.reported && (
                  <span className={styles.reported} data-testid={TEST_IDS.provenanceBadge}>
                    {REPORTED}
                  </span>
                )}
                {safety.status === 'ready' && safety.preliminary && (
                  <span className={styles.tag}>
                    Preliminary — includes unconfirmed or estimated numbers
                  </span>
                )}
              </h3>
              {safety.status === 'ready' ? (
                <div className={styles.figures}>
                  <Figure label="Emergency savings" value={safety.cash} />
                  <Figure
                    label="Months of coverage"
                    value={safety.runway}
                    testId={TEST_IDS.safetyRunway}
                  />
                  <Figure label="Budget in a hard month" value={safety.budget} />
                  <Figure
                    label="Reserve target"
                    value={safety.target}
                    testId={TEST_IDS.safetyTarget}
                  />
                  <Figure label="Still needed" value={safety.gap} testId={TEST_IDS.safetyGap} />
                </div>
              ) : (
                <p className={styles.needs}>{safety.needs}</p>
              )}
              <HowCalculated trace={model.traces['safety.runway']} ledger={ledger} />
            </section>

            <section className={styles.layer} aria-labelledby="freedom-title">
              <h3 id="freedom-title">
                Freedom
                {freedom.status === 'ready' && freedom.reported && (
                  <span className={styles.reported} data-testid={TEST_IDS.provenanceBadge}>
                    {REPORTED}
                  </span>
                )}
                {freedom.status === 'ready' && freedom.preliminary && (
                  <span className={styles.tag}>
                    Preliminary — includes unconfirmed or estimated numbers
                  </span>
                )}
              </h3>
              {freedom.status === 'ready' ? (
                <div className={styles.figures}>
                  <Figure
                    label="Lifestyle coverage"
                    value={`${freedom.funded} of 12`}
                    unit="months per year"
                    testId={TEST_IDS.freedomFunded}
                  />
                  <Figure label="Yearly amount at 4%" value={freedom.annualFunding} />
                  <Figure
                    label="Eligible investments"
                    value={freedom.investments}
                    testId={TEST_IDS.freedomInvestments}
                  />
                </div>
              ) : (
                <p className={styles.needs} data-testid={TEST_IDS.freedomBlocked}>
                  {freedom.needs}
                </p>
              )}
              <p className={styles.muted}>
                How much of each year your investments could pay for at an illustrative 4% annual
                withdrawal rate, without working. Not how long they would last if spent down, and
                not a forecast or guarantee.
              </p>
              <HowCalculated trace={model.traces['freedom.funded']} ledger={ledger} />
            </section>
          </>
        )}

        <section className={styles.layer} aria-labelledby="goals-title">
          <h3 id="goals-title">Goals</h3>
          {model.goals.length === 0 && <p className={styles.muted}>No goals yet.</p>}
          {model.goals.map((g) => (
            <GoalRow
              key={g.id}
              model={g}
              goal={goals.find((x) => x.id === g.id)!}
              dispatch={dispatch}
            />
          ))}
          {goals.some((g) => g.kind === 'home' && g.status !== 'discarded') && (
            <p className={styles.muted}>
              “Home cash ready” is not a mortgage approval or an affordability check.
            </p>
          )}
        </section>
      </div>
    </>
  );
}

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

/** A goal with its verdict, plus a small form for the details conversation may not capture. */
function GoalRow({
  model,
  goal,
  dispatch,
}: {
  model: GoalModel;
  goal: Goal;
  dispatch: (a: AppAction) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState('');
  const amount = (v: number | null) => (v === null ? '' : String(v / 100));
  return (
    <div className={styles.card}>
      <div className={styles.row}>
        <strong>{model.name}</strong>
        {model.target && <span>target {model.target}</span>}
        {model.saved && <span>· saved {model.saved}</span>}
        {model.savedReported && (
          <span className={styles.reported} data-testid={TEST_IDS.provenanceBadge}>
            {REPORTED}
          </span>
        )}
        {goal.targetMonth && <span>· by {goal.targetMonth}</span>}
      </div>
      {model.verdict && <p data-testid={TEST_IDS.homeVerdict}>{model.verdict}</p>}
      {model.needs && <p className={styles.needs}>{model.needs}</p>}
      <button type="button" className={styles.link} onClick={() => setEditing(!editing)}>
        {editing ? 'Close' : 'Edit goal details'}
      </button>
      {editing && (
        <form
          className={styles.fields}
          onSubmit={(e) => {
            e.preventDefault();
            const data = new FormData(e.currentTarget);
            const cents = (k: string) => {
              const raw = String(data.get(k) ?? '').trim();
              return raw ? parseDollars(raw) : null;
            };
            const month = String(data.get('targetMonth') ?? '').trim();
            const values = {
              targetCents: cents('target'),
              savedCents: cents('saved'),
              current: cents('current'),
              owner: cents('owner'),
            };
            const typed = ['target', 'saved', 'current', 'owner'].filter((k) =>
              String(data.get(k) ?? '').trim(),
            );
            const bad =
              typed.some((k) => cents(k) === null) || (month !== '' && !MONTH.test(month));
            if (bad) return setError('Use dollar amounts and a month like 2029-10.');
            setError('');
            dispatch({
              type: 'updateGoal',
              id: goal.id,
              patch: {
                ...(goal.kind === 'retirement'
                  ? {}
                  : { targetCents: values.targetCents, savedCents: values.savedCents }),
                targetMonth: month || null,
                ...(goal.kind === 'home'
                  ? {
                      home: {
                        currentHousingCents: values.current,
                        ownerHousingCents: values.owner,
                      },
                    }
                  : {}),
              },
            });
            setEditing(false);
          }}
        >
          {/* Retirement is measured by Lifestyle coverage, never a lump-sum target. */}
          {goal.kind !== 'retirement' && (
            <>
              <label className={styles.field}>
                Target ($)
                <input name="target" inputMode="decimal" defaultValue={amount(goal.targetCents)} />
              </label>
              <label className={styles.field}>
                Already saved for it ($)
                <input name="saved" inputMode="decimal" defaultValue={amount(goal.savedCents)} />
              </label>
            </>
          )}
          <label className={styles.field}>
            Target month (YYYY-MM)
            <input name="targetMonth" defaultValue={goal.targetMonth ?? ''} />
          </label>
          {goal.kind === 'home' && (
            <>
              <label className={styles.field}>
                Rent that ends at purchase ($/mo)
                <input
                  name="current"
                  inputMode="decimal"
                  defaultValue={amount(goal.home?.currentHousingCents ?? null)}
                />
              </label>
              <label className={styles.field}>
                Housing cost after purchase ($/mo, your estimate)
                <input
                  name="owner"
                  inputMode="decimal"
                  defaultValue={amount(goal.home?.ownerHousingCents ?? null)}
                />
              </label>
            </>
          )}
          <div className={styles.row}>
            <button className={styles.primary}>Save goal</button>
          </div>
          {error && <p className={styles.reason}>{error}</p>}
        </form>
      )}
    </div>
  );
}
