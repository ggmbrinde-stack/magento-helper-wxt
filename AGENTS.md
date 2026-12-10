# BOG Studio: AI Agent Context

> **Scope: no unrequested behaviour changes.** Do not change Magento page behaviour, Notion write
> rules, message contracts or lane boundaries unless the user asked for exactly that. Preserve other
> people's uncommitted work. Development is open on `experimental` (feature freeze lifted 2026-12-03).

Shared entry point for every coding agent (Claude Code, Codex, OpenCode). Claude Code loads it through
`CLAUDE.md`, which only imports `@AGENTS.md`; keep project rules here. Read only what the task needs:
`HANDOFF.md` (current state, open decisions), `docs/REFERENCE.md` (all commands, Node 22 setup, file
map, Notion links, known risks), `docs/README.md` (lane docs), `SKILLS.md` (the map).

**Language:** English for docs, handoffs, reports, commits and comments; Portuguese from Portugal
when the user asks. Keep the app's existing UI languages and the existing Portuguese docs (for example
`docs/shared/RELEASE-WORKFLOW.md`).

**Conduct:** never write em dashes. Keep replies short and plain; prefer chat and never switch modes
automatically. Before work, check the branch, base commit and working changes. No external messages
unless the user asks. Audits produce findings, not product fixes, and findings get an independent
review before they are reported as confirmed. Track security decisions outside this repository.

## Purpose

**BOG Helper**, a Chrome/Edge Manifest V3 extension for the BestOfGifts Magento admin: page helpers
(grids, category tree, custom options/PP, tier prices, bulk actions), a SKU resolver, image and text
audits, a batch runner with a local model bridge, and guarded Notion reads and writes. It helps
prepare products from disabled to enabled (D2E); it does not decide readiness or enable products.
Current version: **0.2.1** (`package.json`, which also drives the manifest and the ZIP name).

## Paths

