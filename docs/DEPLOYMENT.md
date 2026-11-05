# Demo deployment

The application is production-buildable locally. No external deployment has been performed; no hosting project/credentials are available in this task. These instructions prepare a fictional-data preview, not a real-account service.

## Reviewed preview

For a **private founder preview**, follow [FOUNDER_PREVIEW.md](FOUNDER_PREVIEW.md). Host-level authentication/access protection is required: the application has no login, and an unlisted URL is not private. Confirm protection covers every deployment alias, `/privacy`, assets and `/api/conversation`. If the existing host cannot enforce this without buying services, use a local-only evaluation until an approved option is available. Do not publish an unprotected preview.

1. Review the development branch and checks before merging. A preview can use the branch directly if repository/host permissions allow it.
2. Import this GitHub repository into a Vercel project (Next.js preset, repository root) or an equivalent Node.js 24 host. Install with `npm ci`, build with `npm run build`, start with `npm run start` on a Node host. Do not use a static-only export: the conversation route needs the Node runtime.
3. Set `APP_ORIGIN` to the exact public HTTPS origin, without trailing slash. Redeploy after configuring a changed preview hostname; the API fails closed if origins differ.
4. Keep `AI_FOLLOWUP_ENABLED=false` and leave provider credentials absent for the first public fictional demo. No application/database service is required.
5. Supply a genuine public support contact and review the factual `/privacy` demo-data notice against actual hosting logs/retention. The contact is a founder input; no address or legal entity has been invented. Review the known unpatched development lint dependency advisory in #24 before merge/release.
6. On the deployed HTTPS URL, perform README acceptance steps, test keyboard/mobile layouts, verify chat fallback, verify frame/MIME/cache headers, and inspect server errors without logging request bodies. Local browser success does not prove hosted success.
7. Record the genuine preview URL, commit and test date in IMPLEMENTATION_STATUS.md after verification. Do not claim a deployment until these steps actually succeed.

Do not rebuild a directory while its previous production process remains running: old manifests can reference removed asset chunks. Stop only the processes you started, build, and restart. Browser tests launch a fresh server and require port 3000 free.

## Optional AI follow-ups

Configure server-only `AI_API_KEY` securely and permit `api.openai.com` egress. Use an environment binding that can be sent via HTTPS to that destination; never a browser variable. Before setting `AI_FOLLOWUP_ENABLED=true` on an Internet-facing service, install host/gateway distributed rate limits and abuse/cost controls. The app's shared 60/minute in-memory limit is a single-instance demo ceiling, not user authentication. Each user must separately opt in; otherwise deterministic fallback remains available. Verify actual model responses/fallbacks and current provider terms before reporting AI connectivity.

## Real-account pilot gates (not satisfied)

- Founder, security/privacy and provider approvals; reviewed legal/regulatory scope and user notices.
- Authenticated server-derived user identity; durable per-user encrypted token vault; audited least-privilege access and rotation.
- Durable consent, source/account mapping, reconnection, delete/revoke handling, retryable provider cleanup; no secrets in browser URLs, logs or analytics.
- Provider-confirmed test/paper entitlement before sandbox acceptance; separately approved real read-only entitlement before pilot.
- Cross-user negative tests against actual persistence and linking routes, stale/partial-data handling, dedupe/classification review, and incident/retention procedures.
- Explicit read-only scopes; no trade, transfer or payment implementation.

Do not expose the internal provider adapters through an anonymous public route. An API key or a local test-user allowlist is not a substitute for these controls.

## Rollback

Revert the preview to its last verified deployment or remove it. There is no application database migration or financial execution to reverse. Disable `AI_FOLLOWUP_ENABLED` and revoke a provider/model credential if it was exposed; credential incidents need the appropriate response beyond a code rollback.
