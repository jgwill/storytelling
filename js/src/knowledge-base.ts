import { readdir, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { z } from 'zod';

export interface RetrievalOptions {
  topK: number;
  maxTokens: number;
  similarityThreshold?: number;
}

export type KnowledgeRetriever = (query: string, options: RetrievalOptions) => Promise<string>;
export type EmbedTexts = (texts: string[]) => Promise<number[][]>;

async function* markdownFiles(directory: string): AsyncGenerator<string> {
  const entries = await readdir(directory, { withFileTypes: true });
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) yield* markdownFiles(path);
    else if (entry.isFile() && entry.name.endsWith('.md')) yield path;
  }
}

/** Load a Markdown directory once and reuse its index for multiple stories. */
export async function createKnowledgeRetriever(directory: string, embed: EmbedTexts): Promise<KnowledgeRetriever> {
  const passages: { source: string; content: string; vector: number[] }[] = [];
  for await (const path of markdownFiles(directory)) {
    const text = (await readFile(path, 'utf8')).trim();
    for (let start = 0; start < text.length; start += 800) {
      passages.push({ source: relative(directory, path), content: text.slice(start, start + 1000), vector: [] });
      if (start + 1000 >= text.length) break;
    }
  }
  if (!passages.length) throw new Error('Knowledge base contains no Markdown content: ' + directory);
  let dimensions = 0;
  function normalize(vector: number[]): number[] {
    const length = Math.hypot(...vector);
    dimensions ||= vector.length;
    if (!length || !Number.isFinite(length) || vector.length !== dimensions) throw new Error('Invalid embedding dimensions or magnitude');
    return vector.map(value => value / length);
  }
  for (let start = 0; start < passages.length; start += 32) {
    const batch = passages.slice(start, start + 32);
    const vectors = await embed(batch.map(p => p.content));
    if (vectors.length !== batch.length) throw new Error('Embedding count does not match passages');
    batch.forEach((p, i) => { p.vector = normalize(vectors[i]); });
  }
  return async (query, { topK, maxTokens, similarityThreshold = -1 }) => {
    if (!Number.isSafeInteger(topK) || !Number.isSafeInteger(maxTokens) || topK < 0 || maxTokens < 0)
      throw new Error('Retrieval limits must be nonnegative integers');
    if (!topK || !maxTokens) return '';
    const vectors = await embed([query]);
    if (vectors.length !== 1) throw new Error('Expected one query embedding');
    const vector = normalize(vectors[0]);
    const ranked = passages.map(p => ({ passage: p, score: p.vector.reduce((sum, v, i) => sum + v * vector[i], 0) }))
      .filter(hit => hit.score >= similarityThreshold).sort((a, b) => b.score - a.score);
    return ranked.slice(0, topK).map(({ passage: p }) => '**Source:** ' + p.source + '\n' + p.content)
      .join('\n\n---\n\n').slice(0, maxTokens * 4);
  };
}

export function createEmbedder(model: string, ollamaBaseUrl: string): EmbedTexts {
  const openai = /^(openai:\/\/|text-embedding-|.*ada-002$)/.test(model);
  if (/^(sentence-transformers\/|all-MiniLM)/i.test(model)) throw new Error('Supply an EmbedTexts function for Hugging Face models');
  const name = model.replace(/^(?:openai|ollama):\/\//, '');
  const url = openai ? 'https://api.openai.com/v1/embeddings' : ollamaBaseUrl.replace(/\/+$/, '') + '/api/embed';
  return async texts => {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (openai) {
      if (!process.env.OPENAI_API_KEY) throw new Error('Set OPENAI_API_KEY for OpenAI embeddings');
      headers.authorization = 'Bearer ' + process.env.OPENAI_API_KEY;
    }
    const response = await fetch(url, { method: 'POST', headers, body: JSON.stringify({ model: name, input: texts }) });
    if (!response.ok) throw new Error(`Embedding request failed (HTTP ${response.status})`);
    const data = await response.json();
    const vector = z.array(z.number().finite()).nonempty();
    if (!openai) return z.object({ embeddings: z.array(vector) }).parse(data).embeddings;
    return z.object({ data: z.array(z.object({ index: z.number(), embedding: vector })) }).parse(data).data
      .sort((a, b) => a.index - b.index).map(row => row.embedding);
  };
}
