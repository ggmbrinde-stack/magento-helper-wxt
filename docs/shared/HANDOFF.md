# Project handoff

Current handoff, updated 2026-12-03. It replaces [PROJECT-HANDOFF-2026-11-05.md](PROJECT-HANDOFF-2026-11-05.md), which stays as history. Working rules are in [AGENTS.md](../../AGENTS.md); branches and releases in [RELEASE-WORKFLOW.md](RELEASE-WORKFLOW.md).

## Repository

- GitHub: `ggmbrinde-stack/magento-helper-wxt`, **public**. Local folder name: `bog-studio`.
- Stack: strict TypeScript, WXT, Chrome/Edge Manifest V3, Preact, Zod. Product code in `src/`, `tests/` and `scripts/`; lanes in [docs/README.md](../README.md).
- Working checkout: a fresh clone made on 2026-12-03. The previous checkout is kept only as a frozen local archive (it still holds uncommitted PP evidence and the current Chrome installs). Never work or `git pull` there.

## Branches and releases

- `experimental`: all development. `main`: finished, green work only, promoted from `experimental` by pull request with a green `validate` check. Releases are `vX.Y.Z` tags on `main`.
- `main` is at `dba3f42` (2026-11-06) and has not been promoted since. `experimental` holds all later work.
- On 2026-12-03 `develop` and `codex/release-baseline` were deleted (both fully contained in `experimental`) and draft PR #1 was closed. Tag `archive/experimental-2026-12-03` keeps the branch as it was before `tmp/`, `coordination/`, `records/` and 49 one-off root files were removed.

## Status

- **Feature freeze lifted** on 2026-12-03: new features are allowed on `experimental`. Writes to Magento or Notion, UI redesigns and broad refactors still need explicit approval first.
- PP work: PP429 is UNCERTAIN (possibly partially applied); do not replay it. PP601 is protected. The PP Python converter work is separate and not part of this repository.
- Unchanged product rules: preserve Magento native controls and save behavior, keep the `Default Category` root checked, keep Notion writer guards and confirmations.

## Verification baseline

2026-12-03, clean clone, Node 22.23.5, default Windows Git settings:

- `npm ci`, then `npm test`: 414 of 414 pass.
- `npm run typecheck`: pass, including lane (L1-L5) and feature (F1-F5) checks.
- `npm run check:ui` (G1-G6) and `npm run check:notion`: pass.
- `npm run zip`: builds `magento-helper-wxt-0.2.1-chrome.zip`.
- Not verified: authenticated Chrome/Magento behavior and live Notion access.

## Security

- GitHub secret scanning and push protection are on (2026-12-03).
- A Notion token committed earlier in a root script was rotated on 2026-12-03. The four GitHub alerts (that token and three expired Notion file links) are resolved as revoked.
- One open security decision is tracked outside this public repository.
- `npm ci` reports 17 vulnerable dependencies (4 moderate, 8 high, 5 critical). Not yet triaged.

## Next steps

1. Claude Code setup: a coordinating main session plus coder, reviewer and installer roles, replacing the Codex roles in [AGENT-WORKFLOW.md](AGENT-WORKFLOW.md).
2. New Chrome install folders outside any repository for BOG Helper Stable and Experimental. Load them, re-enter settings, then disable the old installs.
3. First promotion: the authenticated checks in [RELEASE-WORKFLOW.md](RELEASE-WORKFLOW.md), a pull request from `experimental` to `main`, version `0.2.2` and tag `v0.2.2`, then rebuild Stable from the tag.
4. Update Notion: the BOG Studio home (branches, workflow, visibility) and the project handoff page.
5. Later: triage the dependency vulnerabilities.
