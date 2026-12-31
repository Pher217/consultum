import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyEnvOverrides, parseConfig, resolveAdvisorChain } from '../src/config.js';
import { createProvider } from '../src/providers/index.js';
import { runDoctor } from '../src/cli.js';

const hosts = [
  ['cheaper-inference', 'https://api.cheaperinference.com/v1', 'CHEAPER_INFERENCE_API_KEY'],
  ['freeai', 'https://www.freeai.com/api/v1', 'FREEAI_API_KEY'],
];

for (const [provider, base, key] of hosts) {
  const config = (extra = {}) => parseConfig(JSON.stringify({
    models: { advice: { provider, id: 'my-model', trust: 'untrusted', ...extra } },
    roles: { advisor: ['advice'] },
  }));

  test(`${provider}: fixed destination, dedicated key, no tools and normal usage`, async (t) => {
    const cfg = applyEnvOverrides(config(), { CONSULTUM_MODEL_ADVICE_ID: 'override' });
    assert.deepEqual(resolveAdvisorChain(cfg, { sensitive: true }), []);
    const [model] = resolveAdvisorChain(cfg, { sensitive: false });
    const env = process.env;
    t.after(() => { process.env = env; });
    process.env = { OPENAI_API_KEY: 'other', CHEAPER_INFERENCE_API_KEY: 'one', FREEAI_API_KEY: 'two' };
    delete process.env[key];
    const calls = [];
    const client = createProvider(model, {
      async httpPostJson(url, body, options) {
        calls.push({ url, body, options });
        return { choices: [{ message: { content: ' advice ' } }], usage: { prompt_tokens: 7, completion_tokens: 2 } };
      },
    });
    await assert.rejects(client.invoke('question'), new RegExp(key));
    process.env[key] = '  ';
    await assert.rejects(client.invoke('question'), new RegExp(key));
    assert.equal(calls.length, 0);
    process.env[key] = 'fixture';
    const answer = await client.invoke('question', { system: 'system', timeoutMs: 1234 });
    assert.deepEqual(answer, { text: 'advice', usage: { promptTokens: 7, completionTokens: 2 } });
    assert.deepEqual(calls, [{
      url: `${base}/chat/completions`,
      body: {
        model: 'override', stream: false,
        messages: [{ role: 'system', content: 'system' }, { role: 'user', content: 'question' }],
      },
      options: { headers: { Authorization: 'Bearer fixture' }, timeoutMs: 1234, redirect: 'error' },
    }]);
  });

  test(`${provider}: configuration cannot redirect requests or borrow credentials`, () => {
    const valid = config();
    const usage = { kind: 'usage' };
    for (const extra of [
      { base_url: 'https://example.org' }, { apiKeyEnv: 'OPENAI_API_KEY' },
      { api_key_file: './another-key' }, { tokenFile: './another-token' },
    ]) assert.throws(() => config(extra), usage);
    assert.throws(() => applyEnvOverrides(valid, { CONSULTUM_MODEL_ADVICE_BASE_URL: 'https://example.org' }), usage);
    assert.throws(() => createProvider({ ...valid.models.advice, baseUrl: 'https://example.org' }), usage);
  });

  test(`${provider}: rejects blank replies, stops on timeout and keeps errors private`, async (t) => {
    const env = process.env;
    t.after(() => { process.env = env; });
    process.env = { [key]: 'private-fixture' };
    const model = config().models.advice;
    const empty = createProvider(model, { httpPostJson: async () => ({ choices: [{ message: { content: ' ' } }] }) });
    await assert.rejects(empty.invoke('question'), { kind: 'provider-error', message: /no content/ });
    for (const finish_reason of ['length', 'content_filter']) {
      const partial = createProvider(model, {
        httpPostJson: async () => ({ choices: [{ finish_reason, message: { content: 'incomplete' } }] }),
      });
      await assert.rejects(partial.invoke('question'), { kind: 'provider-error', message: /incomplete reply/ });
    }
    const failure = createProvider(model, { httpPostJson: async () => { throw new Error('HTTP 401 private-fixture'); } });
    await assert.rejects(failure.invoke('question'), (e) => {
      assert.equal(e.kind, 'provider-error');
      assert.doesNotMatch(`${e.message} ${e.cause}`, /private-fixture/);
      return true;
    });
    t.mock.method(globalThis, 'fetch', async (url, { redirect, signal }) => {
      assert.equal(redirect, 'error');
      return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
    });
    await assert.rejects(createProvider(model).invoke('question', { timeoutMs: 10 }), /timed out/);
  });

  test(`${provider}: doctor checks reachability without sending a credential`, async (t) => {
    const env = process.env;
    t.after(() => { process.env = env; });
    process.env = { OPENAI_API_KEY: 'other' };
    const calls = [];
    t.mock.method(globalThis, 'fetch', async (url, init) => {
      calls.push([url, init.headers, init.body]);
      return { status: 401 };
    });
    const lines = [];
    const run = () => runDoctor({ flags: {}, config: config(), out: (line) => lines.push(line), err: assert.fail });
    assert.equal(await run(), 12);
    assert.match(lines.join('\n'), /not-authed/);
    process.env[key] = 'fixture';
    assert.equal(await run(), 0);
    assert.match(lines.join('\n'), /ok-unverified/);
    assert.deepEqual(calls, [[`${base}/models`, undefined, undefined], [`${base}/models`, undefined, undefined]]);
  });
}
