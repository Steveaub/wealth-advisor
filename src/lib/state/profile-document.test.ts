import { describe, expect, it } from 'vitest';
import { emptyAppState, type AppState } from './contracts';
import {
  demoJourneyDocuments,
  heavyRealisticDocument,
  schemaMaximumDocument,
} from './fixtures/representative-documents';
import {
  MAX_DOCUMENT_BYTES,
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
    [
      'state over 120 KiB (T-V6)',
      { ...base, padding: 'x'.repeat(MAX_DOCUMENT_BYTES) },
      'too_large',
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

describe('representative documents (T-V9, D3 condition)', () => {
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

  it('(a) the demo journeys fit with at least 2x headroom', () => {
    for (const [name, doc] of Object.entries(demoJourneyDocuments())) {
      expect(size(doc), name).toBeLessThanOrEqual(MAX_DOCUMENT_BYTES / 2);
      expect(parseProfileDocument(doc), name).toMatchObject({ ok: true });
    }
  });

  it('(c) the schema-maximum document is refused as too large, before any database work', () => {
    expect(sizes.schemaMaximum).toBeGreaterThan(MAX_DOCUMENT_BYTES);
    expect(parseProfileDocument(documents.schemaMaximum)).toEqual({
      ok: false,
      code: 'too_large',
    });
  });

  // D3 CONDITION NOT MET (founder decision pending): the spec's heavy realistic document is
  // larger than the 120 KiB cap, so it is refused. The cap is not raised here (spec §4: "it is
  // not silently raised"). This test records the measured fact; see the PR's blocker section.
  it('(b) heavy realistic: measured over the cap, so currently refused (D3 decision pending)', () => {
    expect(sizes.heavyRealistic).toBeGreaterThan(MAX_DOCUMENT_BYTES);
    expect(parseProfileDocument(documents.heavyRealistic)).toEqual({
      ok: false,
      code: 'too_large',
    });
  });
});
