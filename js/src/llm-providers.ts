/**
 * storytellingjs - LLM Provider Abstraction
 * 
 * Model URI parsing and provider interface.
 */

import { parseModelUri } from './config.js';

import { z } from 'zod';
import { zodToJsonSchema } from 'zod-to-json-schema';
import type { ModelProvider } from './types.js';
export type { ModelProvider } from './types.js';

export interface ParsedModelUri {
  provider: ModelProvider;
  model: string;
  host?: string;
  port?: number;
  params?: URLSearchParams;
}

export interface LLMProvider {
  name: ModelProvider;
  generateText(prompt: string, options?: GenerateOptions): Promise<string>;
  generateStructured<T>(prompt: string, schema: z.ZodType<T, z.ZodTypeDef, unknown>, options?: GenerateOptions): Promise<T>;
}

export interface GenerateOptions {
  temperature?: number;
  maxTokens?: number;
  seed?: number;
  stopSequences?: string[];
}

/**
 * Parse a model URI into components.
 */
export function parseUri(uri: string): ParsedModelUri {
  const result = parseModelUri(uri);
  return {
    ...result,
    provider: result.provider as ModelProvider,
  };
}

/**
 * Validate a model URI.
 */
export function validateUri(uri: string): { valid: boolean; error?: string } {
  if (!uri) {
    return { valid: false, error: 'Model URI is required' };
  }
  
  try {
    parseModelUri(uri);
    return { valid: true };
  } catch (error) {
    return { valid: false, error: (error as Error).message };
  }
}

/**
 * Get the base URL for a provider.
 */
export function getProviderBaseUrl(parsed: ParsedModelUri): string {
  switch (parsed.provider) {
    case 'langfuse-gateway':
      return requiredEnv('LANGFUSE_GATEWAY_HOST').replace(/\/+$/, '') + '/anthropic';
    case 'google':
      return 'https://generativelanguage.googleapis.com';
    case 'ollama':
      const host = parsed.host ?? 'localhost';
      const port = parsed.port ?? 11434;
      return `http://${host}:${port}`;
    case 'openrouter':
      return 'https://openrouter.ai/api';
    case 'myflowise':
      return process.env.FLOWISE_API_URL ?? 'http://localhost:3000/api/v1';
    default:
      throw new Error(`Unknown provider: ${parsed.provider}`);
  }
}

/**
 * Format example model URIs for help text.
 */
export function getModelUriExamples(): string {
  return `
Model URI Format Examples:
  - langfuse-gateway://claude-haiku-5-5?session_id=story-42
  - google://gemini-2.5-flash
  - google://gemini-pro
  - ollama://qwen3:latest@localhost:11434
  - ollama://mistral@localhost:11434
  - openrouter://anthropic/claude-3-sonnet
  - myflowise://flow-id

Supported Providers:
  - langfuse-gateway:// - Claude via Langfuse (requires LANGFUSE_GATEWAY_HOST and LANGFUSE_GATEWAY_KEY)
  - google:// - Google Gemini models (requires GOOGLE_API_KEY)
  - ollama:// - Ollama local models (specify host:port)
  - openrouter:// - OpenRouter API (requires OPENROUTER_API_KEY)
  - myflowise:// - Flowise flow execution
`.trim();
}

/**
 * Suggest model combinations for different story types.
 */
