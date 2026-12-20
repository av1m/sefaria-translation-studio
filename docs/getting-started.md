# Getting started

## Requirements

- Node.js 20+
- An API key for OpenAI, Anthropic, Google Gemini, or OpenRouter. In **Settings**, use the server’s `.env.local` configuration if available, or choose **Override on this browser** to enter a separate provider, model and key. The override accepts any model ID and is saved in the browser’s `localStorage`. The server key stays on the server.
- For the extension’s on-demand **+ Studio** request button (and as server fallback for all generation routes), configure `LLM_PROVIDER`, `LLM_MODEL` and `LLM_API_KEY` in `.env.local`; the extension itself sends only the Ref and target language.

## Run locally

```bash
cp .env.local.example .env.local
# put your LLM_API_KEY in .env.local, or paste it in Settings
npm install
npm run dev
```

`.env.local.example` includes a provider example and documents all Studio variables. See [Configuration](configuration.md) for the full reference. `STUDIO_DISABLE_BATCH=1` forces sequential translation.

Open [http://localhost:3000](http://localhost:3000). Saved translations are browsable at `/translations`.

## Development checks

```bash
npm run lint
npm test
npm run build
```

See [the extension’s Playwright instructions](extension.md#développement-et-tests) for browser checks.
