/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Provider-agnostic chat client with tool calling, called straight from the
 * app (no backend server of ours in between).
 *
 * Two wire formats cover every provider offered here:
 *  - "anthropic": Anthropic's Messages API.
 *  - "openai": the OpenAI Chat Completions format, which OpenAI, xAI (Grok),
 *    Google Gemini (its OpenAI-compatible endpoint), Mistral, Groq, DeepSeek,
 *    OpenRouter, Ollama and LM Studio all speak.
 *
 * Browser vs. desktop: a plain web page is subject to CORS, and not every
 * provider allows browser calls. Inside the desktop app (Electron), requests
 * go through `window.desktop.fetch`, which runs in the app's main process
 * and is not subject to CORS — so every provider works there.
 */

export type ToolDefinition = {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
};

export type ChatMessage = { role: 'user' | 'assistant'; content: string };

export type ProviderId =
  | 'anthropic'
  | 'openai'
  | 'xai'
  | 'google'
  | 'mistral'
  | 'groq'
  | 'deepseek'
  | 'openrouter'
  | 'ollama'
  | 'custom';

export type ProviderPreset = {
  id: ProviderId;
  label: string;
  kind: 'anthropic' | 'openai';
  baseUrl: string;
  /** Whether the base URL can be edited in settings (local/custom servers). */
  editableBaseUrl: boolean;
  keyRequired: boolean;
  keyPlaceholder: string;
  /** Where to create an API key. */
  keyUrl: string;
  defaultModel: string;
  /** Suggestions only — any model ID the provider accepts can be typed. */
  models: string[];
};

export const PROVIDERS: ProviderPreset[] = [
  {
    id: 'anthropic',
    label: 'Anthropic (Claude)',
    kind: 'anthropic',
    baseUrl: 'https://api.anthropic.com',
    editableBaseUrl: false,
    keyRequired: true,
    keyPlaceholder: 'sk-ant-...',
    keyUrl: 'https://console.anthropic.com/settings/keys',
    defaultModel: 'claude-sonnet-5',
    models: ['claude-sonnet-5', 'claude-sonnet-5-5', 'claude-opus-5-5', 'claude-haiku-4-5-20251001'],
  },
  {
    id: 'openai',
    label: 'OpenAI (GPT)',
    kind: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    editableBaseUrl: false,
    keyRequired: true,
    keyPlaceholder: 'sk-...',
    keyUrl: 'https://platform.openai.com/api-keys',
    defaultModel: 'gpt-4.1',
    models: ['gpt-4.1', 'gpt-4o', 'gpt-4o-mini', 'gpt-5'],
  },
  {
    id: 'xai',
    label: 'xAI (Grok)',
    kind: 'openai',
    baseUrl: 'https://api.x.ai/v1',
    editableBaseUrl: false,
    keyRequired: true,
    keyPlaceholder: 'xai-...',
    keyUrl: 'https://console.x.ai',
    defaultModel: 'grok-4',
    models: ['grok-4', 'grok-3', 'grok-3-mini'],
  },
  {
    id: 'google',
    label: 'Google (Gemini)',
    kind: 'openai',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    editableBaseUrl: false,
    keyRequired: true,
    keyPlaceholder: 'AIza...',
    keyUrl: 'https://aistudio.google.com/apikey',
    defaultModel: 'gemini-2.5-flash',
    models: ['gemini-2.5-flash', 'gemini-2.5-pro'],
  },
  {
    id: 'mistral',
    label: 'Mistral',
    kind: 'openai',
    baseUrl: 'https://api.mistral.ai/v1',
    editableBaseUrl: false,
    keyRequired: true,
    keyPlaceholder: 'API key',
    keyUrl: 'https://console.mistral.ai/api-keys',
    defaultModel: 'mistral-large-latest',
    models: ['mistral-large-latest', 'mistral-small-latest'],
  },
  {
    id: 'groq',
    label: 'Groq',
    kind: 'openai',
    baseUrl: 'https://api.groq.com/openai/v1',
    editableBaseUrl: false,
    keyRequired: true,
    keyPlaceholder: 'gsk_...',
    keyUrl: 'https://console.groq.com/keys',
    defaultModel: 'llama-3.3-70b-versatile',
    models: ['llama-3.3-70b-versatile'],
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    kind: 'openai',
    baseUrl: 'https://api.deepseek.com/v1',
    editableBaseUrl: false,
    keyRequired: true,
    keyPlaceholder: 'sk-...',
    keyUrl: 'https://platform.deepseek.com/api_keys',
    defaultModel: 'deepseek-chat',
    models: ['deepseek-chat'],
  },
  {
    id: 'openrouter',
    label: 'OpenRouter (any model)',
    kind: 'openai',
    baseUrl: 'https://openrouter.ai/api/v1',
    editableBaseUrl: false,
    keyRequired: true,
    keyPlaceholder: 'sk-or-...',
    keyUrl: 'https://openrouter.ai/keys',
    defaultModel: 'openai/gpt-4.1',
    models: ['openai/gpt-4.1', 'x-ai/grok-4', 'google/gemini-2.5-pro', 'meta-llama/llama-3.3-70b-instruct'],
  },
  {
    id: 'ollama',
    label: 'Ollama / LM Studio (local)',
    kind: 'openai',
    baseUrl: 'http://localhost:11434/v1',
    editableBaseUrl: true,
    keyRequired: false,
    keyPlaceholder: 'not needed for local models',
    keyUrl: 'https://ollama.com/download',
    defaultModel: 'llama3.1',
    models: ['llama3.1', 'qwen2.5', 'mistral-nemo'],
  },
  {
    id: 'custom',
    label: 'Custom (OpenAI-compatible)',
    kind: 'openai',
    baseUrl: 'https://',
    editableBaseUrl: true,
    keyRequired: false,
    keyPlaceholder: 'API key (if the server needs one)',
    keyUrl: '',
    defaultModel: '',
    models: [],
  },
];

