#!/usr/bin/env node
/**
 * storytellingjs CLI
 * 
 * Command-line interface for story generation.
 * Parity with Python storytelling CLI.
 */

import { Command } from 'commander';
import chalk from 'chalk';
import { existsSync, readFileSync, writeFileSync } from 'fs';
import { resolve } from 'node:path';
import { writeSampleGlossary } from '../style-glossary.js';
import { runStorySession } from '../generation-session.js';
import { initialWorkflowState, type WorkflowState } from '../generation.js';
import { storyDocumentSource, writeChaptersBack } from '../story-document.js';
import type { StoryDocument } from '@miadi/story-format';
import { 
  SessionManager,
  VERSION,
  getModelUriExamples,
  suggestModelCombination,
} from '../index.js';

/** After a session that started from a story document: write the document with its components filled. */
function finishStoryDocument(manager: SessionManager, sessionId: string): string | undefined {
  const session = manager.loadSessionInfo(sessionId);
  const first = session.checkpoints[0];
  const last = session.checkpoints.at(-1);
  if (!first || !last) return undefined;
  const held = manager.loadSessionState(sessionId, first.checkpointId).storyDocument as
    { story: StoryDocument; componentIds: string[]; out: string } | undefined;
  if (!held) return undefined;
  const done = manager.loadSessionState(sessionId, last.checkpointId).workflow as WorkflowState;
  writeFileSync(held.out, JSON.stringify(writeChaptersBack(held.story, held.componentIds, done.chapters), null, 2) + '\n');
  return held.out;
}

const program = new Command();

program
  .name('storytellingjs')
  .description('🌸 storytellingjs — AI Story Generation System')
  .version(VERSION);

// Generate story command (default)
program
  .option('-p, --prompt <file>', 'Path to prompt file')
  .option('--story <file>', 'Story document (JSON, @miadi/story-format) to write from, in place of --prompt')
  .option('--story-out <file>', 'Where to write the story document with its components filled')
  .option('--story-rewrite', 'Write every component again, including those that already have content')
  .option('-o, --output <file>', 'Output file path')
  .option('--model <uri>', 'Shared model for every generation stage')
  .option('--eval-model <uri>', 'Model for chapter critique')
  .option('--checker-model <uri>', 'Model for revision checks')
  .option('--translator-model <uri>', 'Model for translation')
  .option('--translate <language>', 'Translate the finished story')
  .option('--translate-prompt <text>', 'Additional translation instructions')
  .option('--enable-final-edit-pass', 'Polish the completed manuscript')
  .option('--initial-outline-model <uri>', 'Model for initial outline')
  .option('--chapter-outline-model <uri>', 'Model for chapter outline')
  .option('--chapter-s1-model <uri>', 'Model for scene 1')
  .option('--chapter-s2-model <uri>', 'Model for scene 2')
  .option('--chapter-s3-model <uri>', 'Model for scene 3')
  .option('--chapter-s4-model <uri>', 'Model for scene 4')
  .option('--chapter-revision-model <uri>', 'Model for chapter revision')
  .option('--revision-model <uri>', 'Model for final revision')
  .option('--knowledge-base-path <path>', 'Path to knowledge base')
  .option('--embedding-model <uri>', 'Embedding model for RAG')
  .option('--ollama-base-url <url>', 'Ollama embedding server')
  .option('--outline-rag-top-k <n>', 'Outline retrieval result count', Number)
  .option('--chapter-rag-top-k <n>', 'Chapter retrieval result count', Number)
  .option('--outline-context-max-tokens <n>', 'Outline context budget', Number)
  .option('--chapter-context-max-tokens <n>', 'Chapter context budget', Number)
  .option('--outline-rag-similarity-threshold <n>', 'Minimum outline cosine similarity', Number)
  .option('--outline-rag-enabled', 'Retrieve outline context')
  .option('--no-outline-rag-enabled', 'Skip outline retrieval')
  .option('--chapter-rag-enabled', 'Retrieve chapter context')
  .option('--no-chapter-rag-enabled', 'Skip chapter retrieval')
  .option('--style-glossary <path>', 'Python-compatible YAML style glossary')
  .option('--init-style-glossary [path]', 'Write a sample YAML glossary')
  .option('--enable-buzz-term-revision', 'Apply glossary revision')
  .option('--no-enable-buzz-term-revision', 'Skip glossary revision')
  .option('--scene-generation-pipeline', 'Draft individual scenes')
  .option('--no-scene-generation-pipeline', 'Draft a whole chapter using its stage four model')
  .option('--no-chapter-revision', 'Skip chapter critique and revision')
  .option('--chapter-min-revisions <n>', 'Minimum chapter revision passes', Number)
  .option('--chapter-max-revisions <n>', 'Max revisions per chapter', '3')
  .option('--expand-outline', 'Expand outline', true)
  .option('--no-expand-outline', 'Do not expand outline')
  .option('--debug', 'Enable debug mode')
  .option('--mock-mode', 'Use mock responses for testing');

