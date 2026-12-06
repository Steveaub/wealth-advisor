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
          does not log their contents; its logs hold only content-free diagnostics, such as why it
          fell back from Gemini. Nothing the advisor proposes is used until you confirm it.
        </p>
        <h2>Who answers: scripted, local or AI (Gemini or OpenAI)</h2>
        <p>
          Every advisor reply is labeled with what produced it. Without a Gemini opt-in, or when the
          server has no Gemini key, replies come from the scripted demo advisor (pre-written replies
          for this fictional walkthrough; no AI model is used) or from a local rule-based fallback.
          Neither is presented as AI. If Gemini was requested but could not answer, the reply says
          so and names the reason. The figures you see always come from the app’s own calculations,
          never from model text.
        </p>
        <h2>Optional Gemini opt-in</h2>
        <p>
          Only after your separate opt-in, and only when the operator has enabled Gemini and
          verified its free tier, are your fictional message, recent conversation, active profile
          notes and the app’s calculated figures and plan steps sent on to Google’s Gemini API.
          Google’s unpaid-service terms may permit product improvement and human review; do not send
          real financial or personal details. Provider processing and retention follow Google’s
          terms. “Clear everything” cannot recall data already sent to Google. The older, unlinked
          /intake page sends the same data under the same consent.
        </p>
        <h2>Optional OpenAI opt-in</h2>
        <p>
          When the operator has enabled OpenAI instead, only your separate OpenAI opt-in (the Gemini
          opt-in does not count) sends the same fictional data to OpenAI’s API, and those replies
          are labeled OpenAI. You can turn it off in the chat at any time; until then, or without
          it, the advisor answers locally. OpenAI’s own wording never supplies figures. The app asks
          OpenAI not to store the request for later use; provider processing and retention follow
          OpenAI’s API terms, and “Clear everything” cannot recall data already sent. The /intake
          page never uses OpenAI.{' '}
          <a href="https://openai.com/policies/" target="_blank" rel="noreferrer">
            Read OpenAI’s policies
          </a>
          .
        </p>
        <p>
          <a href="https://ai.google.dev/gemini-api/terms" target="_blank" rel="noreferrer">
            Read Google’s Gemini API terms
          </a>
          . The local fallback is explicitly labeled and never uses a paid model as a substitute.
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
