import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ResolvedConfig } from './config';
import { PROVIDERS } from './providers';
import type { Tool, ToolInput } from './tools';

/**
 * Talks to the AI model with plain HTTP, so users install no extra AI packages.
 * Ollama has its own format. Every other service uses the OpenAI "chat completions" format.
 */

export type ToolCall = {
  id: string;
  name: string;
  args: Record<string, unknown>;
  // The call exactly as the service sent it. Gemini needs its extra fields back in the next request.
  raw?: unknown;
};
export type Message =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string; toolCalls: ToolCall[] }
  | { role: 'tool'; content: string; callId: string; name: string };
export type Reply = { content: string; toolCalls: ToolCall[] };

/** A problem with the AI service itself, not with the website under test. */
export class AiServiceError extends Error {}

const jsonType = (input: ToolInput) => (typeof input === 'string' ? { type: input } : { type: 'string', enum: input });

const toolSchemas = (tools: Record<string, Tool>) =>
  Object.entries(tools).map(([name, tool]) => ({
    type: 'function',
    function: {
      name,
      description: tool.description,
      parameters: {
        type: 'object',
        properties: Object.fromEntries(Object.entries(tool.input).map(([key, input]) => [key, jsonType(input)])),
        required: Object.keys(tool.input),
      },
    },
  }));

export async function askModel(config: ResolvedConfig, messages: Message[], tools: Record<string, Tool> = {}): Promise<Reply> {
  return config.provider === 'ollama' ? askOllama(config, messages, tools) : askChatCompletions(config, messages, tools);
}

// ---------------------------------------------------------------- Ollama