// Session management options
program
  .option('--list-sessions', 'List available sessions')
  .option('--session-info <id>', 'Show information about a session')
  .option('--resume <id>', 'Resume from session ID')
  .option('--resume-from-node <node>', 'Replay the most recent saved entry to a named node')
  .option('--migrate-session <id>', 'Migrate existing session to new format');

// Main action
program.action(async (options) => {
  const sessionManager = new SessionManager();

  if (options.initStyleGlossary) {
    const path = options.initStyleGlossary === true ? 'style_glossary.yaml' : options.initStyleGlossary;
    writeSampleGlossary(path);
    console.log(`Wrote ${path}`);
    return;
  }
  if (options.resumeFromNode && !options.resume) throw new Error('--resume-from-node requires --resume');

  // Handle --list-sessions
  if (options.listSessions) {
    const sessions = sessionManager.listSessions();
    
    if (sessions.length === 0) {
      console.log('No sessions found.');
      return;
    }

    console.log(chalk.bold(`Found ${sessions.length} sessions:`));
    console.log('-'.repeat(80));
    
    for (const session of sessions) {
      const statusIcon = {
        'completed': '✅',
        'in_progress': '🔄',
        'failed': '❌',
        'interrupted': '⏸️',
      }[session.status] ?? '❓';

      console.log(`${statusIcon} ${chalk.cyan(session.sessionId)}`);
      console.log(`   Created: ${session.createdAt}`);
      console.log(`   Status: ${session.status}`);
      console.log(`   Prompt: ${session.promptFile}`);
      console.log(`   Checkpoints: ${session.checkpoints.length}`);
      if (session.checkpoints.length > 0) {
        const lastCp = session.checkpoints[session.checkpoints.length - 1];
        console.log(`   Last checkpoint: ${lastCp.nodeName}`);
      }
      console.log();
    }
    return;
  }

  // Handle --session-info
  if (options.sessionInfo) {
    try {
      const session = sessionManager.loadSessionInfo(options.sessionInfo);
      const checkpoints = sessionManager.listCheckpoints(options.sessionInfo);

      console.log(chalk.bold(`Session: ${session.sessionId}`));
      console.log('-'.repeat(50));
      console.log(`Created: ${session.createdAt}`);
      console.log(`Status: ${session.status}`);
      console.log(`Prompt: ${session.promptFile}`);
      console.log(`Output: ${session.outputFile}`);
      console.log(`Last checkpoint: ${session.lastCheckpoint}`);
      console.log();
      console.log(chalk.bold(`Checkpoints (${checkpoints.length}):`));
      
      checkpoints.forEach((cp, i) => {
        console.log(`  ${i + 1}. ${cp.nodeName} (${cp.timestamp})`);
      });

      if (checkpoints.length > 0) {
        const resumePoint = sessionManager.getResumeEntryPoint(options.sessionInfo);
        console.log(`\nSuggested resume point: ${chalk.green(resumePoint)}`);
      }
    } catch (e) {
      console.error(chalk.red(`Error loading session info: ${(e as Error).message}`));
      process.exit(1);
    }
    return;
  }

  // Handle --migrate-session
  if (options.migrateSession) {
    try {
      const { migrateExistingSession } = await import('../session-manager.js');
      const sessionInfo = migrateExistingSession('Logs', options.migrateSession);
      console.log(chalk.green(`✓ Successfully migrated session ${options.migrateSession}`));
      console.log(`  Status: ${sessionInfo.status}`);
      console.log(`  Checkpoints: ${sessionInfo.checkpoints.length}`);
    } catch (e) {
      console.error(chalk.red(`Error migrating session: ${(e as Error).message}`));
      process.exit(1);
    }
    return;
  }

  const config = Object.fromEntries(Object.entries(options).filter(([key]) =>
    program.getOptionValueSource(key) === 'cli' &&
    !['prompt', 'story', 'storyOut', 'storyRewrite', 'output', 'resume', 'resumeFromNode', 'chapterRevision', 'styleGlossary'].includes(key)));
  if (options.chapterRevision === false) config.noChapterRevision = true;
  if (options.styleGlossary) config.styleGlossaryPath = resolve(options.styleGlossary);
  if (options.knowledgeBasePath) config.knowledgeBasePath = resolve(options.knowledgeBasePath);
  if (config.chapterMaxRevisions !== undefined) config.chapterMaxRevisions = Number(config.chapterMaxRevisions);

  // Handle --resume
  if (options.resume) {
    try {
      const session = sessionManager.loadSessionInfo(options.resume);
      await runStorySession(sessionManager, options.resume, options.resumeFromNode, config);
      console.log(`Wrote ${session.outputFile}`);
      const storyOut = finishStoryDocument(sessionManager, options.resume);
      if (storyOut) console.log(`Wrote ${storyOut}`);
    } catch (e) {
      console.error(chalk.red(`Error resuming session: ${(e as Error).message}`));
      process.exit(1);
    }
    return;
  }

  // A story document as the source: its components are the plan, and the chapters are written back into them.
  if (options.story) {
    if (!existsSync(options.story)) {
      console.error(chalk.red(`Error: Story document '${options.story}' not found`));
      process.exit(1);
    }
    const storyFile = resolve(options.story);
    const outputFile = resolve(options.output ?? `story_output_${Date.now()}.md`);
    const storyOut = resolve(options.storyOut ?? outputFile.replace(/\.md$/i, '') + '.story.json');
    if (storyOut === storyFile) {
      console.error(chalk.red('Error: --story-out names the story document itself. The source is never overwritten.'));
      process.exit(1);
    }
    let source;
    try {
      source = storyDocumentSource(JSON.parse(readFileSync(storyFile, 'utf8')), { rewrite: Boolean(options.storyRewrite) });
    } catch (e) {
      console.error(chalk.red(`Error reading story document: ${(e as Error).message}`));
      process.exit(1);
    }
    const sessionId = sessionManager.createSession({ promptFile: storyFile, outputFile, config });
    const workflow = initialWorkflowState({ plan: source.plan, chapters: [] });
    sessionManager.saveCheckpoint(sessionId, 'generate_initial_outline',
      { prompt: source.prompt, workflow, storyDocument: { story: source.story, componentIds: source.componentIds, out: storyOut } },
      {}, { workflow: { next: workflow.next } });
    console.log(`Session: ${sessionId}`);
    await runStorySession(sessionManager, sessionId);
    console.log(`Wrote ${outputFile}`);
    console.log(`Wrote ${finishStoryDocument(sessionManager, sessionId)}`);
    return;
  }

  // Handle story generation (requires --prompt)
  if (!options.prompt) {
    console.log(chalk.bold('🌸 storytellingjs - AI Story Generation System\n'));
    console.log('Usage: storytellingjs [OPTIONS] --prompt <file>\n');
    console.log('Session Management:');
    console.log('  --list-sessions           List available sessions');
    console.log('  --session-info <id>       Show information about a session');
    console.log('  --resume <id>             Resume from session ID');
    console.log('\nFor full options, run: storytellingjs --help');
    console.log('\n' + getModelUriExamples());
    return;
  }

  // Validate prompt file exists
  if (!existsSync(options.prompt)) {
    console.error(chalk.red(`Error: Prompt file '${options.prompt}' not found`));
    process.exit(1);
  }

  const outputFile = resolve(options.output ?? `story_output_${Date.now()}.md`);
  const sessionId = sessionManager.createSession({
    promptFile: resolve(options.prompt), outputFile,
    config,
  });
  console.log(`Session: ${sessionId}`);
  await runStorySession(sessionManager, sessionId);
  console.log(`Wrote ${outputFile}`);

});