- **Repository:** `C:\Users\User\Videos\GGM\repos\bog-studio\`, remote
  `ggmbrinde-stack/magento-helper-wxt` (**public**).
- **Old checkout (frozen local archive, never work or `git pull` there):**
  `C:\Users\User\Videos\BestOfGifts_Master\repos\bog-studio\`. It holds uncommitted PP evidence and
  the current Chrome installs (`chrome-installs/`).
- **Backup bundle of all refs:** `C:\Users\User\Videos\GGM\archive\bog-studio-2026-12-03\`.
- **Evidence and scratch:** outside the repository. `tmp/`, `coordination/`, `records/` are ignored.

## Branches and releases

- `experimental` is the everyday branch. `main` holds tested releases only and is all colleagues get.
- `main` is protected: it moves only by a pull request from `experimental` with a green `validate`
  check on the exact commit, merged with a **merge commit** (never squash or rebase).
- Releases are tags `n.n.n` on `main`, **without** `v` (first: `0.2.2`). No version tags exist yet.
- The Command Center commits and pushes on `experimental`, each time with the user's yes. Merges into
  `main`, tags and releases belong to the Release session, each with the user's yes.
- Details and the authenticated promotion checks: `docs/shared/RELEASE-WORKFLOW.md`.

## Architecture

- **Stack:** strict TypeScript, WXT 0.19, Preact, Zod. Node **22** (as in CI), `npm ci`, LF line
  endings (`.gitattributes`). Build output `.output/`, `.wxt/` (generated, ignored).
- **Entrypoints** (`src/entrypoints/`): `background/` (MV3 service worker: Notion client, resolver,
  batch, write gates), `content.ts` (Magento/storefront page), `dashboard/`, `sidepanel/`.
- **Lanes** (enforced by `npm run check:lanes`, rules L1-L5): `src/page`, `src/ui`, `src/dashboard`,
  `src/entrypoints` (UI); `src/audit`; `src/automation`; `src/shared` and `src/core` (bottom layer).
  A lane reaches another only through its barrel; `src/lib` must not exist; every module must be
  reachable from an entrypoint. Feature flags F1-F5: `npm run check:features`.
- **UI toolkit:** `src/ui/toolkit.css` is the only source. `npm run ui:sync` generates
  `src/public/ui/toolkit.css` and `src/ui/toolkitCss.ts`; never hand-edit those two.
- **Page features:** one folder per feature in `src/page/features/`, registered in `registry.ts`.

## Key contracts and invariants (do not break)

- **Magento native behaviour:** preserve native controls, handlers, forms, tabs, menus and save
  behaviour. No Magento REST/GraphQL calls. Never click Save, Delete or submit automatically.
  Magento form writes stay gated off (`WRITES_ENABLED = false` in `src/shared/flags.ts`).
  **One approved exception** (user decision 2026-12-04, release 0.2.2): the PP Apply/Save lane
  (`background/ppFreshForm.ts`, `page/features/pp-scan/{apply,remove,save}.ts`) fills custom
  options, clicks Save and confirms deletes, only after the user's explicit confirmation, and
  refuses PP429 and PP601. Do not widen it or reuse it elsewhere without a new approval.
  It is switched off (`PP_WRITES_ENABLED = false` in `src/shared/flags.ts`, preview only) from
  release 0.2.2 until the real
  PP429/PP601 Magento entity ids are added and a live test on a throwaway product passes.
  **Second approved exception** (user decision 2026-12-09): "Copy PP to a new code"
  (`background/ppCopy.ts`, `ppCopyPlan.ts`, `page/features/pp-scan/copy.ts`) creates one attribute
  set Based On the source set, follows the row's own Duplicate link, sets only `option_title` and
  `attribute_set_id` on the copy and presses the native Save (reusing `pressPpSave`, plus the
  read-only `readPpSaveOutcome`/`readPpReadiness`), then reads back. Our confirm screen replaces
  Magento's Duplicate confirm modal. Its helper tab opens in front and focus returns to the
  dashboard after the run. One PP at a time, only after the user's confirmation, refuses PP429 and PP601, never undoes.
  A batch (user decision 2026-12-09) runs the same single copy for each ticked PP, one after another,
  after one confirmation of the whole from-to list; every row is pre-checked first, and the batch
  stops at the first failure.
  Magento's Duplicate saves the copy on the source set at once, so the copy is saved on the page
  Duplicate opens. A stop before that Save shows a red warning, and "Finish this copy" (user decision
  2026-12-10) may redo only the Save step on that exact stuck copy, after the user's confirmation and
  a fresh check; it never deletes and never touches the source record.
  On in `experimental` (`PP_COPY_ENABLED = true`, user decision 2026-12-09, after live tests on
  throwaway codes passed); taking it to `main` needs the user's separate yes at release.
- **Category tree:** keep the real `Default Category` root checked and enabled.
- **Diagnostics** (`scripts/diag-*`, `probe-*`, `check-*live*`) must not save or change Magento data.
- **Notion writes:** Notion calls run only in background code. Listing Errors is create-only, deduped
  on SKU + error title (`src/audit/listingWriter.ts`). SKU Library may update only the whitelist in
  `src/audit/skuLibraryWriter.ts`, behind `NOTION_LIBRARY_UPDATES_ENABLED`, with exact-SKU match,
  diff and read-back; a non-empty page body is never overwritten. Every push needs explicit user
  confirmation, checked again in the background handler. No deletes, no block appends elsewhere.
  `npm run check:notion` is the static guard; keep it passing and do not widen its allow list.
- **Message contracts:** `src/core/messages/**` and `src/shared/**` are shared contracts. One named
  owner per change; dependents wait and integrate sequentially.
- **PP (custom options) work:** PP429 is UNCERTAIN (possibly partially applied): never replay it.
  PP601 is protected. The PP Python converter is not part of this repository.
- **Secrets and data:** never commit credentials, tokens, Magento admin URLs with keys or custom
  admin paths, customer or employee data, or local evidence. Anything pushed stays public in history.
  The token lives in extension settings, never in source, logs or the ZIP.

## Roles and sessions

One main session, the **Command Center**, talks to the user. It handles small fixes itself, splits
bigger work into task briefs, hands them to specialists, checks the results and reports once.

**Specialists are sessions**, not subagents: `BOG Studio · <Role>` in the sidebar section
`BOG_Studio`, started by the Command Center so they nest under it, each following its role file in
`.claude/agents/`. Briefs and reports go by `SendMessage` (`notify_when_idle` does not reach them). The
user can chat with any session. Never use the Agent tool for project work; only a quick read-only lookup
whose result goes into your own report. Nobody messages the Global Boss or a Boss unless the user says so.

| Session (`BOG Studio · …`) | Area | Role file | Model | Effort | Job |
|---|---|---|---|---|---|
| Boss | Global | (none) | Opus 5.5 | high | On demand: a deep decision inside this project. The Global Boss, outside this repo, oversees all projects |
| Command Center | Global | (this file) | Opus 5.5 | medium | Talks to the user, plans, briefs, verifies, reports; small fixes |
| Coding | Coding | `coder.md` | Sonnet 5.5 | medium | Simple and small tasks: routine code, tests, small fixes (QA 1-2) |
| Complex Coding | Coding | `coder.md` | Opus 5.5 | high | Critical paths (QA 3) |
| REA | Coding | `rea.md` | Opus 5.5 | medium | Read-only runtime evidence on live pages (REA MCP, Claude in Chrome); on demand |
| Reviewer | Maintenance | `reviewer.md` | Opus 5.5 | medium | Read-only review after QA 2-3 changes; a fresh session for each review |
| Release | Maintenance | `release.md` | Opus 5.5 | medium | `main`, tags, releases, GitHub and repo settings; release days only |
| Tickets | Tickets and Docs | `tickets.md` | Sonnet 5.5 | low | Notion tasks and bugs into briefs; on demand; Notion writes only with the user's yes |
| Documentation | Tickets and Docs | `docs.md` | Sonnet 5.5 | high | `docs/**` and milestone records from Git evidence; at milestones |

`.claude/team.json` holds the same list for the team board; keep both in step. Every role reads its
own block in `SKILLS.md` (the map) before its first task and loads nothing from the "Do not load" list.
At most the Command Center and one specialist are live (the Global Boss lives outside this project);
on-demand roles are started when needed and archived when their task is accepted.

A session cannot start another at a higher effort than its own: start Complex Coding, then raise its
effort with the user's approval. Archiving a session also archives the idle sessions nested under it.
A project specialist (for example Magento/PP) and a UI/UX chat are added only when the user approves.

### File ownership

| Role | Owns (may edit) | Does not |
|---|---|---|
| **Command Center** | `AGENTS.md`, `HANDOFF.md`, `SKILLS.md` and other root `*.md`; `docs/**` when Documentation is not working; `.claude/**`, `.codex/**`, `.gitignore`, `.gitattributes`; commits and pushes on `experimental` with the user's yes | Large code changes when a specialist fits; `main`, tags, releases |
| **Coding / Complex Coding** | `src/**`, `tests/**`, `scripts/**`, `public/**`, `wxt.config.ts`, `tsconfig.json`, `package.json` and `package-lock.json` except their `version` field (dependency changes need approval) | Docs, CI, the version field, Git |
| **Reviewer** | Nothing (read-only by instruction; it still has a shell) | Edits, Git writes |
| **REA** | Nothing in the repo; evidence in `C:\Users\User\Videos\GGM\evidence\rea\` | Edits, Git writes, Magento or Notion changes, logins |
| **Release** | `main`, tags, GitHub releases and repo settings (each with the user's yes); `.github/workflows/**`; at release time the `version` in `package.json` and `package-lock.json` | Product code, docs other than release notes in the PR |
| **Documentation** | `docs/**`, the text of release notes | Root rule files, `.claude/**`, product code, Git writes, Notion writes without the user's yes |
| **Tickets** | Nothing in the repo; Notion task and bug entries, each change with the user's yes | Edits, Git writes, priorities and scope |

Coding and Complex Coding are one role at two levels: the Command Center gives a task to exactly one
of them, never both at once. `.postman/`, `postman/`, `.vscode/`, `.mcp.json`: Command Center.

## Workflow and approvals

| Intent | Route |
|---|---|
| Small isolated fix | **Fast:** inspect, fix, focused checks, two-line report (Command Center) |
| Feature, shared contract, Notion/Magento behaviour | **Full:** brief, implement, verify, Reviewer, report |
| Planning, review, research, audit | **Planning only:** findings, no product fixes |
| Resume | Read `AGENTS.md`, `HANDOFF.md`, check Git state and files, continue |

**Ask first:** commit, push, merge (including `gh pr merge`), rebase, tag, stash, restore, branch
switches; `npm install`/`npm ci` or new dependencies; paid APIs; Notion writes; deleting files;
anything that writes the registry or a live system (Magento saves, Notion, Drime, GitHub settings).
Also ask before adding or widening Magento or Notion write behaviour, redesigning existing UI, or a
broad refactor. **Never:** `git clean`, `git reset --hard`, force-push. `.claude/settings.json`
enforces the main cases; prefix rules are guardrails, not a security boundary.

**Task brief:** goal; base commit; owned files; what to read (files, not transcripts); contracts and
QA level; done-when (acceptance + checks); what needs approval.

**Results:** changed files, checks run with exit codes, and what was not verified. The Command Center
re-runs the key checks; QA 2-3 work gets a Reviewer pass before it is accepted.

## Quality levels

All checks run on **Node 22** (`docs/REFERENCE.md`); Node 26 on `PATH` does not count.

| Level | Typical work | Required checks |
|---|---|---|
| **1 Basic** | Isolated change in one feature or script | `npm run typecheck` (includes toolkit sync, lanes, features), the focused `npm run test:*` script, `node --check` on touched `.mjs`/`.js` |
| **2 Extended** | Shared UI, dashboard sections, new control, audit rules | Level 1 + `npm test`, `npm run check:ui`, `npm run check:notion`, affected states (empty, loading, error, disabled product), every UI language the feature has, one polish pass |
| **3 Critical** | Notion writers, `src/shared/flags.ts`, `src/core/messages`, PP save/apply, category tree, bulk actions, enable flow, batch runner, guard scripts | Level 2 + `npm run zip`, contract review, failure paths, Reviewer pass, a real authenticated check by the user when possible (read-only, no saves) |

Report **Verified** (required checks passed), **Partially verified** (name the missing checks) or
**Blocked**. Never claim a check that was not run. Not runnable from an agent session: authenticated
Magento, live Notion writes, a GitHub Actions run. Say so instead of implying they passed.

## Token budget and working rules

- Small fixes stay in the Command Center; one specialist works at a time.
- Briefs give paths and done-when, never pasted code or transcripts.
- **Renew, do not keep compacting.** Renew a session after 3 compactions, or when its feature is
  merged and stable; never mid-edit. Steps: `/handoff role`, the user reads
  `coordination/handoffs/<role>.md`, archive, start a fresh one with the same name, model and effort,
  which reads that file first. Only checked facts go under "Verified". The Reviewer always starts
  fresh. **Milestone clean-up:** after a merge, Documentation writes the record in `docs/`, then
  every session that worked on it is renewed.
- One checkout, no git worktrees (no `node_modules`). Short `claude/<task>` branches only when the
  user asks (CI runs on them). Parallel work only when files do not overlap and only one session
  builds or runs `npm test`.
- Run `git` through the Bash tool, where the RTK hook compresses its output; PowerShell commands are
  not rewritten.
- Make the smallest complete change. Reuse existing patterns; no speculative abstractions.

## Where details live

`HANDOFF.md` (state), `docs/REFERENCE.md` (commands, Node 22, file map, Notion, risks),
`docs/README.md` (lane docs), `docs/shared/RELEASE-WORKFLOW.md` (promotion, pilot install),
`SKILLS.md` (the map: which role uses which tools), `coordination/handoffs/` (role handoffs, ignored
by Git). Codex-era history: `docs/shared/AGENT-WORKFLOW.md`, `AGENT-CHATS.md`, `.codex/`.

Git, the files and the checks win over any document, including this one. Notion holds decisions and
background: read-only unless asked; load the `notion-workspace` skill first.
