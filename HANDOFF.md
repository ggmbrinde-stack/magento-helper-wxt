# BOG Studio: Handoff

Short verified state. Rules: [AGENTS.md](AGENTS.md). Commands and links:
[docs/REFERENCE.md](docs/REFERENCE.md). Older handoffs in `docs/shared/` are history.

## Current state (2026-12-03)

- Checkout `C:\Users\User\Videos\GGM\repos\bog-studio`, branch `experimental`.
- `origin/experimental` at `41ad0e0`. Local `2f63e9b` (docs: experimental/main flow, freeze lifted)
  is committed but **not pushed**.
- `main` at `dba3f42` (2026-11-06), protected, not promoted since. No version tags yet; the first
  release will be tag `0.2.2` (no `v`). Archive tags: `archive/experimental-2026-12-03`,
  `preservation/20261125/experimental-drime-integration`.
- Version in `package.json`: `0.2.1`.
- The Claude Code setup (`AGENTS.md`, `CLAUDE.md`, this file, `SKILLS.md`, `docs/REFERENCE.md`,
  `.claude/`) is committed on `experimental` after `2f63e9b`, also **not pushed**.
- Sessions (sidebar `BOG_Studio`): Command Center (Opus, medium) with standing Coding (Sonnet,
  medium), Complex Coding (Opus, high), Reviewer (Opus, medium), Release (Opus, medium).

## Verified

2026-12-03, Node 22.23.5, this checkout, re-run during the Claude Code setup (all exit 0):

- `npm test` 414/414 pass; `npm run typecheck` pass (lanes L1-L5, features F1-F5); `npm run check:ui`
  (G1-G6) pass; `npm run check:notion` pass; `npm run zip` builds
  `magento-helper-wxt-0.2.1-chrome.zip`.
- GitHub: secret scanning and push protection on; the exposed Notion token was rotated; the four
  alerts are resolved as revoked.

## Not verified

- Authenticated Chrome/Magento behaviour and live Notion access.
- `SendMessage` briefs and reports between the Command Center and specialists (sessions started,
  no brief sent yet).
- The PowerShell forms of the permission rules (they load; not exercised).

## Decisions

- 2026-12-03: `experimental` for all work, `main` for tested releases via PR + green `validate` +
  merge commit. Feature freeze lifted; Magento/Notion write changes, UI redesigns and broad refactors
  still need approval.
- 2026-12-03: repository stays public (owner decision).
- 2026-12-03: Claude Code Command Center with standing specialists (Coding, Complex Coding,
  Reviewer, Release); release tags `n.n.n` without `v`; the handoff lives in this root file.
- `.codex/` stays for Codex; `docs/shared/AGENT-WORKFLOW.md` and `AGENT-CHATS.md` are history.
- PP429 uncertain (never replay); PP601 protected.

## Open decisions

- Push `2f63e9b` and the setup commit to `origin/experimental` (user: "not yet").
- A project specialist (Magento/PP) later, if needed.
- New Chrome install folders outside any repository, then retire the old ones.
- Triage of 17 npm vulnerabilities.
- Notion update: BOG Studio home and the AI Setup handoff page are stale.

## Next actions

1. Command Center: get approval to push `experimental` (two local commits).
2. User + Command Center: create the new Chrome install folders for Stable and Experimental.
3. Release: first promotion (authenticated checks, PR to `main`, version `0.2.2`, tag `0.2.2`).
