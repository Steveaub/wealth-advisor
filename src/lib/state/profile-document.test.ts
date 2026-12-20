import { describe, expect, it } from 'vitest';
import { emptyAppState, type AppState } from './contracts';
import {
  demoJourneyDocuments,
  documentOfSize,
  heavyRealisticDocument,
  schemaMaximumDocument,
} from './fixtures/representative-documents';
import {
  MAX_DOCUMENT_BYTES,
  documentBytes,
  holdsProviderFacts,
  parseProfileDocument,
  sameDocument,
} from './profile-document';
import { retirementAccepted } from '@/test/eval/starts';

const size = (v: unknown) => new TextEncoder().encode(JSON.stringify(v)).length;
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

describe('parseProfileDocument: the refusal matrix (T-V2–T-V7)', () => {
  const base = retirementAccepted();
  const fact = base.ledger[0];
  const cases: [string, unknown, string][] = [
    ['not an object', 'text', 'invalid_document'],
    ['an array', [], 'invalid_document'],
    ['schemaVersion 2 (T-V2)', { ...base, schemaVersion: 2 }, 'unsupported_schema'],
    ['schemaVersion missing', { ...base, schemaVersion: undefined }, 'unsupported_schema'],
    ['unknown key in state (T-V3)', { ...base, extra: true }, 'invalid_document'],
    ['wrong type', { ...base, goals: 'none' }, 'invalid_document'],
    [
      'provider-imported fact (T-V4)',
      { ...base, ledger: [{ ...fact, source: { ...fact.source, kind: 'provider_import' } }] },
      // The fact schema itself may refuse provider sources; either way it is never stored.
      'provider_or_invalid',
    ],
    [
      'provider-verified fact (T-V4)',
      { ...base, ledger: [{ ...fact, provenance: 'provider_verified' }] },
      'provider_or_invalid',
    ],
    [
      'provider-verified progress (T-V4)',
      {
        ...base,
        progress: [
          {
            id: 'p1',
            actionId: base.actions[0].id,
            at: '2026-11-02T12:00:00.000Z',
            kind: 'started',
            provenance: 'provider_verified',
            aheadOfPlan: false,
          },
        ],
      },
      'provider_facts',
    ],
    [
      'SSN-shaped text (T-V5)',
      { ...base, turns: [{ role: 'user', text: 'my number is 123-45-6789' }] },
      'sensitive_content',
    ],
    [
      'card-shaped text (T-V5)',
      { ...base, turns: [{ role: 'user', text: 'card 4111 1111 1111 1111' }] },
      'sensitive_content',
    ],
    [
      'key-shaped text in a goal name (T-V5)',
      { ...base, goals: [{ ...base.goals[0], name: 'sk-live-0123456789abcdefghijklmnop' }] },
      'sensitive_content',
    ],
  ];
  it.each(cases)('%s', (_, doc, expected) => {
    const result = parseProfileDocument(doc);
    expect(result.ok).toBe(false);
    const code = (result as { code: string }).code;
    if (expected === 'provider_or_invalid')
      expect(['provider_facts', 'invalid_document']).toContain(code);
    else expect(code).toBe(expected);
  });

  it('accepts the empty document and every demo journey document', () => {
    for (const doc of [emptyAppState(), ...Object.values(demoJourneyDocuments())])
      expect(parseProfileDocument(doc)).toMatchObject({ ok: true });
  });

  it('refuses a document the engine throws on (T-V7), as engine_rejected', async () => {
    const { vi } = await import('vitest');
    vi.resetModules();
    vi.doMock('./derive', () => ({
      derive: () => {
        throw new Error('fictional engine failure');
      },
    }));
    const fresh = await import('./profile-document');
    expect(fresh.parseProfileDocument(emptyAppState())).toEqual({
      ok: false,
      code: 'engine_rejected',
    });
    vi.doUnmock('./derive');
  });

  it('reads skip the size check only', () => {
    const big = { ...retirementAccepted(), padding: 'x' };
    expect(parseProfileDocument(big, { checkSize: false })).toMatchObject({
      code: 'invalid_document',
    });
  });

  it('the provider predicate mirrors the database check on every field', () => {
    expect(holdsProviderFacts({ ledger: [{ proposedBy: 'provider' }] })).toBe(true);
    expect(holdsProviderFacts({ ledger: [{ provenance: 'provider_verified' }] })).toBe(true);
    expect(holdsProviderFacts({ ledger: [{ source: { kind: 'provider_import' } }] })).toBe(true);
    expect(holdsProviderFacts({ progress: [{ provenance: 'provider_verified' }] })).toBe(true);
    expect(holdsProviderFacts(retirementAccepted())).toBe(false);
  });
});

