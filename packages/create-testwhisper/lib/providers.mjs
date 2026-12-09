// What the setup asks about each AI service. The engine has the matching list in src/providers.ts (a test compares them).
export const PROVIDERS = {
  ollama: { title: 'Ollama            local, free, no key, private', keyName: '', model: 'llama3.2:3b', keyPage: '' },
  groq: { title: 'Groq              cloud, has a free plan', keyName: 'GROQ_API_KEY', model: 'openai/gpt-oss-120b', keyPage: 'https://console.groq.com/keys' },
  openai: { title: 'OpenAI            cloud', keyName: 'OPENAI_API_KEY', model: 'gpt-5.4-mini', keyPage: 'https://platform.openai.com/api-keys' },
  gemini: { title: 'Google Gemini     cloud', keyName: 'GEMINI_API_KEY', model: 'gemini-3.8-flash', keyPage: 'https://aistudio.google.com/apikey' },
  anthropic: { title: 'Anthropic Claude  cloud', keyName: 'ANTHROPIC_API_KEY', model: 'claude-haiku-5-5', keyPage: 'https://console.anthropic.com/settings/keys' },
  openrouter: { title: 'OpenRouter        many models with one key', keyName: 'OPENROUTER_API_KEY', model: '', keyPage: 'https://openrouter.ai/keys' },
  custom: { title: 'Other             any OpenAI-compatible service (LM Studio, vLLM, your company)', keyName: 'AI_API_KEY', model: '', keyPage: '' },
};
