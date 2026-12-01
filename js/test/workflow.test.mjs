import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import test from 'node:test';
import { createKnowledgeRetriever, generateStory, loadStyleGlossary, SessionManager } from 'storytelling';

const cli = fileURLToPath(new URL('../dist/cli/index.js', import.meta.url));
const exec = promisify(execFile);
async function directory(t) {
  const cwd = await mkdtemp(join(tmpdir(), 'story-workflow-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  return cwd;
}

test('Markdown retrieval ranks by similarity, filters weak matches and respects budgets', async t => {
  const cwd = await directory(t);
  await mkdir(join(cwd, 'chronicle'));
  await writeFile(join(cwd, 'chronicle', 'bell.md'), 'The bell is pewter.');
  await writeFile(join(cwd, 'fish.md'), 'There are ten trout.');
  const retrieve = await createKnowledgeRetriever(cwd, async texts => texts.map(s => /bell/i.test(s) ? [1, 0] : [0, 1]));
  const result = await retrieve('bell keeper', { topK: 2, maxTokens: 100, similarityThreshold: 0.5 });
  assert.match(result, /chronicle[/\\]bell.md\nThe bell is pewter/);
  assert.doesNotMatch(result, /trout/);
  assert.equal((await retrieve('fish', { topK: 1, maxTokens: 2 })).length, 8);
});

test('author instructions, archive, and custom glossary reach their respective model calls', async t => {
  const cwd = await directory(t);
  const path = join(cwd, 'style.yaml');
  await writeFile(path, 'avoid_terms: [journey]\npreferred_alternatives: {journey: [crossing]}\n');
  const glossary = loadStyleGlossary(path);
  assert.equal(glossary.enforcementLevel, 'moderate');
  const calls = [];
  const replies = ['One short chapter', 'bell keeper', '{"title":"Ferry","chapters":[{"title":"Dawn","outline":"Ring the bell"}]}',
    'The journey began.', 'The crossing began.', 'Shorten.', '{"IsComplete":true}', 'They crossed.', 'Done.', '{"IsComplete":true}'];
  t.mock.method(globalThis, 'fetch', async (_url, request) => {
    calls.push(JSON.parse(request.body).messages[0].content);
    return Response.json({ message: { content: replies.shift() } });
  });
  const story = await generateStory('A ferry reopens', {
    model: 'ollama://fixture', expandOutline: false, chapterMinRevisions: 1, styleGlossaryPath: path,
    retriever: async (_query, { topK }) => topK === 5 ? 'Archive outline: pewter' : 'Archive chapter: two strokes',
  });
  assert.equal(replies.length, 0);
  assert.match(calls[2], /One short chapter/);
  assert.match(calls[2], /Archive outline: pewter/);
  assert.match(calls[3], /Archive chapter: two strokes/);
  assert.match(calls[4], /journey → crossing/);
  assert.match(calls[5], /The crossing began/);
  assert.equal(story, '# Ferry\n\n## Dawn\n\nThey crossed.');
});

test('named-node replay restores saved author input and applies explicit option overrides', async t => {
  const cwd = await directory(t);
  await writeFile(join(cwd, 'prompt'), 'Meet at the ferry');
  const run = (...args) => exec(process.execPath, [cli, ...args], { cwd });
  const first = await run('--mock-mode', '--prompt', 'prompt', '--output', 'story.md');
  const id = /Session: (\S+)/.exec(first.stdout)[1];
  const output = () => readFile(join(cwd, 'story.md'), 'utf8');
  assert.match(await output(), /Buzz terms revised/);
  await rm(join(cwd, 'prompt'));
  await run('--resume', id, '--resume-from-node', 'revise_buzz_terms', '--no-enable-buzz-term-revision');
  assert.match(await output(), /Meet at the ferry/);
  assert.doesNotMatch(await output(), /Buzz terms revised/);
  await assert.rejects(run('--resume', id, '--resume-from-node', 'unknown'), /No saved entry/);
  const manager = new SessionManager(join(cwd, 'Logs'));
  assert.equal(manager.loadSessionInfo(id).status, 'completed');
});

test('phase-one chapter checkpoint resumes with completed prose intact', async t => {
  const cwd = await directory(t);
  const manager = new SessionManager(join(cwd, 'Logs'));
  const target = join(cwd, 'story.md');
  const id = manager.createSession({ promptFile: 'gone', outputFile: target, config: { mockMode: true } });
  manager.saveCheckpoint(id, 'increment_chapter_index', { prompt: 'Ferry', generation: {
    plan: { title: 'River', chapters: [{ title: 'Before', outline: 'Archive' }, { title: 'After', outline: 'Return' }] },
    chapters: ['## Before\n\nOriginal chapter.'],
  } });
  await exec(process.execPath, [cli, '--resume', id], { cwd });
  assert.match(await readFile(target, 'utf8'), /Original chapter\.\n\n## After\n\nMock scene for Return/);
});