export function getProvider(id: ProviderId): ProviderPreset {
  return PROVIDERS.find((p) => p.id === id) ?? PROVIDERS[0];
}

export type ProviderConfig = {
  provider: ProviderId;
  apiKey: string;
  model: string;
  baseUrl: string;
};

type HttpResult = { ok: boolean; status: number; text: string };

declare global {
  interface Window {
    /** Present only inside the desktop app (see electron/preload.cjs). */
    desktop?: {
      isDesktop: true;
      fetch: (req: {
        url: string;
        method: string;
        headers: Record<string, string>;
        body?: string;
      }) => Promise<HttpResult>;
    };
  }
}

export const isDesktopApp = typeof window !== 'undefined' && !!window.desktop?.isDesktop;

async function httpPost(url: string, headers: Record<string, string>, body: unknown): Promise<HttpResult> {
  const payload = JSON.stringify(body);
  if (typeof window !== 'undefined' && window.desktop?.fetch) {
    return window.desktop.fetch({ url, method: 'POST', headers, body: payload });
  }
  try {
    const response = await fetch(url, { method: 'POST', headers, body: payload });
    return { ok: response.ok, status: response.status, text: await response.text() };
  } catch (error) {
    throw new Error(
      'Could not reach ' + new URL(url).host + ' from the browser (' +
        (error instanceof Error ? error.message : String(error)) +
        '). This provider may block browser requests (CORS), or the server is not running. ' +
        'The desktop app has no such restriction.',
    );
  }
}

function failure(label: string, result: HttpResult): Error {
  let detail = result.text.slice(0, 400);
  try {
    const parsed = JSON.parse(result.text) as { error?: { message?: string } | string; message?: string };
    const message =
      typeof parsed.error === 'string' ? parsed.error : parsed.error?.message ?? parsed.message;
    if (message) detail = message;
  } catch {
    // keep raw text
  }
  return new Error(label + ' error ' + result.status + ': ' + detail);
}

function parseArgs(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object') return raw as Record<string, unknown>;
  if (typeof raw === 'string' && raw.trim() !== '') {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') return parsed as Record<string, unknown>;
    } catch {
      // fall through
    }
  }
  return {};
}

export interface AskOptions {
  config: ProviderConfig;
  system: string;
  tools: ToolDefinition[];
  messages: ChatMessage[];
  /** Called once per tool the model wants to run; return its result as text. */
  runTool: (name: string, input: Record<string, unknown>) => Promise<string>;
  /** Safety cap on the tool-call loop so a confused model can't run forever. */
  maxToolRounds?: number;
}