export function suggestModelCombination(
  storyType: string = 'general',
  speedPriority: boolean = false
): { recommendation: string; details: Record<string, string> } {
  const recommendations: Record<string, Record<string, string>> = {
    general: {
      balanced: 'Use google://gemini-2.5-flash for all stages (fastest, good quality)',
      quality: 'Use google://gemini-pro for planning, gemini-2.5-flash for prose generation',
      local: 'Use ollama://mistral for planning, ollama://neural-chat for prose',
    },
    fantasy: {
      balanced: 'Gemini Flash throughout - handles worldbuilding well',
      quality: 'Gemini Pro for outline, Flash for scenes',
      local: 'Mistral for outline, Llama2 for prose (better for descriptive text)',
    },
    scifi: {
      balanced: 'Gemini Flash - good with technical concepts',
      quality: 'Gemini Pro for outline, Flash for scenes',
      local: 'Neural Chat (good with technical details) for all stages',
    },
    mystery: {
      balanced: 'Gemini Pro for all stages (better plot coherence)',
      quality: 'Gemini Pro for everything',
      local: 'Mistral for planning, Neural Chat for prose',
    },
    romance: {
      balanced: 'Gemini Flash - handles dialogue well',
      quality: 'Gemini Pro for all stages',
      local: 'Neural Chat for better character voice',
    },
  };

  const key = storyType.toLowerCase();
  const recs = recommendations[key] ?? recommendations['general'];
  
  return {
    recommendation: speedPriority ? recs.balanced : recs.quality,
    details: recs,
  };
}

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Set ${name} to use this provider`);
  return value;
}

function label(value: string): string {
  return encodeURIComponent(Array.from(value).slice(0, 200).join(''));
}

/** Construct a reusable client without starting a story session or writing files. */
export function getLlmFromUri(uri: string): LLMProvider {
  const parsed = parseUri(uri);
  const { provider, model } = parsed;
  if (provider === 'myflowise') throw new Error('myflowise generation is not implemented');
  const base = getProviderBaseUrl(parsed);
  const params = parsed.params ?? new URLSearchParams();
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (provider === 'langfuse-gateway') {
    headers['x-api-key'] = requiredEnv('LANGFUSE_GATEWAY_KEY');
    headers['anthropic-version'] = '2023-06-01';
    headers['langfuse-trace-name'] = label(params.get('trace_name') || 'storytelling');
    const tags = ['storytelling', ...(params.get('tags') ?? '').split(',').map(t => t.trim()).filter(Boolean)];
    headers['langfuse-tags'] = [...new Set(tags)].map(label).join(',');
    for (const [key, header] of [['session_id', 'langfuse-session-id'], ['environment', 'langfuse-environment']]) {
      const value = params.get(key);
      if (value) headers[header] = label(value);
    }
  } else if (provider === 'openrouter') {
    headers.authorization = 'Bearer ' + requiredEnv('OPENROUTER_API_KEY');
  } else if (provider === 'google') {
    headers['x-goog-api-key'] = process.env.GEMINI_API_KEY || requiredEnv('GOOGLE_API_KEY');
  }

  async function generateText(prompt: string, options: GenerateOptions = {}): Promise<string> {
    const messages = [{ role: 'user', content: prompt }];
    const temperature = options.temperature ?? (params.get('temperature') ? Number(params.get('temperature')) : undefined);
    const maxTokens = options.maxTokens ?? (params.get('max_tokens') ? Number(params.get('max_tokens')) : undefined);
    let path: string;
    let body: object;
    switch (provider) {
      case 'langfuse-gateway':
        path = '/v1/messages';
        body = { model: model.includes(':') ? model : 'anthropic:' + model, messages,
          max_tokens: maxTokens ?? 16000, temperature, stop_sequences: options.stopSequences };
        break;
      case 'google':
        path = '/v1beta/models/' + encodeURIComponent(model) + ':generateContent';
        body = { contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { temperature, maxOutputTokens: maxTokens, stopSequences: options.stopSequences, seed: options.seed } };
        break;
      case 'ollama':
        path = '/api/chat';
        body = { model, messages, stream: false, options: { temperature, num_predict: maxTokens,
          num_ctx: params.has('num_ctx') ? Number(params.get('num_ctx')) : undefined, stop: options.stopSequences, seed: options.seed } };
        break;
      default:
        path = '/v1/chat/completions';
        body = { model, messages, temperature, max_tokens: maxTokens, stop: options.stopSequences, seed: options.seed };
    }
    const response = await fetch(base + path, { method: 'POST', headers, body: JSON.stringify(body) });
    if (!response.ok) throw new Error(`${provider} request failed (HTTP ${response.status})`);
    const data = await response.json();
    let text: string | undefined;
    if (provider === 'langfuse-gateway') {
      const message = z.object({ stop_reason: z.string().nullish(), content: z.array(z.object({ type: z.string(), text: z.string().optional() })) }).parse(data);
      if (message.stop_reason === 'max_tokens') throw new Error('Gateway output reached max_tokens before completion');
      text = message.content.filter(block => block.type === 'text').map(block => block.text).join('');
    } else if (provider === 'google') {
      const content = z.object({ parts: z.array(z.object({ text: z.string().optional() })) });
      text = z.object({ candidates: z.array(z.object({ content })) }).parse(data)
        .candidates[0]?.content.parts.map(part => part.text).join('');
    } else {
      const message = z.object({ content: z.string() });
      text = provider === 'ollama' ? z.object({ message }).parse(data).message.content :
        z.object({ choices: z.array(z.object({ message })) }).parse(data).choices[0]?.message.content;
    }
    if (typeof text !== 'string' || !text.trim()) throw new Error(`${provider} returned no text`);
    return text;
  }

  return {
    name: provider, generateText,
    async generateStructured<T>(prompt: string, schema: z.ZodType<T, z.ZodTypeDef, unknown>, options?: GenerateOptions): Promise<T> {
      const instruction = JSON.stringify(zodToJsonSchema(schema));
      const raw = await generateText(prompt + '\nReturn JSON matching this schema: ' + instruction, options);
      return schema.parse(JSON.parse(raw.trim().replace(/^```(?:json)?\s*|\s*```$/gi, '')));
    },
  };
}
