import { z } from 'zod';

const codesByCategory = {
  observation: ['dry_soil', 'reported_heat'],
  symptom: ['wilting', 'leaf_yellowing'],
  resource_issue: ['irrigation_interrupted', 'low_water_supply'],
} as const;

const factCodes = Object.values(codesByCategory).flat();
const missingCodes = ['observed_at', 'affected_extent', 'irrigation_status'] as const;
const reviewFlags = ['ambiguous_claim', 'conflicting_claims', 'no_relevant_content'] as const;

const factSchema = z.strictObject({
  category: z.enum(['observation', 'symptom', 'resource_issue']),
  code: z.enum(factCodes),
  polarity: z.enum(['present', 'absent', 'unclear']),
  certainty: z.enum(['explicit', 'ambiguous']),
  quote: z.string(),
});

const extractionSchema = z.strictObject({
  language: z.enum(['fr', 'tn_ar', 'mixed', 'unknown']),
  facts: z.array(factSchema).max(factCodes.length),
  missing: z.array(z.enum(missingCodes)).max(missingCodes.length),
  reviewFlags: z.array(z.enum(reviewFlags)).max(reviewFlags.length),
});

const { $schema, ...providerSchema } = z.toJSONSchema(extractionSchema);
export const extractionJsonSchema = providerSchema;

export class UngroundedEvidenceError extends Error {}

export function parseExtraction(value: unknown, report: string) {
  const extraction = extractionSchema.parse(value);
  const normalizedReport = report.normalize('NFC');

  const codes = extraction.facts.map((fact) => fact.code);
  for (const values of [codes, extraction.missing, extraction.reviewFlags]) {
    if (new Set<string>(values).size !== values.length) {
      throw new Error('E01 extraction contains duplicate codes');
    }
  }

  for (const fact of extraction.facts) {
    if (!codesByCategory[fact.category].some((code) => code === fact.code)) {
      throw new Error('E01 extraction contains an unsupported category and code pair');
    }
    if (!fact.quote.trim() || !normalizedReport.includes(fact.quote.normalize('NFC'))) {
      throw new UngroundedEvidenceError('E01 extraction contains a quote absent from the report');
    }
  }

  return extraction;
}