type ToolCall = { id: string; name: string; input: Record<string, unknown> };
type Turn = { text: string; toolCalls: ToolCall[] };

/* ---------------------------- Anthropic format ---------------------------- */

type AnthropicBlock =
  | { type: 'text'; text: string }
  | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> }
  | { type: 'tool_result'; tool_use_id: string; content: string; is_error?: boolean };
type AnthropicMessage = { role: 'user' | 'assistant'; content: string | AnthropicBlock[] };

function createAnthropicSession(opts: AskOptions) {
  const { config, system, tools } = opts;
  const messages: AnthropicMessage[] = opts.messages.map((m) => ({ role: m.role, content: m.content }));
  const base = (config.baseUrl || 'https://api.anthropic.com').replace(/\/+$/, '');

  return {
    async next(): Promise<Turn> {
      const result = await httpPost(
        base + '/v1/messages',
        {
          'content-type': 'application/json',
          'x-api-key': config.apiKey,
          'anthropic-version': '2023-06-01',
          'anthropic-dangerous-direct-browser-access': 'true',
        },
        {
          model: config.model,
          max_tokens: 2048,
          system,
          tools: tools.length > 0 ? tools : undefined,
          messages,
        },
      );
      if (!result.ok) throw failure('Anthropic', result);
      const data = JSON.parse(result.text) as { content: AnthropicBlock[] };
      const text = data.content
        .filter((b): b is Extract<AnthropicBlock, { type: 'text' }> => b.type === 'text')
        .map((b) => b.text)
        .join('\n')
        .trim();
      const toolCalls = data.content
        .filter((b): b is Extract<AnthropicBlock, { type: 'tool_use' }> => b.type === 'tool_use')
        .map((b) => ({ id: b.id, name: b.name, input: b.input }));
      if (toolCalls.length > 0) messages.push({ role: 'assistant', content: data.content });
      return { text, toolCalls };
    },
    addToolResults(results: Array<{ call: ToolCall; content: string; isError: boolean }>) {
      messages.push({
        role: 'user',
        content: results.map((r) => ({
          type: 'tool_result' as const,
          tool_use_id: r.call.id,
          content: r.content,
          is_error: r.isError || undefined,
        })),
      });
    },
  };
}

/* ------------------------ OpenAI-compatible format ------------------------ */

type OpenAiMessage =
  | { role: 'system' | 'user'; content: string }
  | {
      role: 'assistant';
      content: string | null;
      tool_calls?: Array<{ id: string; type: 'function'; function: { name: string; arguments: string } }>;
    }
  | { role: 'tool'; tool_call_id: string; content: string };

function createOpenAiSession(opts: AskOptions, label: string) {
  const { config, system, tools } = opts;
  const messages: OpenAiMessage[] = [
    { role: 'system', content: system },
    ...opts.messages.map((m): OpenAiMessage => ({ role: m.role, content: m.content })),
  ];
  const base = config.baseUrl.replace(/\/+$/, '');

  return {
    async next(): Promise<Turn> {
      const headers: Record<string, string> = { 'content-type': 'application/json' };
      if (config.apiKey) headers.authorization = 'Bearer ' + config.apiKey;
      const result = await httpPost(base + '/chat/completions', headers, {
        model: config.model,
        messages,
        tools:
          tools.length > 0
            ? tools.map((t) => ({
                type: 'function',
                function: { name: t.name, description: t.description, parameters: t.input_schema },
              }))
            : undefined,
      });
      if (!result.ok) throw failure(label, result);
      const data = JSON.parse(result.text) as {
        choices?: Array<{
          message?: {
            content?: string | null;
            tool_calls?: Array<{ id?: string; function?: { name?: string; arguments?: unknown } }>;
          };
        }>;
      };
      const message = data.choices?.[0]?.message;
      let toolCalls: ToolCall[] = (message?.tool_calls ?? []).map((call, index) => ({
        id: call.id || 'call_' + index,
        name: call.function?.name ?? '',
        input: parseArgs(call.function?.arguments),
      }));
      if (toolCalls.length === 0 && message?.content) {
        // Some local models (e.g. Qwen via Ollama) print the tool call as JSON
        // text instead of using the tool_calls field — recover it.
        const parsed = extractTextToolCall(message.content, tools.map((t) => t.name));
        if (parsed) {
          toolCalls = [parsed];
          message.content = '';
        }
      }
      if (toolCalls.length > 0) {
        messages.push({
          role: 'assistant',
          content: message?.content ?? null,
          tool_calls: toolCalls.map((c) => ({
            id: c.id,
            type: 'function' as const,
            function: { name: c.name, arguments: JSON.stringify(c.input) },
          })),
        });
      }
      return { text: (message?.content ?? '').trim(), toolCalls };
    },
    addToolResults(results: Array<{ call: ToolCall; content: string; isError: boolean }>) {
      for (const r of results) {
        messages.push({ role: 'tool', tool_call_id: r.call.id, content: r.content });
      }
    },
  };
}

