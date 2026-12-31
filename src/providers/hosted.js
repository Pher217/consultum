import { ConsultumError, KIND } from '../errors.js';
import { create as openai } from './openai.js';

// Keep doctor and inference on the same endpoint and credential.
const PRESETS = new Map([
  ['cheaper-inference', { base: 'https://api.cheaperinference.com/v1', keyEnv: 'CHEAPER_INFERENCE_API_KEY' }],
  ['freeai', { base: 'https://www.freeai.com/api/v1', keyEnv: 'FREEAI_API_KEY' }],
]);

export function hostedPreset(model) {
  const preset = PRESETS.get(model.provider);
  if (!preset) return null;
  if (
    (model.baseUrl != null && model.baseUrl !== preset.base) ||
    (model.apiKeyEnv != null && model.apiKeyEnv !== preset.keyEnv) ||
    model.apiKeyFile != null || model.tokenFile != null || model.tokenEnv != null
  ) {
    throw new ConsultumError(
      KIND.USAGE,
      `${model.provider} uses a fixed endpoint and ${preset.keyEnv}. Use openai-compatible for custom hosts or credentials.`,
    );
  }
  return preset;
}

export function create(model, deps) {
  return openai(model, deps, hostedPreset(model));
}
