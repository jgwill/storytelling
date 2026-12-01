import { existsSync, readFileSync, renameSync, writeFileSync, rmSync } from 'node:fs';
import { lock } from 'proper-lockfile';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { initialWorkflowState, runWorkflow, type GenerationOptions, type GenerationState, type WorkflowState } from './generation.js';
import type { WorkflowNode } from './types.js';
import { SessionManager } from './session-manager.js';

/** Resume from the latest saved state, or replay the latest visit to a named node. */
export async function runStorySession(manager: SessionManager, sessionId: string, fromNode?: string,
  overrides: GenerationOptions = {}): Promise<void> {
  manager.loadSessionInfo(sessionId);
  const release = await lock(join(manager.baseLogsDir, 'Generation_' + sessionId));
  try {
    await runLockedSession(manager, sessionId, fromNode, overrides);
  } finally {
    await release();
  }
}

async function runLockedSession(manager: SessionManager, sessionId: string, fromNode: string | undefined,
  overrides: GenerationOptions): Promise<void> {
  const session = manager.loadSessionInfo(sessionId);
  if (!fromNode && session.status === 'completed' && existsSync(session.outputFile)) return;
  const latest = session.checkpoints.at(-1);
  const checkpoint = fromNode ? [...session.checkpoints].reverse().find(cp =>
    (cp.state.workflow as WorkflowState | undefined)?.next === fromNode) : latest;
  if (fromNode && !checkpoint && !(fromNode === 'extract_base_context' && !latest))
    throw new Error('No saved entry point for ' + fromNode);
  const saved = checkpoint ? manager.loadSessionState(sessionId, checkpoint.checkpointId) : {};
  if (checkpoint && !saved.workflow && !saved.generation) throw new Error('This checkpoint uses a different workflow');
  const workflow = (saved.workflow as WorkflowState | undefined) ?? initialWorkflowState(saved.generation as GenerationState | undefined);
  const config = { ...session.configuration, ...overrides };
  manager.updateSessionStatus(sessionId, 'in_progress', { configuration: overrides });
  try {
    const prompt = (saved.prompt as string | undefined) ?? readFileSync(session.promptFile, 'utf8');
    const save = (node: WorkflowNode, state: WorkflowState) => {
      if (config.debug) console.error(`Saved ${node}, next ${state.next}`);
      manager.saveCheckpoint(sessionId, node, { prompt, workflow: state }, {}, { workflow: { next: state.next } });
    };
    // Save the chosen entry before calling a provider so a failed replay remains resumable.
    if (!saved.workflow || fromNode) save(checkpoint?.nodeName ?? 'extract_base_context', workflow);
    const story = await runWorkflow(prompt, config, workflow, save);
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
