import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import test from 'node:test';
import { generateStory, getLlmFromUri, ModelUriSchema, parseUri, validateUri } from 'storytelling';

const exec = promisify(execFile);
const cli = fileURLToPath(new URL('../dist/cli/index.js', import.meta.url));

test('gateway parsing and validation agree at public entry points', () => {
  assert.equal(parseUri('langfuse-gateway://custom:Claude').model, 'custom:Claude');
  assert.equal(parseUri('ollama://qwen3:latest@localhost:11434?num_ctx=8192').port, 11434);
  for (const uri of ['langfuse-gateway://?tags=a', 'langfuse-gateway://m?num_ctx=3', 'langfuse-gateway://m?max_tokens=abc']) {
    assert.equal(validateUri(uri).valid, false);
    assert.equal(ModelUriSchema.safeParse(uri).success, false);
    assert.throws(() => getLlmFromUri(uri));
  }
});

test('mock library generation works without credentials or files', async () => {
  assert.match(await generateStory('The river', { mockMode: true }), /## Chapter 1\n\nMock scene for The river/);
});

test('installed CLI contract sends gateway messages and resumes after a failed chapter', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'storytelling-test-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const requests = [];
  const responses = [
    "Use two chapters", "River story",
    JSON.stringify({ title: 'River', chapters: [{ title: 'One', outline: 'Arrival' }, { title: 'Two', outline: 'Home' }] }),
    '{"scenes":["Morning","Evening"]}', 'First scene.', 'Second scene.',
    '{"scenes":["Homecoming"]}', null,
    'Home again.',
  ];
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    requests.push({ path: req.url, headers: req.headers, body: JSON.parse(raw) });
    const reply = responses.shift();
    res.writeHead(reply ? 200 : 503);
    res.end(JSON.stringify({ content: [{ type: 'text', text: reply }] }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const env = { ...process.env, LANGFUSE_GATEWAY_HOST: 'http://127.0.0.1:' + server.address().port + '/', LANGFUSE_GATEWAY_KEY: 'fixture' };
  const run = (...args) => exec(process.execPath, [cli, ...args], { cwd, env });
  await writeFile(join(cwd, 'prompt'), 'Two chapters');
  const model = 'langfuse-gateway://claude?max_tokens=512&temperature=0&session_id=42&trace_name=river&tags=storytelling,draft&environment=t%C3%A9st';
  let session;
  await assert.rejects(run('--model', model, '--chapter-s2-model', 'langfuse-gateway://other:scene',
    '--no-enable-buzz-term-revision', '--prompt', 'prompt', '--output', 'story.md', '--chapter-max-revisions', '0'), error => {
    session = /Session: (\S+)/.exec(error.stdout)[1];
    return error.stderr.includes('HTTP 503');
  });
  const info = async () => JSON.parse(await readFile(join(cwd, 'Logs', 'Generation_' + session, 'session_info.json')));
  assert.equal((await info()).status, 'failed');
  await assert.rejects(readFile(join(cwd, 'story.md')), { code: 'ENOENT' });
  await run('--resume', session);
  assert.equal((await info()).status, 'completed');
  assert.equal(await readFile(join(cwd, 'story.md'), 'utf8'), '# River\n\n## One\n\nFirst scene.\n\nSecond scene.\n\n## Two\n\nHome again.\n');
  assert.equal(responses.length, 0);
  const [first] = requests;
  assert.equal(first.path, '/anthropic/v1/messages');
  assert.equal(first.body.model, 'anthropic:claude');
  assert.equal(first.body.temperature, 0);
  assert.equal(first.body.max_tokens, 512);
  for (const [key, value] of Object.entries({
    'anthropic-version': '2023-06-01', 'x-api-key': 'fixture', 'langfuse-session-id': '42',
    'langfuse-trace-name': 'river', 'langfuse-tags': 'storytelling,draft', 'langfuse-environment': 't%C3%A9st',
  })) assert.equal(first.headers[key], value);
  assert.equal(requests[5].body.model, 'other:scene');
  assert.equal(requests[5].body.max_tokens, 16000);
  assert.equal(requests[5].headers['langfuse-trace-name'], 'storytelling');
});

test('legacy providers use their own request and response formats', async t => {
  t.mock.method(globalThis, 'fetch', async (url, request) => {
    const body = JSON.parse(request.body);
    if (url === 'http://localhost:11434/api/chat') {
      assert.equal(body.options.num_ctx, 4096);
      return Response.json({ message: { content: 'local' } });
    }
    if (url === 'https://openrouter.ai/api/v1/chat/completions') {
      assert.equal(body.model, 'vendor/model');
      assert.equal(request.headers.authorization, 'Bearer fixture');
      return Response.json({ choices: [{ message: { content: 'router' } }] });
    }
    assert.equal(url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini:generateContent');
    assert.equal(request.headers['x-goog-api-key'], 'fixture');
    assert.equal(body.generationConfig.temperature, 0.2);
    return Response.json({ candidates: [{ content: { parts: [{ text: 'gemini' }] } }] });
  });
  const env = { ...process.env, OPENROUTER_API_KEY: 'fixture', GEMINI_API_KEY: 'fixture' };
  const previous = process.env;
  process.env = env;
  t.after(() => { process.env = previous; });
  for (const [uri, result] of [
    ['ollama://test@localhost:11434?num_ctx=4096', 'local'],
    ['openrouter://vendor/model', 'router'],
    ['google://gemini?temperature=0.2', 'gemini'],
  ]) assert.equal(await getLlmFromUri(uri).generateText('hello'), result);
});
