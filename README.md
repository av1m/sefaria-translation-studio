# Sefaria Translation Studio

[![Powered by Sefaria](public/badges/powered-by-sefaria.png)](https://www.sefaria.org)

Independent, open proof of concept for **human-reviewed, AI-assisted translation** of Sefaria texts. Powered by Sefaria’s public API and data model; it does not write to Sefaria’s library or content pipeline. Drafts stay on your machine until a human exports a Version file and hands it off.

The [Powered by Sefaria](https://developers.sefaria.org/docs/usage-of-our-name-and-logo) badge means we use Sefaria’s data — it does **not** mean Sefaria built or endorses this tool.

## Documentation

Full documentation lives in [`docs/`](docs/README.md).

- [Documentation index](docs/README.md) — start here
- [Getting started](docs/getting-started.md) — requirements, local setup, checks
- [User guide](docs/user-guide.md) — workflow, drafts, commentaries, Translate all, handoff
- [Configuration](docs/configuration.md) — environment variables, LLM settings, local data
- [Architecture](docs/architecture.md) — modules, API routes, data flow
- [Domain terms](docs/context.md) — vocabulary used in the app
- [Chrome extension](docs/extension.md) — preview local translations in the Sefaria reader
- [Decisions](docs/adr/) · [Research](docs/research/)

## Quick start

```bash
cp .env.local.example .env.local   # add your LLM_API_KEY, or paste it in Settings
npm install
npm run dev                        # http://localhost:3000
```

## What this is not

- Not a path into production Sefaria.
- Not unreviewed machine translation for the library.
- Not a multi-user review product (no accounts, no approval states).

## License

- Application code: [MIT](LICENSE)
- Generated drafts: CC0 (disclaimed to the extent legally possible)

Sefaria texts remain under their own licenses (see each Version on Sefaria). Respect those licenses; this tool only reads public API responses.