// Workflow info command
program
  .command('workflow')
  .description('Describe the story generation workflow')
  .option('--stage <name>', 'Get info about a specific stage')
  .action((options) => {
    if (options.stage) {
      const stageInfo = getStageInfo(options.stage);
      console.log(stageInfo);
    } else {
      console.log(getWorkflowDescription());
    }
  });

// Model recommendation command
program
  .command('recommend')
  .description('Get model recommendations for story types')
  .option('-t, --type <type>', 'Story type (general, fantasy, scifi, mystery, romance)', 'general')
  .option('-s, --speed', 'Prioritize speed over quality')
  .action((options) => {
    const result = suggestModelCombination(options.type, options.speed);
    console.log(chalk.bold(`\nRecommended Model Configuration for ${options.type.charAt(0).toUpperCase() + options.type.slice(1)} Story\n`));
    console.log(result.recommendation);
    console.log('\nAll Recommendations:');
    console.log(`  Balanced: ${result.details.balanced}`);
    console.log(`  Quality: ${result.details.quality}`);
    console.log(`  Local: ${result.details.local}`);
  });

// Examples command
program
  .command('examples')
  .description('Show usage examples')
  .action(() => {
    console.log(chalk.bold('\n🌸 storytellingjs Examples\n'));
    
    console.log(chalk.dim('# Generate a story'));
    console.log('  storytellingjs --prompt story_prompt.txt --output my_story.md\n');
    
    console.log(chalk.dim('# List sessions'));
    console.log('  storytellingjs --list-sessions\n');
    
    console.log(chalk.dim('# Resume a session'));
    console.log('  storytellingjs --resume <session-id>\n');
    
    console.log(chalk.dim('# Get workflow info'));
    console.log('  storytellingjs workflow\n');
    
    console.log(chalk.dim('# Get model recommendations'));
    console.log('  storytellingjs recommend --type fantasy\n');
    
    console.log(chalk.dim('# With specific models'));
    console.log('  storytellingjs --prompt story.txt \\');
    console.log('    --initial-outline-model google://gemini-pro \\');
    console.log('    --chapter-s1-model google://gemini-2.5-flash\n');
  });

