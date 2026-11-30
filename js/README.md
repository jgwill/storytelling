# storytellingjs

Generate Markdown stories from Node.js or the command line. The package name is `storytelling` and its CLI is `storytellingjs`. Requires Node.js 20 or later.

## Build and use locally

From the repository's `js/` directory, run `npm ci && npm run build`. To install this build in another project, run `npm pack` here and `npm install /path/to/storytelling-0.2.0.tgz` in that project.

## Claude through the Langfuse gateway

Set `LANGFUSE_GATEWAY_HOST` and `LANGFUSE_GATEWAY_KEY` in the calling environment. Use the same model URI as the Python provider. Bare model IDs get the `anthropic:` prefix. Explicit connection prefixes are preserved.

```bash
node dist/cli/index.js --prompt story_prompt.txt --output story.md \
  --model 'langfuse-gateway://claude-haiku-5-5?session_id=river-draft&tags=draft'
```

The URI accepts `session_id`, `trace_name`, `tags`, `environment`, `max_tokens`, and `temperature`. Each request defaults to a trace named and tagged `storytelling` and a 16,000-token output budget. Quote the URI in the shell when it contains query parameters. Use `--chapter-s1-model`, for example, to override the shared model for the first scene of each chapter.

## Reuse in another project

```js
import { generateStory, getLlmFromUri } from 'storytelling';

const model = 'langfuse-gateway://claude-haiku-5-5?session_id=river-draft';
const markdown = await generateStory('A ferryman hears a bell beneath the ice.', {
  model,
  chapterMaxRevisions: 1,
});

const client = getLlmFromUri(model);
const title = await client.generateText('Suggest a short title for this story.\n' + markdown);
```

`generateStory` returns Markdown in memory. `getLlmFromUri` also provides `generateStructured(prompt, zodSchema)` for validated JSON. The client supports Langfuse Gateway, Ollama, Google Gemini, and OpenRouter. The default model is `ollama://qwen3:latest@localhost:11434`. Google reads `GEMINI_API_KEY` or `GOOGLE_API_KEY`. OpenRouter reads `OPENROUTER_API_KEY`.

## Workflow and sessions

The JS workflow plans chapters, optionally expands each into scenes, drafts prose, and runs up to the configured number of chapter revisions. Final editing and translation are opt-in. Use `--chapter-max-revisions 0` to skip critique and revision, or `--mock-mode` for an offline example.

The CLI and MCP server save checkpoints after planning and after each completed chapter. Resume with `storytellingjs --resume <id>` from the original working directory. An interrupted chapter restarts from its outline. Python still provides knowledge-base retrieval, glossary-driven revision, and arbitrary graph-node resume.

Start the MCP server with `npm run start:mcp` from this directory. Its `generate_story` tool accepts a shared `model` URI and writes the manuscript to `output_file`.

Run `npm test` to compile the package and exercise its public entry points against a local gateway fixture.
