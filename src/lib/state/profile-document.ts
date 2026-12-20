import { appStateSchema, type AppState } from './contracts';
import { derive } from './derive';
import { holdsSensitive } from './persistence';

/**
 * Server-side validation of a financial profile document (S3.2b spec §4). Pure: no clock, no
 * network, no storage. The server stores exactly the schema-parsed document it returns.
 */

/**
 * D3 (revised, December 17, 2026): the compact JSON form of the schema-parsed document that would
 * be stored is at most 512 KiB. The database bounds its jsonb text at 1 MiB (defense in depth);
 * jsonb's text form stays under twice the compact size.
 */
export const MAX_DOCUMENT_BYTES = 512 * 1024;

/** UTF-8 bytes of a value's compact JSON form. */
export const documentBytes = (value: unknown) =>
  new TextEncoder().encode(JSON.stringify(value) ?? '').length;

export type DocumentRefusal =
  | 'too_large'
  | 'unsupported_schema'
  | 'invalid_document'
  | 'provider_facts'
  | 'sensitive_content'
  | 'engine_rejected';

export type ParsedDocument = { ok: true; state: AppState } | { ok: false; code: DocumentRefusal };

interface ProviderShaped {
  ledger?: readonly {
    provenance?: unknown;
    proposedBy?: unknown;
    source?: { kind?: unknown } | null;
  }[];
  progress?: readonly { provenance?: unknown }[];
}

/**
 * #73: a document written by a client never carries provider-imported facts or verified progress.
 * The one shared predicate, mirroring the table's `no_provider_facts` check.
 */
export function holdsProviderFacts(s: ProviderShaped): boolean {
  return (
    (s.progress ?? []).some((p) => p?.provenance === 'provider_verified') ||
    (s.ledger ?? []).some(
      (f) =>
        f?.provenance === 'provider_verified' ||
        f?.proposedBy === 'provider' ||
        f?.source?.kind === 'provider_import',
    )
  );
}

/**
 * Checks a document in order: version, schema, size (writes only), provider facts, sensitive
 * content, then the deterministic engine's load check (`derive` must not throw; its results are
 * discarded). The size is measured on the schema-parsed document, exactly what would be stored;
 * the request body itself is already bounded by the route. The first failure wins; nothing is
 * redacted or repaired.
 */
export function parseProfileDocument(
  raw: unknown,
  options: { checkSize?: boolean } = {},
): ParsedDocument {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    return { ok: false, code: 'invalid_document' };
  if ((raw as { schemaVersion?: unknown }).schemaVersion !== 1)
    return { ok: false, code: 'unsupported_schema' };
  const parsed = appStateSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, code: 'invalid_document' };
  const state = parsed.data;
  if ((options.checkSize ?? true) && documentBytes(state) > MAX_DOCUMENT_BYTES)
    return { ok: false, code: 'too_large' };
  if (holdsProviderFacts(state)) return { ok: false, code: 'provider_facts' };
  if (holdsSensitive(state)) return { ok: false, code: 'sensitive_content' };
  try {
    derive(state);
  } catch {
    return { ok: false, code: 'engine_rejected' };
  }
  return { ok: true, state };
}

/** Deep equality over JSON values; an object key holding `undefined` counts as absent. */
function jsonEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    const other = b as unknown[];
    return a.length === other.length && a.every((v, i) => jsonEqual(v, other[i]));
  }
  const keys = (o: object) =>
    Object.entries(o)
      .filter(([, v]) => v !== undefined)
      .map(([k]) => k)
      .sort();
  const ka = keys(a);
  const kb = keys(b);
  return (
    ka.length === kb.length &&
    ka.every(
      (k, i) =>
        k === kb[i] &&
        jsonEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]),
    )
  );
}

/**
 * Semantic document equality (§4): both pass the schema and their parsed values are deep-equal,
 * whatever the key order, and with Zod defaults applied to both sides.
 */
export function sameDocument(a: unknown, b: unknown): boolean {
  const pa = appStateSchema.safeParse(a);
  const pb = appStateSchema.safeParse(b);
  return pa.success && pb.success && jsonEqual(pa.data, pb.data);
}
