# BOG Studio: Tools and Skills

What is actually available to agents on this PC, checked on **2026-12-03**. A tool listed here is
not permission to install, publish, write to Notion or Magento, or widen scope; `AGENTS.md` rules and
QA levels always apply. Re-check before relying on an entry.

## Status words

- **Verified:** present and exercised here on the date above.
- **Present, untested:** installed or configured, not exercised for this project.
- **Not installed:** absent here.

## Claude Code (primary client)

| Entry | Status | Notes |
|---|---|---|
| Claude Code, desktop app (Code tab) | Verified | Bundled CLI 2.1.334 at `%APPDATA%\Claude\claude-code\<version>\<id>\claude.exe`; `claude` is not on `PATH`. `CLAUDE.md` imports `@AGENTS.md`. |
| Project agents `coder`, `reviewer`, `release` | Present, untested | `.claude/agents/`. Role files for the standing sessions. Not used as subagents for project work (see `AGENTS.md`). |
| Built-in agents Explore, Plan | Present | Read-only search and planning helpers. |
| Project skill `/handoff` | Present, untested | `.claude/skills/handoff/`: rewrites `HANDOFF.md` from Git evidence; never commits. |
| Built-in `/code-review`, `/security-review`, `/simplify` | Present | On demand; `/code-review` complements the `reviewer` agent. |
| Permission rules | Present, untested | `.claude/settings.json`, Bash and PowerShell forms: ask before commit, push, merge, rebase, tag, stash, checkout, switch, restore, `git rm`, PR create/merge, releases, workflows, npm/pnpm install and ci, winget, file deletion; deny `git clean`, `git reset --hard`, force-push. Guardrails, not a security boundary (for example `git -C . push` is not matched). |
| Notion | Verified | claude.ai Notion connector, read-only use; load the `notion-workspace` skill first. Project `.mcp.json` also declares the Notion MCP server. |
| Built-in browser pane | Present | No authenticated Magento session assumed. |

## Command-line tools

| Tool | Version | Status |
|---|---|---|
| Node.js (project) | 22.23.5 | Verified: `%LOCALAPPDATA%\Programs\BOG-Tools\node-v22.23.5\node-v22.23.5-win-x64`, not on `PATH`; see `docs/REFERENCE.md`. |
| Node.js (`PATH` default) | 26.14.0 | Present; do not use for checks. |
| Git | 2.56.1 | Verified |
| GitHub CLI `gh` | 2.106.0 | Verified: logged in as `ggmbrinde-stack`. Repository is **public**. |
| RTK | 1.3.0 (WinGet) | Verified 2026-12-03: `rtk hook check "git status"` returns `rtk git status`, and a Bash `git status` raised `rtk gain` from 199 to 200 commands. Hook `rtk hook claude` (PreToolUse, matcher `Bash`) in `.claude/settings.local.json` (this PC only, ignored by Git). Rewrites Bash tool commands, not PowerShell. Savings: `rtk gain`. |
| Ponytail | plugin `ponytail@ponytail` | Not installed for this folder (installed only for mockup-studio). The user installs it with the bundled CLI, `--scope local`. Level `full` for coding sessions, `lite` or `off` in the Command Center. |
| Codex | `.codex/` config | Present, untested here: Codex-era roles kept for Codex users. |

## When a tool is missing

Do the equivalent check directly, say the tool was not available, and keep the required QA level.
Never claim a skill ran because it is listed.
