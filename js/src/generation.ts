import { z } from 'zod';
import { createConfig } from './config.js';
import { getLlmFromUri } from './llm-providers.js';
import { formatTemplate, PROMPTS } from './prompts.js';
import { createEmbedder, createKnowledgeRetriever, type KnowledgeRetriever } from './knowledge-base.js';
import { loadStyleGlossary } from './style-glossary.js';
import type { StorytellingConfig, WorkflowNode } from './types.js';

const planSchema = z.object({ title: z.string().trim().min(1), chapters: z.array(z.object({
  title: z.string().trim().min(1), outline: z.string().trim().min(1),
})).min(1) });
const scenesSchema = z.object({ scenes: z.array(z.string().trim().min(1)).min(1).max(4) });
const sceneModels = ['chapterS1Model', 'chapterS2Model', 'chapterS3Model', 'chapterS4Model'] as const;

export type GenerationOptions = Partial<Pick<StorytellingConfig,
  'initialOutlineModel' | 'chapterOutlineModel' | 'chapterS1Model' | 'chapterS2Model' |
  'chapterS3Model' | 'chapterS4Model' | 'chapterRevisionModel' | 'revisionModel' |
  'evalModel' | 'checkerModel' | 'translatorModel' | 'translate' | 'translatePrompt' |
  'debug' | 'sceneGenerationPipeline' | 'chapterMinRevisions' | 'chapterMaxRevisions' | 'noChapterRevision' | 'expandOutline' |
  'enableFinalEditPass' | 'mockMode' | 'knowledgeBasePath' | 'embeddingModel' | 'ollamaBaseUrl' |
  'outlineRagEnabled' | 'outlineRagTopK' | 'outlineContextMaxTokens' | 'outlineRagSimilarityThreshold' |
  'chapterRagEnabled' | 'chapterRagTopK' | 'chapterContextMaxTokens' | 'styleGlossary' |
  'styleGlossaryPath' | 'enableBuzzTermRevision'
>> & { model?: string; retriever?: KnowledgeRetriever };

export interface GenerationState {
  plan: z.infer<typeof planSchema>;
  chapters: string[];
}

export interface WorkflowState extends GenerationState {
  next: WorkflowNode | 'done';
  baseContext: string;
  elements: string;
  knowledge: string;
  scenes: string[];
  sceneIndex: number;
  prose: string;
  critique: string;
  revisions: number;
  story: string;
}

export function initialWorkflowState(legacy?: GenerationState): WorkflowState {
  return { plan: { title: '', chapters: [] }, chapters: [], ...legacy,
    next: legacy ? 'determine_chapter_count' : 'extract_base_context', baseContext: '', elements: '',
    knowledge: '', scenes: [], sceneIndex: 0, prose: '', critique: '', revisions: 0, story: '' };
}

