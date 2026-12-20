# Documentation

Documentation for **Sefaria Translation Studio**. Start with the section that matches what you need.

## Getting started

- [Getting started](getting-started.md) — requirements, install, run locally, development checks.

## Using the Studio

- [User guide](user-guide.md) — workflow, Segment/Chapter/Book modes, drafts, **Translate all**, linked commentaries, saving, handoff to Sefaria.
- [Chrome extension](extension.md) — preview saved translations in the Sefaria reader and request drafts inline with `+ Studio`.

## Configuration

- [Configuration](configuration.md) — environment variables, server vs browser LLM settings, local data folders.

## Architecture and reference

- [Architecture](architecture.md) — modules, API routes, local data, commentary workflow, batch translation UI, extension internals.
- [Domain terms](context.md) — glossary of app and Sefaria concepts.

## Decisions

Architecture decision records live in [`adr/`](adr/):

- [0001 — Gap at Ref grain, not Index grain](adr/0001-gap-at-ref-grain.md)
- [0002 — Labeled context pack, togglable helpers](adr/0002-labeled-context-pack.md)
- [0003 — Per-brick context toggles](adr/0003-per-brick-toggles.md)
- [0004 — Reproduce Source markup in Drafts](adr/0004-reproduce-source-markup.md)
- [0005 — Chrome extension previews local Versions as a DOM overlay](adr/0005-extension-dom-overlay.md)
- [0006 — Chrome extension syncs the Studio folder through a local Studio API](adr/0006-extension-folder-sync-via-studio-api.md)
- [0007 — Batch translation for chapters and books, with sequential fallback](adr/0007-batch-translation-with-sequential-fallback.md)
- [0008 — Chrome extension adds an on-demand translate-request button](adr/0008-extension-translate-request-button.md)

## Research

Background research lives in [`research/`](research/):

- [Sefaria AI-assisted, human-reviewed translation workflow](research/sefaria-translation-workflow.md)
- [Does extra context help or hurt LLM translation of a single literary/religious segment?](research/llm-translation-context.md)
- [Sefaria web reader internals](research/sefaria-extension-internals.md)
- [Extension data contract: local Version files ↔ Sefaria refs](research/extension-data-contract.md)
