import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseExtraction } from '../src/server/extraction.ts';

// Local contract fixtures. No provider calls or provider responses are involved.
const french = "L'irrigation est coupée aujourd'hui.";
const extraction = {
  language: 'fr',
  facts: [{
    category: 'resource_issue',
    code: 'irrigation_interrupted',
    polarity: 'present',
    certainty: 'explicit',
    quote: "L'irrigation est coupée",
  }],
  missing: ['observed_at', 'affected_extent'],
  reviewFlags: [],
};

test('accepts a grounded French extraction after Unicode normalization', () => {
  assert.deepEqual(parseExtraction(extraction, french.normalize('NFD')), extraction);
});

test('accepts Tunisian Arabic quotes from the source text', () => {
  const arabicExtraction = {
    ...extraction,
    language: 'tn_ar',
    facts: [{ ...extraction.facts[0], quote: 'الماء تقصّ' }],
  };
  assert.deepEqual(parseExtraction(arabicExtraction, 'الماء تقصّ اليوم'), arabicExtraction);
});

const fact = extraction.facts[0];
const invalidCases = {
  'missing field': { ...extraction, missing: undefined },
  'extra field': { ...extraction, score: 4 },
  'extra fact field': { ...extraction, facts: [{ ...fact, observedAt: 'today' }] },
  'unsupported language': { ...extraction, language: 'ar' },
  'wrong category for code': { ...extraction, facts: [{ ...fact, category: 'symptom' }] },
  'duplicate fact code': { ...extraction, facts: [fact, fact] },
  'duplicate missing code': { ...extraction, missing: ['observed_at', 'observed_at'] },
  'duplicate review flag': { ...extraction, reviewFlags: ['ambiguous_claim', 'ambiguous_claim'] },
  'oversized array': { ...extraction, facts: Array(7).fill(fact) },
  'invented quote': { ...extraction, facts: [{ ...fact, quote: 'panne de pompe' }] },
  'blank quote': { ...extraction, facts: [{ ...fact, quote: ' ' }] },
};

for (const [name, invalid] of Object.entries(invalidCases)) {
  test(`rejects ${name}`, () => {
    assert.throws(() => parseExtraction(invalid, french));
  });
}