export async function runWorkflow(prompt: string, options: GenerationOptions, state: WorkflowState,
  checkpoint?: (completed: WorkflowNode, state: WorkflowState) => void): Promise<string> {
  if (!prompt.trim()) throw new Error('Story prompt is empty');
  const config = createConfig(options);
  for (const n of [config.chapterMinRevisions, config.chapterMaxRevisions]) {
    if (!Number.isSafeInteger(n) || n < 0) throw new Error('Revision counts must be nonnegative integers');
  }
  let glossary = options.styleGlossary;
  let retrieve = options.retriever;
  async function knowledge(query: string, chapter: boolean) {
    if (!(chapter ? config.chapterRagEnabled : config.outlineRagEnabled)) return '';
    if (!retrieve && !config.embeddingModel && !config.knowledgeBasePath) return '';
    if (!retrieve) {
      if (!config.embeddingModel || !config.knowledgeBasePath) throw new Error('Provide both knowledgeBasePath and embeddingModel');
      retrieve = await createKnowledgeRetriever(config.knowledgeBasePath, createEmbedder(config.embeddingModel, config.ollamaBaseUrl));
    }
    return retrieve(query, chapter ? { topK: config.chapterRagTopK, maxTokens: config.chapterContextMaxTokens } :
      { topK: config.outlineRagTopK, maxTokens: config.outlineContextMaxTokens, similarityThreshold: config.outlineRagSimilarityThreshold });
  }
  type Stage = Exclude<Extract<keyof GenerationOptions, `${string}Model`>, 'embeddingModel'>;
  const client = (stage: Stage) => getLlmFromUri(options[stage] ?? options.model ?? config[stage]);
  const render = (name: string, vars: Record<string, string>) => formatTemplate(PROMPTS[name], vars);
  const text = (stage: Stage, message: string, mock: string) =>
    config.mockMode ? Promise.resolve(mock) : client(stage).generateText(message);

  while (state.next !== 'done') {
    const node: WorkflowNode = state.next;
    const chapter = state.plan.chapters[state.chapters.length];
    const chapterVars = { _Chapter: state.prose, _ChapterOutline: chapter?.outline ?? '', _Critique: state.critique };
    switch (node) {
      case 'extract_base_context':
        state.baseContext = await text('initialOutlineModel', render('GET_IMPORTANT_BASE_PROMPT_INFO', { _Prompt: prompt }), prompt);
        state.next = 'generate_story_elements';
        break;
      case 'generate_story_elements': {
        const sources = await knowledge(prompt, false);
        const brief = [prompt, state.baseContext, sources].filter(Boolean).join('\n\n');
        state.elements = await text('initialOutlineModel', render('STORY_ELEMENTS_PROMPT', { _OutlinePrompt: brief }), prompt);
        state.next = 'generate_initial_outline';
        break;
      }
      case 'generate_initial_outline': {
        const message = render('INITIAL_OUTLINE_PROMPT', { _StoryElements: state.elements, _BaseContext: prompt + '\n' + state.baseContext,
          _RagContext: await knowledge(prompt + '\n' + state.elements, false) });
        state.plan = config.mockMode ? { title: 'Mock story', chapters: [{ title: 'Chapter 1', outline: prompt }] } :
          await client('initialOutlineModel').generateStructured(message +
            '\nMatch the author’s requested chapter count exactly. For a one-chapter story put all events in one chapters entry.', planSchema);
        state.next = 'determine_chapter_count';
        break;
      }
      case 'determine_chapter_count':
        state.next = chapter ? 'plan_chapter_scenes' : 'generate_final_story';
        break;
      case 'plan_chapter_scenes': {
        const previous = state.chapters.at(-1) ?? '';
        state.knowledge = await knowledge([chapter.outline, previous.slice(-300), state.elements].join('\n'), true);
        const context = [prompt, state.baseContext, state.elements, previous, state.knowledge].join('\n\n');
        state.scenes = config.sceneGenerationPipeline && config.expandOutline && !config.mockMode ?
          (await client('chapterOutlineModel').generateStructured(render('SCENE_OUTLINE_PROMPT',
            { _ChapterOutline: chapter.outline, _StoryContext: context }), scenesSchema)).scenes : [chapter.outline];
        state.sceneIndex = 0;
        state.prose = '';
        state.revisions = 0;
        state.critique = '';
        state.next = 'generate_single_chapter_scene_by_scene';
        break;
      }
      case 'generate_single_chapter_scene_by_scene': {
        const scene = state.scenes[state.sceneIndex];
        const message = render('GENERATE_SCENE_PROMPT', { ...chapterVars, _PreviousContent: state.prose,
          _StoryElements: [prompt, state.baseContext, state.elements, JSON.stringify(state.plan), state.chapters.at(-1)].join('\n\n'),
          _RagContext: state.knowledge, _SceneOutline: scene });
        const next = await text(config.sceneGenerationPipeline ? sceneModels[state.sceneIndex] : 'chapterS4Model', message, 'Mock scene for ' + scene);
        state.prose = state.prose ? state.prose + '\n\n' + next : next;
        if (++state.sceneIndex === state.scenes.length) state.next = 'revise_buzz_terms';
        break;
      }
      case 'revise_buzz_terms':
        if (config.enableBuzzTermRevision) {
          glossary ??= config.styleGlossaryPath ? loadStyleGlossary(config.styleGlossaryPath) : config.styleGlossary;
        }
        if (config.enableBuzzTermRevision && glossary) {
          const message = render('REVISE_BUZZ_TERMS_PROMPT', { ...chapterVars,
            _AvoidTerms: glossary.avoidTerms.join('\n'), _AvoidPhrases: glossary.customAvoidPhrases.join('\n'),
            _Alternatives: Object.entries(glossary.preferredAlternatives).map(([k, v]) => k + ' → ' + v.join(', ')).join('\n') });
          const guidance = Object.entries(glossary.toneWords).map(([key, words]) => key + ': ' + words.join(', ')).join('\n');
          state.prose = await text('chapterRevisionModel', message + '\nStyle guidance (' + glossary.enforcementLevel + '):\n' + guidance, state.prose + '\n\n[Mock: Buzz terms revised]');
        }
        state.next = config.noChapterRevision || !config.chapterMaxRevisions ? 'increment_chapter_index' : 'critique_chapter';
        break;
      case 'critique_chapter':
        state.critique = await text('evalModel', render('CRITIQUE_CHAPTER_PROMPT', chapterVars), 'Mock critique');
        state.next = 'check_chapter_complete';
        break;
      case 'check_chapter_complete': {
        const complete = config.mockMode || (await client('checkerModel').generateStructured(
          render('CHECK_CHAPTER_COMPLETE_PROMPT', chapterVars), z.object({ IsComplete: z.boolean() }))).IsComplete;
        state.next = state.revisions < config.chapterMaxRevisions && (!complete || state.revisions < config.chapterMinRevisions) ?
          'revise_chapter' : 'increment_chapter_index';
        break;
      }
      case 'revise_chapter':
        state.prose = await text('chapterRevisionModel', render('REVISE_CHAPTER_PROMPT', chapterVars), state.prose);
        state.revisions++;
        state.next = 'critique_chapter';
        break;
      case 'increment_chapter_index':
        state.chapters.push('## ' + chapter.title + '\n\n' + state.prose);
        state.next = state.chapters.length === state.plan.chapters.length ? 'generate_final_story' : 'plan_chapter_scenes';
        break;
      case 'generate_final_story':
        state.story = '# ' + state.plan.title + '\n\n' + state.chapters.join('\n\n');
        if (config.enableFinalEditPass) state.story = await text('revisionModel',
          render('FINAL_STORY_PROMPT', { _StoryElements: state.elements || prompt, _Chapters: state.story }), state.story);
        state.next = config.translate ? 'translate_story' : 'done';
        break;
      case 'translate_story':
        state.story = await text('translatorModel', render('TRANSLATE_PROMPT', { _Text: state.story,
          _TargetLanguage: config.translate!, _TranslateInstructions: config.translatePrompt ?? '' }), state.story);
        state.next = 'done';
        break;
      default:
        throw new Error('Unknown workflow node: ' + node);
    }
    checkpoint?.(node, state);
  }
  return state.story;
}

/** Generate Markdown in memory. A stage-specific model overrides the shared model. */
export async function generateStory(prompt: string, options: GenerationOptions = {},
  progress?: { resume?: GenerationState; save: (state: GenerationState) => void },
): Promise<string> {
  return runWorkflow(prompt, options, initialWorkflowState(progress?.resume), (node, state) => {
    if (node === 'generate_initial_outline' || node === 'increment_chapter_index')
      progress?.save({ plan: state.plan, chapters: [...state.chapters] });
  });
}
