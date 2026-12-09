/** The AI services you can choose in ai.config. All except Ollama use the same "chat completions" format. */
export type Provider = 'ollama' | 'groq' | 'openai' | 'gemini' | 'anthropic' | 'openrouter' | 'custom';

export const PROVIDERS: Record<Provider, { title: string; url: string; keyName: string; model: string; keyPage: string }> = {
  ollama: { title: 'Ollama (local, free, no key)', url: '', keyName: '', model: 'llama3.2:3b', keyPage: '' },
  groq: { title: 'Groq', url: 'https://api.groq.com/openai/v1', keyName: 'GROQ_API_KEY', model: 'openai/gpt-oss-120b', keyPage: 'https://console.groq.com/keys' },
  openai: { title: 'OpenAI', url: 'https://api.openai.com/v1', keyName: 'OPENAI_API_KEY', model: 'gpt-5.4-mini', keyPage: 'https://platform.openai.com/api-keys' },
  gemini: { title: 'Google Gemini', url: 'https://generativelanguage.googleapis.com/v1beta/openai', keyName: 'GEMINI_API_KEY', model: 'gemini-3.8-flash', keyPage: 'https://aistudio.google.com/apikey' },
  anthropic: { title: 'Anthropic Claude', url: 'https://api.anthropic.com/v1', keyName: 'ANTHROPIC_API_KEY', model: 'claude-haiku-5-5', keyPage: 'https://console.anthropic.com/settings/keys' },
  // These two have no default: set "model" (and for custom also "apiURL") in ai.config
  openrouter: { title: 'OpenRouter (many models, one key)', url: 'https://openrouter.ai/api/v1', keyName: 'OPENROUTER_API_KEY', model: '', keyPage: 'https://openrouter.ai/keys' },
  custom: { title: 'Any OpenAI-compatible service', url: '', keyName: 'AI_API_KEY', model: '', keyPage: '' },
};
