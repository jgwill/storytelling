# storytellingjs

Generate Markdown stories from Node.js or the command line. The package name is `storytelling` and its CLI is `storytellingjs`. Requires Node.js 20 or later.

## Build and use locally

From the repository's `js/` directory, run `npm ci && npm run build`. To install this build in another project, run `npm pack` here and `npm install /path/to/storytelling-0.3.0.tgz` in that project.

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

Generation extracts the author’s instructions and story elements before planning chapters. By default it drafts individual scenes, applies the style glossary, then critiques and revises each chapter. Use `--no-scene-generation-pipeline` for a single chapter draft, `--chapter-max-revisions 0` to skip critique, and `--no-enable-buzz-term-revision` to skip the glossary pass. Final editing and translation are opt-in.

For a Markdown archive and a custom glossary, use the same YAML glossary and knowledge-base directory you use in Python. The gateway handles generation and the embedding server handles retrieval.

```bash
storytellingjs --prompt ferry.txt --output ferry.md \
  --model 'langfuse-gateway://claude-haiku-5-5' \
  --knowledge-base-path ./archive --embedding-model nomic-embed-text \
  --ollama-base-url http://localhost:11434 --style-glossary ./voice.yaml
```

Create a glossary with `storytellingjs --init-style-glossary voice.yaml`. Control outline and chapter retrieval independently with `--outline-rag-top-k`, `--chapter-rag-top-k`, and their context token budgets. The JS index ranks Markdown passages by cosine similarity. Ollama and OpenAI embeddings have built-in clients. For another embedding service, pass your batch embedding function to `createKnowledgeRetriever(directory, embed)` and pass the resulting `retriever` to `generateStory`. You can reuse one index for multiple stories.

The CLI and MCP server checkpoint each successful stage and each scene. After an interruption, `storytellingjs --resume <id>` continues at the first unfinished call. To redo a specific stage, use its most recent saved entry, for example `storytellingjs --resume <id> --resume-from-node revise_buzz_terms --style-glossary revised.yaml`. Earlier completed chapters remain available. Phase-one JS checkpoints resume at the chapter boundary they contain. Run session commands from the original working directory. Python LangGraph sessions have a separate on-disk format.

## Write from a story document

A story written in the Story Architect studio, or converted from NCP Studio, is a JSON document in the format of `@miadi/story-format`. Give it in place of a prompt:

```bash
storytellingjs --story bell.story.json --output bell.md --story-out bell.filled.json \
  --model "langfuse-gateway://claude-opus-4-8"
```

Each component with no content becomes one chapter, in the document's order. The components already written, the characters, the world and the subplots are the brief every stage reads, so the outline stages are skipped. `bell.md` is the Markdown of what was written. `bell.filled.json` is the same document with each chapter written into its component. Without `--story-out` it is named after the output (`bell.story.json` for `bell.md`).

- The source file is never overwritten, and a name that falls on it is refused.
- The telling and the links are left as they are. The teller, the occasion and the links are not sent to a model.
- `--story-rewrite` writes every component again, including those that already have content.
- A story whose telling is marked `sacred` is refused: nothing is generated into it.
- Versions 1, 2 and 3 of the document are read. The filled document is version 3.
- `--resume <id>` continues such a session and writes the filled document when it completes.

From Node:

```js
import { generateFromStoryDocument } from 'storytelling';

const { markdown, story, componentIds } = await generateFromStoryDocument(JSON.parse(text), { model });
```

`storyDocumentSource(document)` answers the plan and the brief without generating, and `writeChaptersBack(story, componentIds, chapters)` fills a document from chapters you already have. The Python CLI has no `--story` option.

Start the MCP server with `npm run start:mcp` from this directory. Its `generate_story` tool accepts a shared `model` URI and writes the manuscript to `output_file`.

Run `npm test` to compile the package and exercise its public entry points against a local gateway fixture.
