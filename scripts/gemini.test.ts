import assert from 'node:assert/strict';
import { test } from 'node:test';
import { extractWithGemini } from '../src/server/gemini.ts';

// Isolated adapter fixtures. The live smoke command uses the real network.
const env = { GEMINI_API_KEY: 'test-key', GEMINI_MODEL: 'gemini-4-hydrogen' };
const report = "L'irrigation est coupée aujourd'hui.";
const extraction = {
  language: 'fr',
  facts: [{
    category: 'resource_issue', code: 'irrigation_interrupted', polarity: 'present',
    certainty: 'explicit', quote: "L'irrigation est coupée",
  }],
  missing: ['observed_at', 'affected_extent'],
  reviewFlags: [],
};

function completion(content: string | null, finishReason = 'stop', refusal?: string) {
  return {
    model: 'gemini-4-hydrogen',
    choices: [{ finish_reason: finishReason, message: { content, refusal, reasoning_content: 'private reasoning' } }],
    usage: { prompt_tokens: 80, completion_tokens: 25, total_tokens: 105, completion_tokens_details: { reasoning_tokens: 9 } },
  };
}

test('posts a strict schema and uses final content while ignoring reasoning', async () => {
  const result = await extractWithGemini(report, {
    env,
    request: async (url, init) => {
      assert.equal(url, 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions');
      assert.equal(init?.method, 'POST');
      assert.equal(init?.redirect, 'error');
      assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer test-key');
      const body = JSON.parse(String(init?.body));
      assert.equal(body.model, env.GEMINI_MODEL);
      assert.equal(body.reasoning_effort, 'low');
      assert.equal(body.messages[1].content, report);
      assert.equal(body.response_format.type, 'json_schema');
      assert.equal(body.response_format.json_schema.strict, true);
      assert.equal(body.response_format.json_schema.schema.additionalProperties, false);
      return Response.json(completion(JSON.stringify(extraction)));
    },
  });

  assert(result.ok, JSON.stringify(result));
  assert.deepEqual(result.extraction, extraction);
  assert.deepEqual(result.usage, { prompt: 80, completion: 25, total: 105, reasoning: 9 });
  assert(!JSON.stringify(result).includes('private reasoning'));
});

const failureCases = [
  ['empty_response', completion(null), 200],
  ['truncated_response', completion('{', 'length'), 200],
  ['invalid_json', completion('{'), 200],
  ['provider_refusal', completion(null, 'stop', 'private refusal'), 200],
  ['provider_refusal', completion(null, 'content_filter'), 200],
  ['invalid_e01_extraction', completion(JSON.stringify({ ...extraction, score: 100 })), 200],
  ['ungrounded_evidence', completion(JSON.stringify({
    ...extraction, facts: [{ ...extraction.facts[0], quote: 'invented quote' }],
  })), 200],
  ['unsupported_structured_output', { error: { message: 'response_format is unsupported' } }, 400],
  ['authentication_failed', [{ error: { details: [{ reason: 'API_KEY_INVALID' }] } }], 400],
  ['authentication_failed', {}, 401],
  ['quota_exhausted', { error: { status: 'RESOURCE_EXHAUSTED', message: 'quota exhausted' } }, 429],
  ['rate_limited', {}, 429],
  ['service_unavailable', {}, 503],
] as const;

for (const [code, payload, status] of failureCases) {
  test(`maps HTTP ${status} to ${code} without exposing raw response data`, async () => {
    const result = await extractWithGemini(report, { env, request: async () => Response.json(payload, { status }) });
    assert(!result.ok);
    assert.equal(result.error, code);
    assert.equal(result.httpStatus, status);
    assert(!JSON.stringify(result).includes('private refusal'));
  });
}

test('rejects a long report before contacting the provider', async () => {
  const request = async () => { throw new Error('unexpected request'); };
  const result = await extractWithGemini('🙂'.repeat(1501), { env, request });
  assert(!result.ok);
  assert.equal(result.error, 'invalid_report');
  assert.equal(result.requestAttempted, false);
});

test('classifies a provider deadline error without returning its message', async () => {
  const request = async () => { throw new DOMException('private network details', 'TimeoutError'); };
  const result = await extractWithGemini(report, { env, request });
  assert(!result.ok);
  assert.equal(result.error, 'timeout_8s');
  assert(!JSON.stringify(result).includes('private network details'));
});