program.parseAsync(process.argv).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});

// Helper functions

function getWorkflowDescription(): string {
  return `
${chalk.bold('Storytelling Workflow')}

The storytelling system generates narratives through 6 major stages:

${chalk.bold('1. Story Elements Extraction')}
   - Analyzes the user's prompt
   - Identifies genre, theme, pacing, and style preferences

${chalk.bold('2. Initial Outline Generation')}
   - Creates comprehensive story outline with:
     - Story title and premise
     - Main characters with details
     - Plot structure

${chalk.bold('3. Chapter Planning')}
   - Breaks down outline into individual chapters
   - Creates detailed chapter outline with 4-scene structure

${chalk.bold('4. Scene Generation')}
   - Generates 4 scenes per chapter:
     - Scene 1: Establish/Introduce
     - Scene 2: Develop/Complicate
     - Scene 3: Intensify/Escalate
     - Scene 4: Resolve/Transition

${chalk.bold('5. Chapter Revision')} (Up to 3 passes)
   - Internal consistency
   - Character coherence
   - Pacing and flow

${chalk.bold('6. Final Story Revision')}
   - Global consistency checks
   - Thematic coherence
   - Final prose polish

Use ${chalk.cyan('storytellingjs workflow --stage <name>')} for stage details.
`.trim();
}

function getStageInfo(stageName: string): string {
  const stages: Record<string, string> = {
    story_elements: `
${chalk.bold('Story Elements Stage')}

Extracts and structures information from the user's story prompt.

${chalk.dim('Input:')} Raw user prompt
${chalk.dim('Output:')} Structured story elements (genre, theme, pacing, style)

${chalk.bold('Why This Matters:')}
- Sets the tone for all subsequent generation
- Ensures the story remains true to user's vision

${chalk.dim('Typical Duration:')} 1-2 minutes
`,
    initial_outline: `
${chalk.bold('Initial Outline Generation')}

Creates the foundational story structure.

${chalk.dim('Input:')} Story elements, user prompt, optional knowledge base context
${chalk.dim('Output:')} Complete story outline including title, premise, characters, plot points

${chalk.bold('Key Components:')}
- Story title and tagline
- Protagonist and antagonist profiles
- Plot structure breakdown
- Chapter-level summaries

${chalk.dim('Typical Duration:')} 2-5 minutes
`,
    scene_generation: `
${chalk.bold('Scene Generation')}

Generates polished prose for individual scenes.

${chalk.dim('Input:')} Chapter outline, scene specifications
${chalk.dim('Output:')} 4 complete scenes per chapter (500-1000 words each)

${chalk.bold('Scene Types:')}
- Scene 1: Establish/Introduce scene elements
- Scene 2: Develop conflict or complication
- Scene 3: Intensify drama or tension
- Scene 4: Resolve or transition forward

${chalk.dim('Typical Duration:')} 3-5 minutes per chapter
`,
  };

  const key = stageName.toLowerCase().replace(/-/g, '_');
  return stages[key] ?? chalk.yellow(`Stage '${stageName}' not found. Try: story_elements, initial_outline, scene_generation`);
}
