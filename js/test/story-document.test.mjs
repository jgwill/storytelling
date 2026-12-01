import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import test from 'node:test';
import { readStory, seedStory } from '@miadi/story-format';
import { generateFromStoryDocument, storyDocumentSource, writeChaptersBack } from 'storytelling';

const cli = fileURLToPath(new URL('../dist/cli/index.js', import.meta.url));
const exec = promisify(execFile);

function story() {
  const s = seedStory('The Bell Keeper');
  s.telling = { teller: 'Mara', occasion: { when: 'first snow', where: 'the ferry' }, level: 'legend' };
  s.links = { episode: 'miadi-chronicle://120', tags: ['fixture'] };
  s.structure[0].components[0].content = 'The bell rang once before anyone touched it.';
  s.structure[1].components[0].description = 'The keeper follows the sound upriver.';
  s.characters.push({ id: 'c1', name: 'Ilse', role: 'keeper', description: 'Keeps the bell.', background: '',
    personality: ['patient'], motivations: ['to hear it ring'], relationships: { Tomas: 'brother' }, notes: '' });
  return s;
}

test('a story document becomes the plan: one chapter for each component still to write, in order', () => {
  const source = storyDocumentSource(story());
  assert.deepEqual(source.componentIds, ['comp2', 'comp3']);
  assert.deepEqual(source.plan.chapters.map(c => c.title), ['Rising Action', 'Climax']);
  assert.equal(source.plan.title, 'The Bell Keeper');
  assert.match(source.plan.chapters[0].outline, /Act II: Confrontation, Rising Action\.\nThe keeper follows the sound upriver\./);
  assert.match(source.prompt, /#### Inciting Incident \(written\)\nThe bell rang once/);
  assert.match(source.prompt, /#### Rising Action \(to write\)/);
  assert.match(source.prompt, /### Ilse\nRole: keeper/);
  // The teller, the occasion and the links are not sent to a model.
  assert.doesNotMatch(source.prompt, /Mara|first snow|ferry|miadi-chronicle/);
});

test('chapters are written back into their components, and nothing else moves', async () => {
  const before = story();
  const { markdown, story: after, componentIds } = await generateFromStoryDocument(structuredClone(before), { mockMode: true });
  assert.deepEqual(componentIds, ['comp2', 'comp3']);
  assert.match(markdown, /^# The Bell Keeper\n\n## Rising Action\n\nMock scene for Act II: Confrontation, Rising Action\./);
  const [first, second, third] = after.structure.map(a => a.components[0]);
  assert.equal(first.content, 'The bell rang once before anyone touched it.');
  assert.match(second.content, /^Mock scene for Act II: Confrontation, Rising Action\./);
  assert.match(third.content, /^Mock scene for Act III: Resolution, Climax\./);
  assert.doesNotMatch(second.content, /^## /);
  assert.deepEqual(after.telling, before.telling);
  assert.deepEqual(after.links, before.links);
  assert.deepEqual(after.characters, before.characters);
  assert.deepEqual(readStory(structuredClone(after)), after);
});

test('a rewrite writes every component, and a version 1 file is read as version 3', async () => {
  const { telling, links, ...rest } = story();
  const v1 = { ...rest, version: 1 };
  const { story: after, componentIds } = await generateFromStoryDocument(v1, { mockMode: true, rewrite: true });
  assert.deepEqual(componentIds, ['comp1', 'comp2', 'comp3']);
  assert.equal(after.version, 3);
  assert.match(after.structure[0].components[0].content, /^Mock scene for Act I: The Setup, Inciting Incident\./);
  assert.deepEqual(after.telling, { teller: '', occasion: { when: '', where: '' }, level: null });
});

test('nothing is generated into a sacred story, a full story, or what is not a story document', () => {
  const sacred = story();
  sacred.telling.level = 'sacred';
  assert.throws(() => storyDocumentSource(sacred), /marked sacred/);
  const full = story();
  for (const act of full.structure) act.components[0].content = 'Written.';
  assert.throws(() => storyDocumentSource(full), /already has content/);
  assert.equal(storyDocumentSource(full, { rewrite: true }).componentIds.length, 3);
  assert.throws(() => storyDocumentSource({ version: 9 }), /Unsupported story version/);
  assert.throws(() => writeChaptersBack(story(), ['comp2'], ['## A\n\none', '## B\n\ntwo']), /More chapters than components/);
});

test('the command line writes the Markdown and the filled document, and leaves the source as it was', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'story-document-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const source = JSON.stringify(story(), null, 2) + '\n';
  await writeFile(join(cwd, 'bell.story.json'), source);
  const { stdout } = await exec(process.execPath, [cli, '--story', 'bell.story.json', '--output', 'told.md', '--mock-mode'], { cwd });
  // Without --story-out the filled document is named after the output.
  assert.match(stdout, /Wrote .*told\.md\nWrote .*told\.story\.json/);
  assert.match(await readFile(join(cwd, 'told.md'), 'utf8'), /^# The Bell Keeper\n\n## Rising Action/);
  const told = readStory(JSON.parse(await readFile(join(cwd, 'told.story.json'), 'utf8')));
  assert.match(told.structure[2].components[0].content, /^Mock scene for Act III/);
  // A name that falls on the source is refused, whether it was given or derived from the output.
  await assert.rejects(exec(process.execPath, [cli, '--story', 'bell.story.json', '--story-out', 'bell.story.json', '--mock-mode'], { cwd }),
    /never overwritten/);
  await assert.rejects(exec(process.execPath, [cli, '--story', 'bell.story.json', '--output', 'bell.md', '--mock-mode'], { cwd }),
    /never overwritten/);
  const { stdout: second } = await exec(process.execPath, [cli, '--story', 'bell.story.json', '--output', 'out.md', '--story-out', 'filled.json', '--mock-mode'], { cwd });
  assert.match(second, /Wrote .*filled\.json/);
  const out = readStory(JSON.parse(await readFile(join(cwd, 'filled.json'), 'utf8')));
  assert.match(out.structure[1].components[0].content, /^Mock scene for Act II/);
  assert.equal(await readFile(join(cwd, 'bell.story.json'), 'utf8'), source);
});
