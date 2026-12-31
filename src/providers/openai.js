// openai / openai-compatible — the OpenAI Chat Completions API and any endpoint that speaks it
// (Together, Groq, OpenRouter, local vLLM, LM Studio, …) via `base_url`. Request-shaped: no `tools`
// key is sent. The API key is read from the env var named by the model's `api_key_env`
// (default OPENAI_API_KEY) — never from config.

import { ConsultumError, KIND } from '../errors.js';
import { redactSecrets } from '../redact.js';
import { resolveCredential } from '../credential.js';

const DEFAULT_BASE = 'https://api.openai.com';
const DEFAULT_TIMEOUT_MS = 240_000;

export function create(model, deps, preset = null) {
  const base = preset?.base || `${(model.baseUrl || DEFAULT_BASE).replace(/\/$/, '')}/v1`;
  const keyEnv = preset?.keyEnv || model.apiKeyEnv || 'OPENAI_API_KEY';
  const label = preset ? model.provider : 'openai';
  return {
    provider: model.provider,
    model,
    async invoke(prompt, { timeoutMs = model.timeoutMs || DEFAULT_TIMEOUT_MS, system } = {}) {
      const credential = resolveCredential({
        envName: keyEnv, filePath: preset ? null : model.apiKeyFile,
        configDir: model.configDir, label: `${model.name} api key`,
      });
      const key = preset ? credential?.trim() : credential;
      if (preset && !key) throw new ConsultumError(KIND.PROVIDER_ERROR, `${label}: ${keyEnv} not set`);
      if (!key) throw new ConsultumError(KIND.PROVIDER_ERROR, `no API key for model ${model.id} (${keyEnv} not set and no api_key_file)`);
      const messages = [];
      if (system) messages.push({ role: 'system', content: system });
      messages.push({ role: 'user', content: prompt });
      let data;
      try {
        data = await deps.httpPostJson(
          `${base}/chat/completions`,
          { model: model.id, messages, stream: false },
          { headers: { Authorization: `Bearer ${key}` }, timeoutMs, ...(preset && { redirect: 'error' }) },
        );
      } catch (err) {
        // Redact the CAUSE too, not just the message: the raw provider error can carry the key (e.g.
        // a URL with the token), and whole-error logging would surface `err.cause` verbatim.
        const message = String(err?.message || err);
        const detail = redactSecrets(preset ? message.replaceAll(key, '[REDACTED]') : message);
        throw new ConsultumError(KIND.PROVIDER_ERROR, `${label} (${model.id}) failed: ${detail}`, { cause: new Error(detail) });
      }
      const choice = data?.choices?.[0];
      if (preset && (data?.error || (choice?.finish_reason && choice.finish_reason !== 'stop'))) {
        throw new ConsultumError(KIND.PROVIDER_ERROR, `${label} (${model.id}) returned an incomplete reply`);
      }
      const text = (choice?.message?.content || '').trim();
      if (!text) throw new ConsultumError(KIND.PROVIDER_ERROR, `${label} (${model.id}) returned no content`);
      const u = data.usage;
      const usage = u ? { promptTokens: u.prompt_tokens ?? null, completionTokens: u.completion_tokens ?? null } : undefined;
      return usage ? { text, usage } : { text };
    },
  };
}
