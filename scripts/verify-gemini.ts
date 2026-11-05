/** Explicit opt-in connectivity check. Never prints headers, key values, prompts or provider bodies. */
import { GEMINI_MODEL, converseIntake, providerErrorSummary } from '../src/lib/intake/gemini';
import { emptyState } from '../src/lib/intake/contracts';
if (
  !process.env.GEMINI_API_KEY ||
  process.env.GEMINI_INTAKE_ENABLED !== 'true' ||
  process.env.GEMINI_FREE_TIER_CONFIRMED !== 'true'
) {
  console.error(
    'Not run: configure the server-only network secret and complete current model/free-project verification before enabling Gemini.',
  );
  process.exitCode = 2;
} else {
  try {
    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}`,
      {
        headers: { 'x-goog-api-key': process.env.GEMINI_API_KEY },
        redirect: 'error',
        signal: AbortSignal.timeout(10000),
      },
    );
    if (!response.ok) {
      // Allowlisted status/reason tokens only; never the provider message or credentials.
      console.error(
        `Model access check failed (${await providerErrorSummary(response)}); no generation attempted.`,
      );
      process.exitCode = 1;
    } else {
      const data = await response.json();
      if (
        data.name !== `models/${GEMINI_MODEL}` ||
        !data.supportedGenerationMethods?.includes('generateContent')
      ) {
        console.error('Model is not available for generateContent. No substitute used.');
        process.exitCode = 1;
      } else {
        const result = await converseIntake({
          message:
            'In this fictional example I am married with 2 kids. I take home $8500 a month. I want to buy a home and retire.',
          turnId: 'connectivity-check',
          history: [],
          state: emptyState(),
          consent: true,
          providerConsent: true,
        });
        if (
          result.mode !== 'gemini' ||
          !result.goals.some((g) => g.kind === 'retirement') ||
          !result.goals.some((g) => g.kind === 'home') ||
          !result.facts.some((f) => f.field === 'monthlyIncomeCents' && f.value === 850000)
        ) {
          console.error(
            `Live intake contract not verified (${result.mode === 'local' ? `fallback: ${result.fallbackReason ?? 'unknown'}` : 'incomplete extraction'}); no retry or paid model used.`,
          );
          process.exitCode = 1;
        } else
          console.log(
            `Verified one fictional ${GEMINI_MODEL} request, multi-goal proposals and income extraction. Nothing confirmed, stored or executed. Free-project eligibility must be verified separately; metadata does not establish pricing.`,
          );
      }
    }
  } catch {
    console.error(
      'Gemini connectivity check failed or timed out. No credential or provider body printed.',
    );
    process.exitCode = 1;
  }
}
