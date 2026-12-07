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
          The numbers, goals, compared scenarios, plan steps and progress reports you enter are kept
          in this browser’s local storage, together with the last 12 conversation turns (with
          anything that looks like an account number or credential redacted) and a log of event
          types without message text. Every calculation runs in your browser. The saved session is
          checked each time it loads; if it is damaged, from an older version or appears to contain
          an identifier, it is discarded and you see a notice. If your browser blocks storage, the
          session lives only in page memory and is lost on reload. “Clear everything” removes the
          saved session from this browser.
        </p>
        <h2>What a conversation sends</h2>
        <p>
          After you agree to use fictional details, each message you send goes to this application’s
          server with your recent conversation (up to 12 turns), your active profile notes and the
          records the app calculates from (your numbers, goals, options and plan steps, without the
          quotes they were noted from), so the advisor can ask about what is still missing and
          explain your figures. The server does not store profiles or messages in a database and
          does not log their contents; its logs hold only content-free diagnostics. Nothing the
          advisor proposes is used until you confirm it.
        </p>
        <h2>Who answers: scripted or local, never AI</h2>
        <p>
          This YC demo does not use an AI model. Every advisor reply is labeled with what produced
          it: the scripted demo advisor (pre-written replies for this fictional walkthrough) or a
          local rule-based fallback. Neither is presented as AI. No AI opt-in is offered, and
          nothing you type is sent to OpenAI, Google’s Gemini or any other AI provider. The figures
          you see always come from the app’s own calculations and your confirmed notes.
        </p>
        <h2>No real accounts or monitoring</h2>
        <p>
          No bank or brokerage is connected. No transfers, trades, live monitoring or notifications
          happen here. Progress you report on a plan step is your own statement, labeled “reported ·
          not verified”; nothing checks a balance or moves money. Scenario timelines, withdrawal
          rates and future spending are assumptions and simulations, not guarantees, and “home cash
          ready” is not a mortgage approval or an affordability check.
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