describe('sameDocument: semantic equality (T-E1)', () => {
  const doc = retirementAccepted();
  const reordered = (o: unknown): unknown =>
    Array.isArray(o)
      ? o.map(reordered)
      : o && typeof o === 'object'
        ? Object.fromEntries(
            Object.entries(o)
              .reverse()
              .map(([k, v]) => [k, reordered(v)]),
          )
        : o;

  it('key order does not matter', () => {
    expect(JSON.stringify(reordered(doc))).not.toBe(JSON.stringify(doc));
    expect(sameDocument(reordered(doc), doc)).toBe(true);
  });
  it('an omitted defaulted key equals its default', () => {
    const withoutDefaults = clone(doc) as Partial<AppState>;
    expect(withoutDefaults.goalRevisions).toEqual([]);
    delete withoutDefaults.goalRevisions;
    delete withoutDefaults.goalChanges;
    expect(sameDocument(withoutDefaults, doc)).toBe(true);
  });
  it('a one-cent change is a different document', () => {
    const changed = clone(doc);
    const fact = changed.ledger.find((f) => typeof f.value === 'number')!;
    (fact as { value: number }).value += 1;
    expect(sameDocument(changed, doc)).toBe(false);
  });
  it('array order matters, and invalid documents are never equal', () => {
    const swapped = clone(doc);
    swapped.ledger.reverse();
    expect(sameDocument(swapped, doc)).toBe(doc.ledger.length < 2);
    expect(sameDocument({ nope: 1 }, { nope: 1 })).toBe(false);
  });
});

describe('size limit on the schema-parsed document (revised D3, T-V6)', () => {
  it('is 512 KiB', () => expect(MAX_DOCUMENT_BYTES).toBe(512 * 1024));

  it('a parsed document of exactly 512 KiB is accepted; one byte more is refused', () => {
    const atLimit = documentOfSize(MAX_DOCUMENT_BYTES);
    expect(documentBytes(atLimit)).toBe(MAX_DOCUMENT_BYTES);
    expect(parseProfileDocument(atLimit)).toMatchObject({ ok: true });
    const over = documentOfSize(MAX_DOCUMENT_BYTES + 1);
    expect(documentBytes(over)).toBe(MAX_DOCUMENT_BYTES + 1);
    expect(parseProfileDocument(over)).toEqual({ ok: false, code: 'too_large' });
  });

  it('measures what would be stored: defaults the schema adds count toward the limit', () => {
    const doc = documentOfSize(MAX_DOCUMENT_BYTES) as Partial<AppState>;
    // Omit two defaulted keys, then pad the raw input back up to exactly the limit.
    delete doc.goalRevisions;
    delete doc.goalChanges;
    const raw = clone(doc);
    raw.events![raw.events!.length - 1].id += 'e'.repeat(MAX_DOCUMENT_BYTES - documentBytes(raw));
    expect(documentBytes(raw)).toBe(MAX_DOCUMENT_BYTES);
    // Parsing restores "goalRevisions":[] and "goalChanges":[], so the stored form is larger.
    expect(parseProfileDocument(raw)).toEqual({ ok: false, code: 'too_large' });
  });

  it('validates a document at the limit quickly (validation performance)', () => {
    const doc = documentOfSize(MAX_DOCUMENT_BYTES);
    parseProfileDocument(doc); // warm-up
    const runs = 5;
    const started = performance.now();
    for (let i = 0; i < runs; i++) expect(parseProfileDocument(doc).ok).toBe(true);
    const ms = (performance.now() - started) / runs;
    console.info(`validation of a ${MAX_DOCUMENT_BYTES}-byte document: ${ms.toFixed(1)} ms`);
    // Well inside the route's budget: body read 3 s, RPC 4 s, maxDuration 30 s.
    expect(ms).toBeLessThan(1_000);
  });
});

describe('representative documents (T-V9, revised D3 condition)', () => {
  const documents = {
    ...demoJourneyDocuments(),
    heavyRealistic: heavyRealisticDocument(),
    schemaMaximum: schemaMaximumDocument(),
  };
  const sizes = Object.fromEntries(Object.entries(documents).map(([k, d]) => [k, size(d)]));

  it('records the compact size of each document', () => {
    console.info('T-V9 compact sizes (bytes):', JSON.stringify(sizes));
    for (const doc of Object.values(documents)) expect(sameDocument(doc, doc)).toBe(true);
  });

  it('(a) the demo journeys and (b) the heavy realistic profile fit with at least 2x headroom', () => {
    for (const name of [...Object.keys(demoJourneyDocuments()), 'heavyRealistic']) {
      expect(sizes[name], name).toBeLessThanOrEqual(MAX_DOCUMENT_BYTES / 2);
      expect(parseProfileDocument(documents[name as keyof typeof documents]), name).toMatchObject({
        ok: true,
      });
    }
  });

  it('(c) the schema-maximum document is under the limit and accepted (no headroom required)', () => {
    expect(sizes.schemaMaximum).toBeLessThanOrEqual(MAX_DOCUMENT_BYTES);
    expect(parseProfileDocument(documents.schemaMaximum)).toMatchObject({ ok: true });
  });
});