/**
 * Send the conversation, letting the model call `runTool` as many times as
 * it needs (up to `maxToolRounds`), and return the final text answer.
 */
export async function askWithTools(options: AskOptions): Promise<string> {
  const { config, runTool } = options;
  const preset = getProvider(config.provider);
  const maxRounds = options.maxToolRounds ?? 8;
  const session =
    preset.kind === 'anthropic' ? createAnthropicSession(options) : createOpenAiSession(options, preset.label);

  for (let round = 0; round < maxRounds; round++) {
    const turn = await session.next();
    if (turn.toolCalls.length === 0) return turn.text || '(no response)';

    const results: Array<{ call: ToolCall; content: string; isError: boolean }> = [];
    for (const call of turn.toolCalls) {
      try {
        results.push({ call, content: await runTool(call.name, call.input), isError: false });
      } catch (error) {
        results.push({
          call,
          content: error instanceof Error ? error.message : String(error),
          isError: true,
        });
      }
    }
    session.addToolResults(results);
  }

  return 'Stopped after ' + maxRounds + ' tool calls without a final answer. Try a more specific question.';
}


async function httpGet(url: string): Promise<HttpResult> {
  if (typeof window !== 'undefined' && window.desktop?.fetch) {
    return window.desktop.fetch({ url, method: 'GET', headers: {} });
  }
  const response = await fetch(url);
  return { ok: response.ok, status: response.status, text: await response.text() };
}

/** Lists the models installed in a local server. Tries Ollama's native
 *  /api/tags first, then the OpenAI-compatible /models (LM Studio etc.).
 *  Throws when no server answers. */
export async function listLocalModels(baseUrl: string): Promise<string[]> {
  const base = baseUrl.replace(/\/+$/, '');
  const origin = new URL(base).origin;
  let lastError: unknown = null;
  try {
    const r = await httpGet(origin + '/api/tags');
    if (r.ok) {
      const data = JSON.parse(r.text) as { models?: { name: string }[] };
      return (data.models ?? []).map((m) => m.name);
    }
  } catch (e) {
    lastError = e;
  }
  try {
    const r = await httpGet(base + '/models');
    if (r.ok) {
      const data = JSON.parse(r.text) as { data?: { id: string }[] };
      return (data.data ?? []).map((m) => m.id);
    }
  } catch (e) {
    lastError = e;
  }
  throw lastError instanceof Error ? lastError : new Error('No local AI server answered at ' + origin);
}


/** Finds a `{"name": "...", "arguments": {...}}` object in model text. */
export function extractTextToolCall(text: string, names: string[]): ToolCall | null {
  const cleaned = text.replace(/<\/?tool_call>/g, ' ').replace(/```(?:json)?/g, ' ');
  for (let start = cleaned.indexOf('{'); start !== -1; start = cleaned.indexOf('{', start + 1)) {
    let depth = 0;
    for (let i = start; i < cleaned.length; i++) {
      const ch = cleaned[i];
      if (ch === '{') depth++;
      else if (ch === '}' && --depth === 0) {
        try {
          const obj = JSON.parse(cleaned.slice(start, i + 1)) as { name?: unknown; arguments?: unknown; parameters?: unknown };
          if (typeof obj.name === 'string' && names.includes(obj.name)) {
            return { id: 'text_call_0', name: obj.name, input: parseArgs(obj.arguments ?? obj.parameters) };
          }
        } catch {
          // not JSON, keep scanning
        }
        break;
      }
    }
  }
  return null;
}
