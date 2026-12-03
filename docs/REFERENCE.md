# BOG Studio: Reference

Long details, read on demand. Rules are in [AGENTS.md](../AGENTS.md); current state in
[HANDOFF.md](../HANDOFF.md). The commands below come from `package.json` and
`.github/workflows/ci.yml`; if they disagree with this page, the files win.

## Node 22 on this PC

`PATH` defaults to Node 26.14. CI and the project use Node 22. Node 22.23.5 is installed side by side:

```bash
# Bash tool, per command (shell state does not persist between calls)
export PATH="$LOCALAPPDATA/Programs/BOG-Tools/node-v22.23.5/node-v22.23.5-win-x64:$PATH"; node --version
```

```powershell
$env:PATH = "$env:LOCALAPPDATA\Programs\BOG-Tools\node-v22.23.5\node-v22.23.5-win-x64;$env:PATH"; node --version
```

Results from another Node version do not count as verification.

## Checks (same set as CI `validate`)

| Command | What it does | Time (approx.) |
|---|---|---|
| `npm ci` | Locked install; `postinstall` runs `wxt prepare`. Ask first | 20 s |
| `npm test` | All suites below, in sequence (414 tests on 2026-12-03) | 1.5 min |
| `npm run typecheck` | `tsc --noEmit`; `pretypecheck` runs toolkit sync check, lanes (L1-L5), features (F1-F5) | 30 s |
| `npm run check:ui` | Toolkit guardrails G1-G6 | fast |
| `npm run check:notion` | Static Notion write-boundary guard | fast |
| `npm run zip` | `prezip` guards, then `wxt zip -b chrome` to `.output/magento-helper-wxt-<version>-chrome.zip` | 1 min |

Focused suites (each bundles with esbuild into `.output/` and runs `node --test`):

| Script | Covers |
|---|---|
| `test:supplier`, `test:makito`, `test:enable`, `test:facts`, `test:attribute-set` | `src/audit/__tests__/` |
| `test:features` | `src/shared/__tests__/features.test.ts` |
| `test:batch` | `src/automation/__tests__/batchRunner.test.mjs` |
| `test:ui` | `tests/uiControls.test.ts`, `tests/assocBulk.test.ts` |
| `test:notion-retry`, `test:enable-freshness` | `scripts/__tests__/` |
| `test:pp-catalog`, `test:pp-scan`, `test:pp-preview`, `test:pp-selection`, `test:pp-apply`, `test:pp-save`, `test:pp-reconcile` | `tests/pp*.test.ts` |

Other scripts: `npm run dev` (WXT dev mode), `npm run build`, `npm run ui:sync` (regenerate toolkit
copies), `check:lanes`, `check:features`. Live or network scripts (`cat:check`, `index:build`,
`diag:badges`, `audit:badges`, `drime:test`) touch external systems: ask first and never save data.

Line endings: `.gitattributes` forces LF. With an older clone made under `core.autocrlf=true`,
`sync-toolkit --check` reports `src/ui/toolkitCss.ts` out of date; re-checkout fixes it.

## Build, load and pilot install

- Build output: `.output/chrome-mv3/`. Do not load it directly in Chrome for pilots; extract a ZIP
  to a versioned folder outside any repository (steps in `docs/shared/RELEASE-WORKFLOW.md`, PT).
- Chrome installs today: "BOG Helper Stable" and "BOG Helper Experimental", loaded unpacked from
  `chrome-installs/` in the old checkout, without a fixed key (old extension ID).
- The manifest now pins the ID with a public `key` (`eebpgbhafbgfielomiflmmogplbdoaeg`). The private
  key is outside the repo at `C:\Users\User\Videos\GGM\keys\bog-helper\` (back it up; never commit).
- Colleague installer: `scripts/install/install.cmd` installs the latest GitHub release into
  `%LOCALAPPDATA%\BOG-Helper\current` (guide: `docs/shared/INSTALACAO-COLEGAS.md`, PT).
- Promotion to `main`: authenticated read-only checks (Magento UI, Resolver, Disable to Enable),
  then a PR `experimental` to `main`, green `validate`, merge commit, tag `n.n.n`.

## File map

| Path | What |
|---|---|
| `src/entrypoints/` | `background/`, `content.ts`, `dashboard/`, `sidepanel/` |
| `src/page/features/<name>/` | Magento page features (22 folders), `registry.ts` |
| `src/ui/` | Toolkit: `toolkit.css` (source), generated `toolkitCss.ts` |
| `src/dashboard/` | Dashboard shell and sections |
| `src/audit/` | Resolver use, image/text audits, `enableFlow.ts`, `listingWriter.ts`, `skuLibraryWriter.ts`, `notionHealth.ts`, PP catalog |
| `src/automation/` | `batchRunner.ts`, batch state, mirror tidy, model bridge |
| `src/shared/` | `flags.ts` (write gates), `magento.ts`, `resolver.ts`, `schemas.ts`, `notion/` client, `drime.ts` |
| `src/core/messages/` | Runtime message contracts (`audit`, `automation`, `ui`, `envelope`) |
| `tests/`, `src/**/__tests__/`, `scripts/__tests__/` | Tests |
| `scripts/` | Guards (`check-*.mjs`, `sync-toolkit.mjs`), index/diag/probe helpers, `bridge/` |
| `docs/ui`, `docs/audit`, `docs/automation`, `docs/shared` | Lane docs, index in `docs/README.md` |
| `.codex/` | Codex-era agent config (kept for Codex) |
| `.claude/` | Claude Code agents, skills, shared permissions |
| `postman/`, `.postman/`, `.vscode/mcp.json`, `.mcp.json` | Read-only Magento API collection, MCP config |

## Notion (read-only unless the user asks; load `notion-workspace` first)

- BOG Studio home: https://app.notion.com/p/3fbb6705ae1f80d786defa572da983ba (stale on
  2026-12-03: still says freeze, private repo, `develop`).
- AI Setup: https://app.notion.com/p/42ab6705ae1f800e8783c6fb8535cb47, including "02 - Project &
  Session Handoffs" https://app.notion.com/p/42bb6705ae1f819f8818ed146deeb5ff (names the old checkout).
- Operational: PP - Catalog https://app.notion.com/p/40db6705ae1f81a7bb3ad866ec2488fa, SKU Library
  https://app.notion.com/p/a14943ff001c471ab5c59737060f7903, Listing Errors
  https://app.notion.com/p/b66b7bba175c4460b1e4455334ec7141, Disable2Enable
  https://app.notion.com/p/3fab6705ae1f802da130eed026ca26af.
- Team tasks database: https://app.notion.com/p/421b6705ae1f8170ac2bf7c6d0133b24.

## Known risks

- 17 vulnerable npm dependencies (4 moderate, 8 high, 5 critical) reported by `npm ci`; not triaged.
- The repository is public; the old history contains the custom Magento admin path. One security
  decision is tracked outside this repository.
- PP429 uncertain, PP601 protected (see `AGENTS.md`).
- The bulk actions toolbar forwards to Magento's own mass actions, which can change or delete data.
  Never trigger a destructive action on real records to test UI.
- Authenticated Magento behaviour and live Notion access are not verifiable from agent sessions.
- Magento admin is sometimes slow or unreliable for live walkthroughs.
