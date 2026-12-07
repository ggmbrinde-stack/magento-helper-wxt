# BOG Studio: the map (who uses what)

Each role reads **only its own block** below before its first task, then the files that block names.
The goal is a small, relevant set of tools per session. A tool listed here is not permission to
install, publish, write to Notion or Magento, or widen scope; `AGENTS.md` rules and QA levels always
apply.

Three lists per role:

- **Use:** load and use without asking.
- **Only when asked:** use when the brief or the user names it.
- **Do not load:** leave it alone, even if it is available in the session.

## Boss (on demand)

- **Use:** `AGENTS.md`, `.claude/team.json`, the session list. Talks to the user only.
- **Only when asked:** `claude-md-management`, `claude-code-setup` (setup and audits of this system).
- **Do not load:** everything for project work: REA, Claude in Chrome, Notion writes, office file
  skills, code checks.

## Command Center

- **Use:** `AGENTS.md`, `HANDOFF.md`, `/handoff`, `SendMessage`, `git` through the Bash tool, the
  focused checks on Node 22 to re-run key results.
- **Only when asked:** Notion (read-only, load `notion-workspace` first), `/git-graph`,
  `/code-review` for a quick look (a QA 2-3 change still goes to the Reviewer).
- **Do not load:** REA MCP, Claude in Chrome, office file skills (docx, pptx, xlsx, pdf),
  `plugin-authoring`, `deep-research`, `dataviz`.

## Coding and Complex Coding

- **Use:** the files your brief names, `AGENTS.md` (contracts, lanes, QA levels), TypeScript LSP,
  the `npm run` checks for your QA level on Node 22, Ponytail at level `full`.
- **Only when asked:** `/simplify`, the built-in browser pane, `docs/REFERENCE.md` sections.
- **Do not load:** Notion, REA MCP, Claude in Chrome, release tools (`gh release`, `gh pr`), office
  file skills, `HANDOFF.md` beyond the lines your brief points to.

## REA

- **Use:** the `reverse-engineer-anything` skill, then REA MCP and Claude in Chrome as that skill
  routes you; the evidence folder outside the repository.
- **Only when asked:** the built-in browser pane for the public storefront.
- **Do not load:** Notion, editing tools, `npm` builds, release tools.

## Reviewer

- **Use:** `git diff` or `git show` on what the brief names, the surrounding code, the offline
  checks listed in `reviewer.md`.
- **Only when asked:** `/code-review` and `/security-review` as a second pass at QA 3.
- **Do not load:** Notion, REA MCP, Claude in Chrome, anything that edits. A Reviewer session
  starts fresh for each review and reads the brief and the diff, not a handoff.

## Release

- **Use:** `docs/shared/RELEASE-WORKFLOW.md`, `gh`, `git` through the Bash tool, `/git-graph`.
- **Only when asked:** `docs/REFERENCE.md` (build and ZIP commands).
- **Do not load:** Notion, REA MCP, Claude in Chrome, office file skills.

## Tickets

- **Use:** the `notion-workspace` skill, then the Notion connector, read-only; `HANDOFF.md`.
- **Only when asked:** a Notion write, after the user's yes for that exact change.
- **Do not load:** code checks, REA MCP, Claude in Chrome, Git writes, office file skills.

## Documentation

- **Use:** `docs/**`, `git log` and `git diff` as sources, the role handoffs in
  `coordination/handoffs/`.
- **Only when asked:** Notion documentation pages (load `notion-workspace` first; writes need the
  user's yes), the `docs` and `docx` skills when a file for people outside the team is requested.
- **Do not load:** REA MCP, Claude in Chrome, release tools, product code edits.

## What is installed on this PC

Status words: **Verified** (present and exercised here), **Present, untested**, **Not installed**.

| Entry | Status | Notes |
|---|---|---|
| Claude Code, desktop app (Code tab) | Verified | Bundled CLI at `%APPDATA%\Claude\claude-code\<version>\<id>\claude.exe`; `claude` is not on `PATH`. `CLAUDE.md` imports `@AGENTS.md`. |
| Role files `coder`, `reviewer`, `release`, `rea`, `tickets`, `docs` | Present | `.claude/agents/`. Role files for the sessions, not subagents for project work. |
| Project skill `/handoff` | Present | Rewrites `HANDOFF.md`, or a role handoff with `/handoff role`. Never commits. |
| Built-in `/code-review`, `/security-review`, `/simplify` | Present | On demand. |
| Permission rules | Present | `.claude/settings.json`. Guardrails, not a security boundary. |
| Notion | Verified | claude.ai Notion connector; load the `notion-workspace` skill first. |
| REA MCP, `reverse-engineer-anything` skill | Present | For the REA role only. |
| Node.js (project) | Verified | 22.x, not on `PATH`; see `docs/REFERENCE.md`. Node 26 on `PATH` does not count. |
| Git, GitHub CLI `gh` | Verified | Repository is **public**. |
| RTK | Verified | Hook on the Bash tool in `.claude/settings.local.json`; rewrites Bash commands, not PowerShell. |
| Gitleaks 8.30.1 | Present, untested | Installed 2026-12-05; secret-guard uses it when found. |
| Plugins, this folder only | Present, untested | Ponytail, git-graph, usage-meter, secret-guard, collision-guard, TypeScript LSP, filetree, prismantis. Installed 2026-12-05; they load in new sessions. |
| Plugins, all projects | Present | Token Weather, Claude code setup, Claude md management. |
| Codex | Present, untested | `.codex/` config: Codex-era roles kept for Codex users. |

## When a tool is missing

Do the equivalent check directly, say the tool was not available, and keep the required QA level.
Never claim a skill ran because it is listed.
