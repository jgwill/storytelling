import { z } from 'zod';
import { createConfig } from './config.js';
import { getLlmFromUri } from './llm-providers.js';
import { formatTemplate, PROMPTS } from './prompts.js';
import type { StorytellingConfig } from './types.js';

const planSchema = z.object({
  title: z.string().trim().min(1),
  chapters: z.array(z.object({ title: z.string().trim().min(1), outline: z.string().trim().min(1) })).nonempty(),
});
const scenesSchema = z.object({ scenes: z.array(z.string().trim().min(1)).min(1).max(4) });

export type GenerationOptions = Partial<Pick<StorytellingConfig,
  'initialOutlineModel' | 'chapterOutlineModel' | 'chapterS1Model' | 'chapterS2Model' |
  'chapterS3Model' | 'chapterS4Model' | 'chapterRevisionModel' | 'revisionModel' |
  'evalModel' | 'checkerModel' | 'translatorModel' | 'translate' | 'translatePrompt' |
  'chapterMaxRevisions' | 'expandOutline' | 'enableFinalEditPass' | 'mockMode'
>> & { model?: string };

export interface GenerationState {
  plan: z.infer<typeof planSchema>;
  chapters: string[];
}

/** Generate Markdown in memory. A stage-specific model overrides the shared model. */
export async function generateStory(prompt: string, options: GenerationOptions = {},
  progress?: { resume?: GenerationState; save: (state: GenerationState) => void },
): Promise<string> {
  if (!prompt.trim()) throw new Error('Story prompt is empty');
  const config = createConfig(options);
  const revisions = config.chapterMaxRevisions;
  if (!Number.isSafeInteger(revisions) || revisions < 0) throw new Error('chapterMaxRevisions must be a nonnegative integer');
  type Stage = Extract<keyof GenerationOptions, `${string}Model`>;
  const client = (stage: Stage) => getLlmFromUri(options[stage] ?? options.model ?? config[stage]);
  const render = (name: string, vars: Record<string, string>) => formatTemplate(PROMPTS[name], vars);
  const text = (stage: Stage, message: string, mock: string) =>
    config.mockMode ? Promise.resolve(mock) : client(stage).generateText(message);
  async function planStory(): Promise<GenerationState['plan']> {
    if (config.mockMode) return { title: 'Mock story', chapters: [{ title: 'Chapter 1', outline: prompt }] };
    const message = render('INITIAL_OUTLINE_PROMPT', { _StoryElements: prompt, _BaseContext: '', _RagContext: '' });
    return client('initialOutlineModel').generateStructured(message +
      '\nUse {"title":"story title","chapters":[{"title":"chapter title","outline":"chapter outline"}]}.', planSchema);
  }
  const state: GenerationState = progress?.resume ?? { plan: await planStory(), chapters: [] };
  if (!progress?.resume) progress?.save(state);
  const sceneModels = ['chapterS1Model', 'chapterS2Model', 'chapterS3Model', 'chapterS4Model'] as const;
  for (const chapter of state.plan.chapters.slice(state.chapters.length)) {
    const context = [prompt, JSON.stringify(state.plan), state.chapters.at(-1) ?? ''].join('\n\n');
    let scenes = [chapter.outline];
    if (config.expandOutline && !config.mockMode) {
      const result = await client('chapterOutlineModel').generateStructured(
        render('SCENE_OUTLINE_PROMPT', { _ChapterOutline: chapter.outline, _StoryContext: context }), scenesSchema);
      scenes = result.scenes;
    }
    let prose = '';
    for (const [i, scene] of scenes.entries()) {
      const next = await text(sceneModels[i], render('GENERATE_SCENE_PROMPT', { _StoryElements: context,
        _ChapterOutline: chapter.outline, _PreviousContent: prose, _RagContext: '', _SceneOutline: scene }), 'Mock scene for ' + scene);
      prose = prose ? prose + '\n\n' + next : next;
    }
    for (let n = 0; n < revisions && !config.mockMode; n++) {
      const vars = { _Chapter: prose, _ChapterOutline: chapter.outline };
      const critique = await client('evalModel').generateText(render('CRITIQUE_CHAPTER_PROMPT', vars));
      const feedback = { ...vars, _Critique: critique };
      const check = await client('checkerModel').generateStructured(
        render('CHECK_CHAPTER_COMPLETE_PROMPT', feedback), z.object({ IsComplete: z.boolean() }));
      if (check.IsComplete) break;
      prose = await client('chapterRevisionModel').generateText(render('REVISE_CHAPTER_PROMPT', feedback));
    }
    state.chapters.push('## ' + chapter.title + '\n\n' + prose);
    progress?.save(state);
  }
  let story = '# ' + state.plan.title + '\n\n' + state.chapters.join('\n\n');
  if (config.enableFinalEditPass) story = await text('revisionModel',
    render('FINAL_STORY_PROMPT', { _StoryElements: prompt, _Chapters: story }), story);
  if (config.translate) story = await text('translatorModel', render('TRANSLATE_PROMPT', {
    _Text: story, _TargetLanguage: config.translate, _TranslateInstructions: config.translatePrompt ?? '',
  }), story);
  return story;
}
