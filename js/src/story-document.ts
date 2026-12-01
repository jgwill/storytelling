/**
 * A story document as the generator's source.
 *
 * The document is the format of `@miadi/story-format`: acts and components, characters, world
 * elements, subplots, a telling and optional links. Here it replaces the outline stages: each
 * component still to be written becomes one chapter of the plan, in the document's order, and
 * the chapters that come back are written into those components as their content.
 *
 * What this module never does: change the telling or the links, write into a component that
 * already has content unless asked to, or generate into a story its writer marked sacred.
 */
import { readStory, type StoryComponent, type StoryDocument } from '@miadi/story-format';
import { initialWorkflowState, runWorkflow, type GenerationOptions, type GenerationState } from './generation.js';

export interface StoryDocumentSourceOptions {
  /** Write every component again, including those that already have content. Default: only the empty ones. */
  rewrite?: boolean;
}

export interface StoryDocumentSource {
  /** The document as `readStory` answers it: version 3, whatever version was given. */
  story: StoryDocument;
  /** The brief every stage reads: the outline as written, the characters, the world and the subplots. */
  prompt: string;
  /** One chapter for each component to write, in the document's order. */
  plan: GenerationState['plan'];
  /** The component each chapter of the plan is written into, in the same order. */
  componentIds: string[];
}

const line = (label: string, value: string | undefined) => (value?.trim() ? label + ': ' + value.trim() : '');
const block = (...parts: (string | false | undefined)[]) => parts.filter(Boolean).join('\n');

function brief(story: StoryDocument, writing: Set<string>): string {
  const outline = story.structure.map(act => block(
    '### ' + act.title,
    act.description,
    ...act.components.map(c => block(
      '#### ' + c.title + (writing.has(c.id) ? ' (to write)' : ' (written)'),
      c.description,
      !writing.has(c.id) && c.content.trim(),
    )),
  )).join('\n\n');
  const characters = story.characters.map(c => block(
    '### ' + c.name,
    line('Role', c.role), line('Description', c.description), line('Background', c.background),
    line('Personality', c.personality.join(', ')), line('Motivations', c.motivations.join(', ')),
    line('Relationships', Object.entries(c.relationships).map(([who, what]) => who + ' (' + what + ')').join(', ')),
    line('Notes', c.notes),
  )).join('\n\n');
  const world = story.worldElements.map(w => block(
    '### ' + w.name + ' (' + w.type + ')', w.description, line('Significance', w.significance),
  )).join('\n\n');
  const names = new Map(story.structure.flatMap(a => a.components.map(c => [c.id, c.title] as const)));
  const subplots = story.subplots.map(s => block(
    '### ' + s.title, s.description, s.content, ...s.plotPoints.map(p => '- ' + p),
    line('Runs through', s.linkedComponentIds.map(id => names.get(id)).filter(Boolean).join(', ')),
  )).join('\n\n');
  return [
    'This story is already outlined. Each chapter you are asked for is one component of the outline below, in order. ' +
      'Write only that component. Keep the characters, the world and the subplots as they are written here, ' +
      'and continue from the components marked written.',
    '# ' + story.title,
    '## Outline\n\n' + outline,
    characters && '## Characters\n\n' + characters,
    world && '## World\n\n' + world,
    subplots && '## Subplots\n\n' + subplots,
  ].filter(Boolean).join('\n\n');
}

/** Read a story document (version 1, 2 or 3) and make it the generator's plan. */
export function storyDocumentSource(raw: unknown, options: StoryDocumentSourceOptions = {}): StoryDocumentSource {
  const story = readStory(raw);
  if (story.telling.level === 'sacred') {
    throw new Error('This story is marked sacred. What a tool may do with a sacred story is not decided, so nothing is generated into it.');
  }
  const todo: { act: string; component: StoryComponent }[] = story.structure.flatMap(act =>
    act.components.filter(c => options.rewrite || !c.content.trim()).map(component => ({ act: act.title, component })));
  if (todo.length === 0) {
    throw new Error('Every component of this story already has content. Ask for a rewrite to write them again.');
  }
  const componentIds = todo.map(t => t.component.id);
  return {
    story,
    componentIds,
    prompt: brief(story, new Set(componentIds)),
    plan: {
      title: story.title,
      chapters: todo.map(({ act, component }) => ({
        title: component.title,
        outline: block(act + ', ' + component.title + '.', component.description, component.prompt) ,
      })),
    },
  };
}

/** A chapter as the workflow keeps it is "## title", a blank line, then the prose. This answers the prose. */
function proseOf(chapter: string): string {
  return chapter.replace(/^## [^\n]*\n+/, '').trim();
}

/** The same document with each chapter written into its component. The telling, the links and every other field are untouched. */
export function writeChaptersBack(story: StoryDocument, componentIds: string[], chapters: string[]): StoryDocument {
  if (chapters.length > componentIds.length) throw new Error('More chapters than components to write them into');
  const written = new Map(chapters.map((chapter, index) => [componentIds[index] as string, proseOf(chapter)]));
  return readStory({
    ...story,
    structure: story.structure.map(act => ({
      ...act,
      components: act.components.map(c => (written.has(c.id) ? { ...c, content: written.get(c.id) as string } : c)),
    })),
  });
}

/** Generate from a story document. Answers the Markdown of what was written and the document with its components filled. */
export async function generateFromStoryDocument(raw: unknown, options: GenerationOptions & StoryDocumentSourceOptions = {}):
  Promise<{ markdown: string; story: StoryDocument; componentIds: string[] }> {
  const { rewrite, ...generation } = options;
  const source = storyDocumentSource(raw, { rewrite });
  const state = initialWorkflowState({ plan: source.plan, chapters: [] });
  const markdown = await runWorkflow(source.prompt, generation, state);
  return { markdown, story: writeChaptersBack(source.story, source.componentIds, state.chapters), componentIds: source.componentIds };
}
