'use client';
import { useState } from 'react';
import Link from 'next/link';
import { projectSpending } from '@/lib/finance';
import { money, months } from '@/components/format';
import { initialProfile, picture, propose, questions, type AnswerKey } from './model';
import styles from './prototype.module.css';

export function ConversationPrototype() {
  const [profile, setProfile] = useState(initialProfile);
  const [confirmed, setConfirmed] = useState<AnswerKey[]>([]);
  const [step, setStep] = useState(0);
  const [raw, setRaw] = useState('');
  const [draft, setDraft] = useState<typeof initialProfile | null>(null);
  const [error, setError] = useState('');
  const [layer, setLayer] = useState('today');
  const [plan, setPlan] = useState('reserve-first');
  const [reached, setReached] = useState(false);
  const [goal, setGoal] = useState('More breathing room');
  const [inflation, setInflation] = useState(3);
  const { dashboard: d, scenario: s, unallocated, deficit } = picture(profile, plan, reached);
  const q = questions[step];
  const complete = confirmed.length === questions.length;
  const futureSpending = projectSpending({
    annualSpendingCents: profile.annualDesiredSpendingCents,
    years: 10,
    inflationRate: inflation / 100,
    lifestyleGrowthRate: 0,
  }).projectedAnnualSpendingCents;
  function reset() {
    setProfile(initialProfile);
    setConfirmed([]);
    setStep(0);
    setRaw('');
    setDraft(null);
    setError('');
    setReached(false);
    setPlan('reserve-first');
    setGoal('More breathing room');
    setInflation(3);
  }
  return (
    <main className={styles.shell}>
      <header className={styles.header}>
        <a href="/prototype" className={styles.brand}>
          wealth advisor<span> / a little more possibility</span>
        </a>
        <button onClick={reset}>Start over</button>
      </header>
      <p className={styles.notice}>
        Fictional-data UX prototype · Guided script, not live AI or professional advice. No accounts
        connected. Nothing moves money.
      </p>
      <div className={styles.layout}>
        <section
          id="conversation"
          className={styles.conversation}
          aria-labelledby="conversation-title"
        >
          <a className={styles.mobileJump} href="#picture">
            See your financial picture ↓
          </a>
          <p className={styles.eyebrow}>LET’S MAKE SPACE</p>
          <h1 id="conversation-title">
            Your money.
            <br />
            One question at a time.
          </h1>
          <label className={styles.goal}>
            What matters most right now?
            <select value={goal} onChange={(e) => setGoal(e.target.value)}>
              <option>More breathing room</option>
              <option>Work becoming optional</option>
              <option>A bit of both</option>
            </select>
          </label>
          <p>
            We’ll start with an imaginary person, Alex. Each answer is a proposal until you confirm
            it. The picture alongside uses labeled example amounts while we fill in the gaps.
          </p>
          <div className={styles.advisor} aria-live="polite">
            <strong>Wealth Advisor</strong>
            <p>
              {q
                ? q.label
                : 'Here’s a starting point. You can change any answer or explore a different split.'}
            </p>
            <small>
              {q
                ? q.hint
                : 'All eight amounts confirmed by you for this fictional example—not independently verified.'}
            </small>
          </div>
          {q ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                try {
                  setDraft(propose(profile, q.key, raw));
                  setError('');
                } catch {
                  setDraft(null);
                  setError(
                    'Check your answer: bills and yearly lifestyle must be above zero; backup months must be above 0 and at most 120. Use a number within the supported range.',
                  );
                }
              }}
            >
              <label htmlFor="answer">
                {q.key === 'emergencyTargetMonths'
                  ? 'Months of backup'
                  : 'Hypothetical amount in USD'}
                <input
                  id="answer"
                  inputMode="decimal"
                  autoComplete="off"
                  value={raw}
                  onChange={(e) => {
                    setRaw(e.target.value);
                    setDraft(null);
                    setError('');
                  }}
                />
              </label>
              <button type="submit" className={styles.primary}>
                Review answer →
              </button>
            </form>
          ) : null}
          {error && <p role="alert">{error}</p>}
          {draft && (
            <div className={styles.confirm}>
              <p>
                Use{' '}
                <strong>
                  {q.key === 'emergencyTargetMonths'
                    ? `${draft[q.key]} months`
                    : money(draft[q.key])}
                </strong>{' '}
                for this answer?
              </p>
              {draft.monthlySavingsCents !== profile.monthlySavingsCents && (
                <p>
                  Monthly money set aside also changes to {money(draft.monthlySavingsCents)} so it
                  fits the amount left after spending.
                </p>
              )}
              <button
                className={styles.primary}
                onClick={() => {
                  const next = [...new Set([...confirmed, q.key])];
                  setProfile(draft);
                  setConfirmed(next);
                  setDraft(null);
                  setRaw('');
                  setReached(false);
                  const index = questions.findIndex((item) => !next.includes(item.key));
                  setStep(index < 0 ? questions.length : index);
                }}
              >
                Confirm hypothetical answer
              </button>
              <button onClick={() => setDraft(null)}>Keep editing</button>
            </div>
          )}
          <details className={styles.answers}>
            <summary>Your answers · {confirmed.length}/8 confirmed</summary>
            {questions.map((item, index) => (
              <div key={item.key}>
                <span>
                  {item.label}
                  <br />
                  <strong>
                    {item.key === 'emergencyTargetMonths'
                      ? `${profile[item.key]} months`
                      : money(profile[item.key])}
                  </strong>{' '}
                  ·{' '}
                  {confirmed.includes(item.key)
                    ? 'Confirmed fictional answer'
                    : 'Example assumption'}
                </span>
                <button
                  onClick={() => {
                    setStep(index);
                    setDraft(null);
                    setError('');
                    setRaw(
                      String(
                        item.key === 'emergencyTargetMonths'
                          ? profile[item.key]
                          : profile[item.key] / 100,
                      ),
                    );
                  }}
                >
                  Edit
                </button>
              </div>
            ))}
          </details>
          <section className={styles.guidance}>
            <h2>{complete ? 'A next step, with a reason.' : 'An example to think about.'}</h2>
            <p>
              {deficit > 0
                ? `Spending is ${money(deficit)} above monthly income. There is no room for contributions in this example; review bills and income before choosing a saving plan.`
                : d.emergency.shortfallCents > 0
                  ? `Your goal is “${goal.toLowerCase()}.” The cash buffer is ${money(d.emergency.shortfallCents)} below your chosen target. Buffer first closes that gap faster; a split keeps some investing going. You choose the trade-off.`
                  : 'The chosen cash target is covered in this scenario. Future money set aside can go to investments; the emergency cash itself stays put.'}
            </p>
            <label>
              Explore a hypothetical split
              <select value={plan} onChange={(e) => setPlan(e.target.value)}>
                <option value="reserve-first">Buffer first</option>
                <option value="split">Half to each</option>
                <option value="invest-first">Invest first</option>
              </select>
            </label>
            <p>
              Buffer refill: {months(s.refillMonths)}. Fixed contributions, no returns or new
              emergencies assumed. Debt rates, future bills and income changes still need
              discussion; this is not a complete financial plan.
            </p>
          </section>
        </section>
        <aside id="picture" className={styles.picture} aria-label="Interactive financial pyramid">
          <a className={styles.mobileJump} href="#conversation">
            Back to the conversation ↑
          </a>
          <div className={styles.pictureHeading}>
            <p className={styles.eyebrow}>YOUR MONEY, TAKING SHAPE</p>
            <h2>Today → safety → choice.</h2>
            <p>
              {complete
                ? 'Confirmed fictional inputs'
                : 'Provisional · includes example assumptions'}
              {reached ? ' · target-reached scenario' : ''}
            </p>
          </div>
          <div className={styles.income}>
            Monthly take-home income <strong>{money(profile.monthlyIncomeCents)}</strong>
          </div>
          <div className={styles.arrows} aria-label="Monthly hypothetical allocations">
            <p>
              ↓ Spending{' '}
              <strong>
                {money(profile.monthlyEssentialsCents + profile.monthlyDiningEntertainmentCents)}
              </strong>
            </p>
            <p>
              ↓ Emergency savings <strong>{money(s.reserveContributionCents)}</strong>
            </p>
            <p>
              ↓ Investments <strong>{money(s.investmentContributionCents)}</strong>
            </p>
          </div>
          <p className={styles.unallocated}>
            Not assigned yet: <strong>{money(unallocated)}</strong> / month
            {deficit > 0 && ` · Spending gap: ${money(deficit)}/month`}
          </p>
          <div className={styles.layerLayout}>
            <div className={styles.pyramid}>
              {[
                [
                  'today',
                  '01',
                  'Today',
                  `${money(profile.monthlyEssentialsCents + profile.monthlyDiningEntertainmentCents)} / month`,
                ],
                [
                  'safety',
                  '02',
                  'Safety',
                  `${d.emergency.emergencyRunwayMonths.toFixed(1)} months of backup`,
                ],
                [
                  'optional',
                  '03',
                  'Work Optional',
                  `${d.desired.fundedMonthsPerYear.toFixed(1)} lifestyle months / year`,
                ],
              ].map(([id, number, title, value]) => (
                <button
                  key={id}
                  className={styles[id]}
                  aria-pressed={layer === id}
                  aria-controls="layer-detail"
                  onMouseEnter={() => setLayer(id)}
                  onFocus={() => setLayer(id)}
                  onClick={() => setLayer(id)}
                >
                  <small>{number}</small>
                  <strong>{title}</strong>
                  <span>{value}</span>
                </button>
              ))}
            </div>
            <section id="layer-detail" className={styles.detail} aria-live="polite">
              <h3>
                {layer === 'today'
                  ? 'What life costs today'
                  : layer === 'safety'
                    ? 'Cash for a difficult stretch'
                    : 'More choice about working'}
              </h3>
              {layer === 'today' ? (
                <p>
                  Bills and necessities: {money(profile.monthlyEssentialsCents)}/month. Meals out
                  and other lifestyle spending: {money(profile.monthlyDiningEntertainmentCents)}
                  /month. Money set aside: {money(profile.monthlySavingsCents)}/month. Unassigned
                  money is not automatically savings.
                </p>
              ) : layer === 'safety' ? (
                <p>
                  {reached ? 'Hypothetical target cash' : 'Emergency cash'}:{' '}
                  {money(reached ? d.emergency.reserveTargetCents : profile.emergencySavingsCents)}.
                  A reduced budget of {money(d.emergency.monthlyEmergencyBudgetCents)}/month covers
                  all bills plus half of lifestyle spending. Your {profile.emergencyTargetMonths}
                  -month goal is {money(d.emergency.reserveTargetCents)}. This cash is separate from
                  investments.
                </p>
              ) : (
                <p>
                  {money(profile.eligibleInvestmentsCents)} invested could cover about{' '}
                  {d.desired.fundedMonthsPerYear.toFixed(1)} months of your chosen{' '}
                  {money(profile.annualDesiredSpendingCents)} yearly lifestyle each year, using a{' '}
                  {(profile.withdrawalRate * 100).toFixed(1)}% withdrawal assumption. This is not
                  how long your savings last and is not guaranteed.
                </p>
              )}
            </section>
          </div>
          <label className={styles.toggle}>
            <input
              type="checkbox"
              checked={reached}
              onChange={(e) => setReached(e.target.checked)}
            />
            What if my emergency savings reached the goal?
          </label>
          <p className={styles.caption}>
            Preview only. Changes hypothetical cash to the target and redirects future
            contributions—not existing cash. No deposit, transfer or achievement has occurred.
          </p>
          <details className={styles.assumptions}>
            <summary>Assumptions, inflation & investment risk</summary>
            <p>
              Examples until confirmed. Zero planned purchases and no debt-rate information; discuss
              those before acting. This prototype groups all lifestyle extras together, keeping half
              in the emergency budget. No accounts are verified. Answers stay only in page memory
              and disappear on refresh.
            </p>
            <label>
              Modeled yearly withdrawal (%)
              <input
                type="number"
                min="1"
                max="10"
                step="0.5"
                value={profile.withdrawalRate * 100}
                onChange={(e) => {
                  const value = Number(e.target.value);
                  if (value >= 1 && value <= 10) {
                    setProfile({ ...profile, withdrawalRate: value / 100 });
                    setDraft(null);
                  }
                }}
              />
            </label>
            <p>
              Withdrawal means money taken from investments to spend. It is not an expected return.
              Expected return is an uncertain average gain; volatility means the ups and downs
              around it. Neither is modeled here. No rate guarantees safety. Taxes, fees, access
              limits, time horizon and the order of market losses matter.
            </p>
            <label>
              Yearly price inflation (%)
              <input
                type="number"
                min="0"
                max="20"
                value={inflation}
                onChange={(e) => {
                  const n = Number(e.target.value);
                  if (n >= 0 && n <= 20) setInflation(n);
                }}
              />
            </label>
            <p>
              At {inflation}%, today’s {money(profile.annualDesiredSpendingCents)} lifestyle costs
              about {money(futureSpending)} a year in 10 years. This spending-only illustration
              assumes no lifestyle change and does not grow investments or change today’s metric.
            </p>
          </details>
        </aside>
      </div>
      <footer className={styles.footer}>
        Fictional USD examples. Educational prototype.{' '}
        <a href="/privacy">Demo data & limitations</a> ·{' '}
        <Link href="/">Original release candidate experience</Link>
      </footer>
    </main>
  );
}
