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
        <h2>Your account</h2>
        <p>
          Signing in uses Supabase Auth, which keeps your email address and a hashed form of your
          password and sends the confirmation and password-reset emails. Your sign-in session is
          kept in cookies that page scripts cannot read. Your plan is not saved with your account
          yet. While you are signed in it is kept only in the current browser tab, separately for
          each account: it survives a reload but is cleared when you sign out, when another account
          signs in on this browser, or when you close the tab. Notes saved in this browser before
          accounts existed are left on this device and are not added to any account. There is not
          yet a way to delete an account from the app.
        </p>
        <h2>What stays in your browser</h2>
        <p>
          The numbers, goals, compared scenarios, plan steps and progress reports you enter are kept
          in this browser tab’s session storage for your account, together with the last 12
          conversation turns (with anything that looks like an account number or credential
          redacted) and a log of event types without message text. Every calculation runs in your
          browser. The saved session is checked each time it loads; if it is damaged, from an older
          version or appears to contain an identifier, it is discarded and you see a notice. If your
          browser blocks storage, the session lives only in page memory and is lost on reload.
          “Clear everything” removes the saved session from this tab.
        </p>
        <h2>What a conversation sends</h2>
        <p>
          After you agree to use fictional details, each message you send goes to this application’s
          server with your recent conversation (up to 12 turns), your active profile notes and the
          records the app calculates from (your numbers, goals, options and plan steps, without the
          quotes they were noted from), so the advisor can ask about what is still missing and
          explain your figures. The server does not store profiles or messages in a database and
          does not log their contents; its logs hold only content-free diagnostics, such as why it
          fell back from OpenAI. Nothing the advisor proposes is used until you confirm it.
        </p>
        <h2>Who answers: scripted, local or AI (OpenAI)</h2>
        <p>
          Every advisor reply is labeled with what produced it. Without the OpenAI opt-in, or when
          the operator has not enabled OpenAI, replies come from the scripted demo advisor
          (pre-written replies for this fictional walkthrough; no AI model is used) or from a local
          rule-based fallback. Neither is presented as AI, and neither uses a paid model as a
          substitute. If OpenAI was requested but could not answer, the reply says so and names the
          reason. The figures you see always come from the app’s own calculations and your confirmed
          notes, never from model text. OpenAI is the only AI provider; the app no longer sends
          anything to Google’s Gemini.
        </p>
        <h2>Optional OpenAI opt-in</h2>
        <p>
          Only after your OpenAI opt-in, and only when the operator has enabled OpenAI, are your
          fictional message, recent conversation, active profile notes and the app’s calculated
          figures and plan steps sent to OpenAI’s API; those replies are labeled OpenAI. You can
          turn the opt-in off in the chat at any time; until then, or without it, the advisor
          answers locally. The app asks OpenAI not to store the request for later use; provider
          processing and retention follow OpenAI’s API terms, and “Clear everything” cannot recall
          data already sent. The older /intake page never uses an AI provider.{' '}
          <a href="https://openai.com/policies/" target="_blank" rel="noreferrer">
            Read OpenAI’s policies
          </a>
          .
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
