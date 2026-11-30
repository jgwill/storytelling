import { existsSync, readFileSync, renameSync, writeFileSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { generateStory, type GenerationOptions, type GenerationState } from './generation.js';
import { SessionManager } from './session-manager.js';

export async function runStorySession(manager: SessionManager, sessionId: string): Promise<void> {
  const session = manager.loadSessionInfo(sessionId);
  if (session.status === 'completed' && existsSync(session.outputFile)) return;
  const latest = session.checkpoints.at(-1);
  if (latest && !latest.state.generation) throw new Error('This checkpoint uses a different workflow');
  const resume = latest?.state.generation as GenerationState | undefined;
  manager.updateSessionStatus(sessionId, 'in_progress');
  try {
    const prompt = latest?.state.prompt as string | undefined ?? readFileSync(session.promptFile, 'utf8');
    const story = await generateStory(prompt, session.configuration as GenerationOptions, {
      resume,
      save: generation => manager.saveCheckpoint(sessionId, generation.chapters.length ? 'increment_chapter_index' : 'generate_initial_outline',
        { prompt, generation, current_chapter_index: generation.chapters.length, total_chapters: generation.plan.chapters.length }),
    });
    const target = resolve(session.outputFile);
    const temporary = target + '.' + randomUUID() + '.tmp';
    try {
      writeFileSync(temporary, story + '\n', { flag: 'wx' });
      renameSync(temporary, target);
    } finally {
      rmSync(temporary, { force: true });
    }
    manager.updateSessionStatus(sessionId, 'completed');
  } catch (error) {
    manager.updateSessionStatus(sessionId, 'failed');
    throw error;
  }
}