/** OLLAMA_HOST is Ollama's own setting. It can be "0.0.0.0", "host:port" or a full address. */
export function ollamaUrl(): string {
  const host = process.env.OLLAMA_HOST?.trim() || '127.0.0.1:11434';
  const url = new URL(/^https?:\/\//.test(host) ? host : `http://${host}`);
  if (url.hostname === '0.0.0.0') url.hostname = '127.0.0.1';
  if (!url.port && url.protocol === 'http:') url.port = '11434';
  return url.origin;
}

/**
 * A model that crashed on the graphics card of this computer is remembered here, so later runs start on the CPU
 * instead of crashing first. It is about this computer, not the project, so it is kept in the user's folder.
 * npx testwhisper doctor --retry-gpu forgets it, for example after updating Ollama or the graphics driver.
 */
export const GPU_FILE = path.join(process.env.TESTWHISPER_HOME || path.join(os.homedir(), '.testwhisper'), 'ollama-cpu.json');
export type CpuNote = { date: string; reason: string };

export function readCpuNotes(): Record<string, CpuNote> {
  try {
    return JSON.parse(fs.readFileSync(GPU_FILE, 'utf8'));
  } catch {
    return {};
  }
}

export function writeCpuNotes(notes: Record<string, CpuNote>) {
  try {
    if (!Object.keys(notes).length) return fs.rmSync(GPU_FILE, { force: true });
    fs.mkdirSync(path.dirname(GPU_FILE), { recursive: true });
    fs.writeFileSync(GPU_FILE, `${JSON.stringify(notes, null, 2)}\n`);
  } catch {
    // Only a speed-up: without the file, the next run finds out again
  }
}

const cpuOnly = new Set<string>(Object.keys(readCpuNotes()));
let toldCpu = false;

async function askOllama(config: ResolvedConfig, messages: Message[], tools: Record<string, Tool>): Promise<Reply> {
  const send = (options: Record<string, unknown>) =>
    post(config, `${ollamaUrl()}/api/chat`, {}, {
      model: config.model,
      stream: false,
      // Keep the model loaded between calls: loading it again is the slowest part on a CPU
      keep_alive: '30m',
      // Models that can "think" are much faster without it, and these steps are simple
      think: false,
      options: { temperature: 0, num_ctx: 8192, ...options },
      ...(Object.keys(tools).length && { tools: toolSchemas(tools) }),
      messages: messages.map((message) => {
        if (message.role === 'assistant') {
          return { role: 'assistant', content: message.content, tool_calls: message.toolCalls.map((c) => ({ function: { name: c.name, arguments: c.args } })) };
        }
        if (message.role === 'tool') return { role: 'tool', tool_name: message.name, content: message.content };
        return message;
      }),
    });

  const onCpu = { num_gpu: 0 };
  const useCpu = cpuOnly.has(config.model) && config.ollamaOptions.num_gpu === undefined;
  if (useCpu && !toldCpu) {
    toldCpu = true;
    console.log(`ℹ️ ${config.model} runs on the CPU on this computer: it crashed on the graphics card before. To try the graphics card again: npx testwhisper doctor --retry-gpu`);
  }
  let response = await send({ ...(useCpu && onCpu), ...config.ollamaOptions });
  // A 500 usually means the model did not fit on the graphics card, or its driver failed. Try once more on the CPU.
  if (response.status === 500 && !cpuOnly.has(config.model) && config.ollamaOptions.num_gpu === undefined) {
    const reason = String((response.body as any)?.error ?? 'unknown error').split('\n')[0].slice(0, 200);
    console.warn(`⚠️ ${config.model} crashed on the graphics card (Ollama said: ${reason}). Trying the CPU (slower).`);
    cpuOnly.add(config.model);
    response = await send({ ...onCpu, ...config.ollamaOptions });
    if (response.status === 200) {
      writeCpuNotes({ ...readCpuNotes(), [config.model]: { date: new Date().toISOString().slice(0, 10), reason } });
      console.warn(`   It works on the CPU. Saved: from now on ${config.model} starts on the CPU on this computer, with no crash first.`);
      console.warn('   To use the graphics card again after updating Ollama or the graphics driver: npx testwhisper doctor --retry-gpu');
    }
  }

  const body: any = response.body;
  if (response.status === 404) throw new AiServiceError(`The model "${config.model}" is not installed. Run: ollama pull ${config.model}`);
  if (response.status !== 200) {
    const memory = response.status === 500 ? ' The computer may not have enough free memory: close other apps or use a smaller model.' : '';
    throw new AiServiceError(`Ollama error ${response.status}: ${body?.error ?? 'unknown'}.${memory}`);
  }
  return {
    content: body.message?.content ?? '',
    toolCalls: (body.message?.tool_calls ?? []).map((call: any, index: number) => ({
      id: `call_${messages.length}_${index}`,
      name: call.function?.name ?? '',
      args: parseArgs(call.function?.arguments),
    })),
  };
}

// ---------------------------------------------------------------- all other services

async function askChatCompletions(config: ResolvedConfig, messages: Message[], tools: Record<string, Tool>): Promise<Reply> {
  const { keyName, keyPage } = PROVIDERS[config.provider];
  const key = process.env[keyName];
  // A custom service on your own computer may not need a key
  if (!key && config.provider !== 'custom') throw new AiServiceError(`${keyName} is empty. Add it to .env (get a key: ${keyPage}).`);

  for (let attempt = 1; ; attempt++) {
    const { status, body, headers } = await post(config, `${config.apiURL}/chat/completions`, key ? { authorization: `Bearer ${key}` } : {}, {
      model: config.model,
      ...(Object.keys(tools).length && { tools: toolSchemas(tools) }),
      messages: messages.map((message) => {
        if (message.role === 'assistant') {
          return {
            role: 'assistant',
            content: message.content,
            ...(message.toolCalls.length && {
              tool_calls: message.toolCalls.map((c) => c.raw ?? { id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.args) } }),
            }),
          };
        }
        if (message.role === 'tool') return { role: 'tool', tool_call_id: message.callId, content: message.content };
        return message;
      }),
    });

    if (status === 200) {
      const message = body.choices?.[0]?.message ?? {};
      return {
        content: message.content ?? '',
        toolCalls: (message.tool_calls ?? []).map((call: any) => ({ id: call.id, name: call.function?.name ?? '', args: parseArgs(call.function?.arguments), raw: call })),
      };
    }

    // 429 = too many requests for your plan; "tool_use_failed" = the model wrote a broken tool call
    const error = Array.isArray(body) ? body[0]?.error : body?.error;
    const retry = status === 429 || status >= 500 || error?.code === 'tool_use_failed';
    const wait = Number(headers.get('retry-after')) || 2 * attempt;
    if (retry && attempt < 5 && wait <= 60) {
      if (status === 429) console.warn(`⏳ The limit of your ${config.provider} plan is reached. Waiting ${wait}s...`);
      await new Promise((resolve) => setTimeout(resolve, wait * 1000));
      continue;
    }
    if (status === 401 || status === 403) throw new AiServiceError(`${config.provider} did not accept ${keyName}. Check the value in .env.`);
    throw new AiServiceError(`${config.provider} error ${status}: ${error?.message ?? 'unknown'}`);
  }
}

// ---------------------------------------------------------------- shared

async function post(config: ResolvedConfig, url: string, headers: Record<string, string>, data: unknown) {
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(data),
      signal: AbortSignal.timeout(config.replyTimeout * 1000),
    });
    return { status: response.status, headers: response.headers, body: (await response.json().catch(() => null)) as any };
  } catch (error) {
    if ((error as Error).name === 'TimeoutError') {
      throw new AiServiceError(`The AI did not answer within ${config.replyTimeout}s. Use a smaller model, or raise replyTimeout in ai.config.`);
    }
    const help = config.provider === 'ollama' ? 'Is Ollama running? Open the Ollama app, or install it from https://ollama.com' : 'Check your internet connection.';
    throw new AiServiceError(`Could not reach ${new URL(url).origin}. ${help}`);
  }
}

function parseArgs(args: unknown): Record<string, unknown> {
  if (typeof args !== 'string') return (args as Record<string, unknown>) ?? {};
  try {
    return JSON.parse(args) ?? {};
  } catch {
    return {};
  }
}
