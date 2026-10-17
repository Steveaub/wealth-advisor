import Link from 'next/link';
export const metadata = { title: 'Demo data and limitations — Wealth Advisor' };
export default function Privacy() {
  return (
    <main className="data-notice">
      <Link href="/">← Back to the fictional demo</Link>
      <p className="eyebrow">DEMO DATA & LIMITATIONS</p>
      <h1>A clear picture of this demo.</h1>
      <section className="card">
        <h2>Use fictional details only</h2>
        <p>
          This demonstration is for educational planning. Do not enter real account numbers,
          credentials, private financial history or sensitive personal information. The model is not
          personalized investment, tax or legal advice.
        </p>
        <h2>What stays in your browser</h2>
        <p>
          Hypothetical financial inputs and accepted conversation notes remain in page memory. In
          the original demo, they are not sent with chat requests. The separate Gemini intake shares
          active notes only with its additional consent, as described below. Changing pages or
          refreshing can clear them. Only a selected action and your self-reported completion are
          stored in browser session storage; Delete action or Reset demo removes that saved action.
          A saved action does not execute anything.
        </p>
        <h2>What a conversation sends</h2>
        <p>
          After your consent, the fictional message you type is sent to this application’s server to
          identify narrow self-reported observations. The application does not persist messages or
          notes in a database and does not log their contents. Clear conversation cancels its
          pending display and removes its local notes.
        </p>
        <h2>Optional AI in the original demo</h2>
        <p>
          AI follow-ups require both operator enablement and your separate opt-in. Only topic labels
          such as income, goal or spending are sent to OpenAI to select an approved question. Your
          typed message, evidence quote, profile amounts and provider data are not sent to that
          model. Without access, the interface explicitly labels its deterministic fallback.
          Third-party processing remains subject to the provider’s terms.
        </p>
        <h2>Gemini conversational intake</h2>
        <p>
          The separate /intake experience sends your fictional message, recent conversation and
          active structured profile to this application’s server. Only after your separate Google
          opt-in, and operator enablement with free-tier verification, are those messages and notes
          sent to Google’s Gemini API. Google’s unpaid-service terms may permit product improvement
          and human review; do not send real financial or personal details. Provider processing and
          retention follow Google’s terms. Clearing this page cancels pending display and clears
          local notes, but cannot recall data already sent to Google. This intake has no server
          profile database or request-body logging. Confirming a note accepts a self-report; it does
          not verify it with an institution.
        </p>
        <p>
          <a href="https://ai.google.dev/gemini-api/terms" target="_blank" rel="noreferrer">
            Read Google’s Gemini API terms
          </a>
          . Local fallback is explicitly labeled and never uses a paid model as a substitute.
        </p>
        <h2>No real accounts or monitoring</h2>
        <p>
          The Connections screen shows fictional fixtures only. No bank or brokerage is connected.
          No transfers, trades, live monitoring or notifications happen here. All withdrawal rates
          and future spending scenarios are assumptions, not guarantees.
        </p>
        <h2>Hosting and release review</h2>
        <p>
          The app contains no analytics or billing integration. A hosting provider may retain
          ordinary request and operational metadata; the operator must review its logging and
          retention settings before public release. This factual demo notice is not a claim that
          professional privacy, legal, regulatory or real-account launch reviews are complete.
        </p>
      </section>
    </main>
  );
}
