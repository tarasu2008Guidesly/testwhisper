import fs from 'node:fs';
import path from 'node:path';
import { PROVIDERS, type Provider } from './providers';
import type { CustomTool, ToolName } from './tools';

export type AiConfig = {
  /** The website under test. */
  baseURL: string;
  /** Sites the AI may use. Default: only the host of baseURL. Supports "*.example.com". */
  allowedHosts?: string[];
  /** Which AI service to use. 'ollama' is local and needs no key. The others need a key in .env. */
  provider?: Provider;
  /** Model name. It must support tool calling. */
  model?: string;
  /** Address of the AI service. Only needed for provider 'custom', for example "http://localhost:1234/v1". */
  apiURL?: string;
  /**
   * Save the steps of a passed instruction in .testwhisper/ and repeat them without AI next time.
   * If a saved step stops working, the AI takes over and saves the new steps.
   */
  saveSteps?: boolean;
  /** Let the AI send forms (log in, search, sign up). Turn on only for a test site. */
  allowFormSubmit?: boolean;
  /** Let the AI use carts and place orders. Turn on only for a test site. Payments stay blocked. */
  allowOrders?: boolean;
  /** Extra words the AI must never click, for example ["Archive project"]. */
  blockedActions?: string[];
  /** Names of .env values the AI may type into password fields without ever seeing them. */
  secrets?: string[];
  /** Tools to switch off. Fewer tools = fewer tokens. */
  disabledTools?: ToolName[];
  /** Your own tools (ai.config.ts / .js only). */
  tools?: Record<string, CustomTool>;
  /** Maximum number of AI replies for one instruction. */
  maxSteps?: number;
  /** Seconds to wait for one AI reply. Local models on a slow computer may need more. */
  replyTimeout?: number;
  /** Extra Ollama options, for example { "num_gpu": 0 } to run on the CPU only. */
  ollamaOptions?: Record<string, unknown>;
  /**
   * A stronger model, used only when the main model cannot finish a step.
   * Example: { provider: 'groq', model: 'openai/gpt-oss-120b' }, or { model: 'qwen3:8b' } for a bigger local model.
   */
  fallbackModel?: { provider?: Provider; model: string; apiURL?: string } | null;
  /** Button names that close cookie banners and similar pop-ups whenever they appear. [] switches this off. */
  dismissButtons?: string[];
  /**
   * Notes about your application that the AI reads before each step (RAG). Put .md or .txt files in this folder:
   * other names for buttons, where things are, business rules. Fixes the AI made are added automatically.
   */
  knowledge?: {
    /** Folder with the notes. Default: "knowledge" */
    folder?: string;
    /** 'keywords' (default, no download) or 'ollama' (finds notes by meaning; run: ollama pull nomic-embed-text) */
    search?: 'keywords' | 'ollama';
    /** Embedding model for search 'ollama'. Default: nomic-embed-text */
    embeddingModel?: string;
    /** Number of notes given to the AI for each step. Default: 3 */
    topK?: number;
  };
};

export type ResolvedConfig = Required<AiConfig> & { knowledge: Required<NonNullable<AiConfig['knowledge']>> };

export const DEFAULT_DISMISS = ['Accept', 'Accept all', 'Accept cookies', 'Allow all', 'Got it'];

/** Gives autocomplete in ai.config.ts. */
export function defineAiConfig(config: AiConfig): AiConfig {
  return config;
}

export function loadEnvFile(dir: string) {
  const file = path.join(dir, '.env');
  // Values that are already set (for example by CI) win over the file
  if (fs.existsSync(file)) process.loadEnvFile(file);
}

const CONFIG_FILES = ['ai.config.ts', 'ai.config.mts', 'ai.config.js', 'ai.config.mjs', 'ai.config.json'];

export function findConfigFile(dir: string): string | undefined {
  return CONFIG_FILES.map((name) => path.join(dir, name)).find((file) => fs.existsSync(file));
}

export function loadConfig(dir: string, overrides: Partial<AiConfig> = {}): ResolvedConfig {
  loadEnvFile(dir);
  const file = findConfigFile(dir);
  let loaded: any = {};
  if (file) {
    try {
      loaded = require(file);
    } catch (error) {
      // A typing mistake in the settings file gives a confusing message, so say where to look
      const message = String((error as Error).message).split('\n')[0];
      const where = String((error as Error).stack ?? '').match(/ai\.config\.\w+:(\d+)/)?.[1];
      throw new Error(
        `${path.basename(file)} has a mistake${where ? ` near line ${where}` : ''}: ${message}\n` +
          `   Check the quotes and commas around what you changed last. Text needs quotes: model: 'llama3.2:3b',`,
      );
    }
  }
  return resolveConfig({ ...(loaded.default ?? loaded) }, overrides);
}

export function resolveConfig(config: Partial<AiConfig>, overrides: Partial<AiConfig> = {}): ResolvedConfig {
  const merged = { ...config, ...overrides };
  if (!merged.baseURL) throw new Error('testwhisper: set baseURL in your ai.config file.');

  let base: URL;
  try {
    base = new URL(merged.baseURL);
  } catch {
    throw new Error(`testwhisper: baseURL "${merged.baseURL}" is not a full address. Example: https://staging.example.com`);
  }

  // A test that switches to another site must not keep access to the first one
  const inheritedHosts = overrides.baseURL && !overrides.allowedHosts ? undefined : merged.allowedHosts;
  const provider = merged.provider ?? 'ollama';
  const service = PROVIDERS[provider];
  if (!service) throw new Error(`testwhisper: unknown provider "${provider}". Use one of: ${Object.keys(PROVIDERS).join(', ')}`);
  const model = merged.model || service.model;
  if (!model) throw new Error(`testwhisper: set "model" in ai.config for provider "${provider}".`);
  const apiURL = merged.apiURL || service.url;
  if (provider === 'custom' && !apiURL) throw new Error('testwhisper: set "apiURL" in ai.config for provider "custom".');

  return {
    baseURL: merged.baseURL,
    allowedHosts: inheritedHosts ?? (base.host ? [base.host] : []),
    provider,
    model,
    apiURL: apiURL.replace(/\/$/, ''),
    saveSteps: merged.saveSteps ?? false,
    allowFormSubmit: merged.allowFormSubmit ?? false,
    allowOrders: merged.allowOrders ?? false,
    blockedActions: merged.blockedActions ?? [],
    secrets: merged.secrets ?? [],
    disabledTools: merged.disabledTools ?? [],
    tools: merged.tools ?? {},
    maxSteps: merged.maxSteps ?? 25,
    replyTimeout: merged.replyTimeout ?? 240,
    ollamaOptions: merged.ollamaOptions ?? {},
    fallbackModel: merged.fallbackModel ?? null,
    dismissButtons: merged.dismissButtons ?? DEFAULT_DISMISS,
    knowledge: {
      folder: merged.knowledge?.folder ?? 'knowledge',
      search: merged.knowledge?.search ?? 'keywords',
      embeddingModel: merged.knowledge?.embeddingModel ?? 'nomic-embed-text',
      topK: merged.knowledge?.topK ?? 3,
    },
  };
}
