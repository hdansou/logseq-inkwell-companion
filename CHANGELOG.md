# Changelog

Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions follow [SemVer](https://semver.org/).

## [0.2.0] - 2026-12-18

### Added

- Export tables: the All pages table gets the Export button too, with its Backlinks counts. They are counted the way core counts them (aliases included; refs from hidden or recycled blocks, from the page itself or from its own views left out), so they can differ from a count the table has not refreshed yet.

### Fixed

- Export tables: rows that tie on the sort (say, the same updated-at) come out in the table's order on tag tables and All pages (by entity id, in the sort's direction) rather than the reverse.
- Export tables: the Tags column leaves out #Page (and #Root, #Asset) as the table does.

### Changed

- Plugin and marketplace descriptions name All pages among the tables Export works on.
- Build tool vite raised to 7.3.8 (GHSA-p4f5-76q4-ffq7, a dev-server flaw); it is not in the release zip.

## [0.1.1] - 2026-12-12

### Changed

- Rewritten in TypeScript (Vite build, Vitest, Biome), following the owner's plugin standards; behaviour unchanged. Logseq now loads `dist/index.html`, and `@logseq/libs` is bundled instead of fetched from jsDelivr, so the plugin makes no network requests.

### Security

- DOMPurify, which ships inside `@logseq/libs`, raised to 3.5.1 (GHSA-qm7q-q8h9-jg8q, GHSA-hrxw-jjj6-2g2j). Test tools updated too (happy-dom 21, ws 8.23); they are not in the release zip.
- Export puts only well-formed property names into its database queries; a malformed one is skipped instead of changing the query.
- Tweet heights are capped at 10000px, so a misbehaving embed can't stretch the page without end.

## [0.1.0] - 2026-10-18

### Added

- Own icon: two switches on the Inkwell theme's tile.
- Tweaks: a dialog with a card per feature (search, category filters, a feature's options on its card), from the command palette or the Open Tweaks button on the plugin's settings page. The settings page groups the switches under a heading per category. Export tables: each format has its own switch.
- Feature: export tables. An Export button on tag and query tables saves CSV or JSON, or copies the rows for a spreadsheet; every row, with the view's columns, filters, search and sort. In CSV and copied rows, text that starts like a formula (`=`, `+`, `-`, `@`) gets a leading `'` so spreadsheets keep it as text. Not yet: All pages and references tables, relative date filters, column titles in languages other than English.
- First version. Feature: fit embedded tweets to their content (moved here from the Inkwell theme's unreleased work); switching it off gives tweets their own height back. Settings: one switch per feature.
