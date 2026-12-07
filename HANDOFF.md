# BOG Studio: Handoff

Short verified state. Rules: [AGENTS.md](AGENTS.md). Commands and links:
[docs/REFERENCE.md](docs/REFERENCE.md). The map of roles and tools: [SKILLS.md](SKILLS.md).
Role handoffs: `coordination/handoffs/<role>.md` (ignored by Git). Older handoffs in `docs/shared/`
are history.

## Current state (2026-12-07)

- Checkout `C:\Users\User\Videos\GGM\repos\bog-studio`, branch `experimental`, HEAD `7e80101`
  (= `origin/experimental`, nothing unpushed, no stashes).
- `main` at `32323f3` (PR #2 merge). GitHub release **BOG Helper 0.2.2** (tag `0.2.2`) published
  2026-12-04. `package.json` version `0.2.2` (the "Current version 0.2.1" line in `AGENTS.md` is stale).
- PP Apply/Save is off (`PP_WRITES_ENABLED = false`); PP Preview is read-only.
- `7e80101` (2026-12-05): PP Preview reads only the "New" location table of a Notion PP page,
  media blocks no longer mark a page partial, the batch counts "previewed" codes, the picked row is
  tracked by page id. Reviewed by the Reviewer session.
- **Uncommitted, 17 entries, two groups:**
  1. **Team system** (10): `AGENTS.md`, `SKILLS.md` (now the map), `.claude/team.json`,
     `.claude/agents/{tickets,docs}.md` (new), one line in `coder/reviewer/release/rea.md`,
     `.claude/skills/handoff/SKILL.md` (adds `/handoff role`). Finished and checked; waits for the
     user's yes to commit.
  2. **Updates section** (7): `package.json` (adds `test:updates`), `Dashboard.tsx`,
     `dashboard.css`, `sections/ui/Updates.tsx`, `sections/ui/updatesModel.ts`,
     `shell/useUpdates.ts`, `tests/updates.test.ts`. Dashboard update notice (step 2 of the
     installer plan). Builds and tests pass; waits for the user's Chrome test, then a commit.

## Verified

2026-12-07, Node 22.23.5, this checkout with all 17 entries in place (all exit 0):
`npm run typecheck`, `npm test` (18 suites, 0 failures, includes `test:updates`),
`npm run check:ui`, `npm run check:notion`, `npm run build`.
`.claude/team.json` parses (exit 0); `AGENTS.md` is 199 lines; no em dashes in the team files.
CI green on `7e80101` (2026-12-05).

## Not verified

- Updates section in a real Chrome (menu, daily GitHub check, "Copiar comando", "Recarregar").
  No Reviewer pass recorded for it yet (QA 2).
- PP 42 preview in the user's Chrome with the `7e80101` build.
- Authenticated Magento, live Notion reads from the extension, `install.cmd` against release 0.2.2.
- A fresh Coding session naming only its block of `SKILLS.md`.

## Decisions

- 2026-12-03: `experimental` for all work, `main` via PR + green `validate` + merge commit; tags
  `n.n.n` without `v`; repository stays public; colleagues install with `install.cmd`.
- 2026-12-04: PP Apply/Save is the one approved Magento write exception; switched off from 0.2.2
  until PP429/PP601 entity ids are added and a live throwaway test passes.
- 2026-12-05, PP sync direction (user): Notion is the source of truth and always wins. Only
  `Estado = Validado` may sync; any other status is blocked with an alert. A PP only in Notion is
  created in Magento. Review and confirm by batch.
- 2026-12-05: team system (areas, Tickets and Documentation roles, the map, renewal after 3
  compactions). Desktop sessions cannot start as a role file and connectors are not per session, so
  the map is an instruction, not a hard limit.
- PP429 uncertain (never replay); PP601 protected.

## Open decisions

- PP sync design, waiting on the user: drop the Reconcile card (duplicate-and-reduce)?
  `AS>PP0042` always equals Notion `42`? How a PP is created in Magento by hand? Magento-only PPs?
  Option names equal or mapped? PP429/PP601 stay blocked? Test on the QA Magento first? Approval to
  widen Magento writes (create records, remove rows, batch)?
- Notion API version update (`2022-06-28`), QA 3, separate task.
- Open PP findings: F4 (partial Apply recorded as Applied), F6 (Stop busy during Notion lookup),
  F7 (unreachable check), N3 (8-request cap on converted pages).
- CI attaching release assets; Magento/PP specialist; 17 npm vulnerabilities; stale Notion pages.

## Next actions

1. User: commit the team system (Command Center, with the user's yes).
2. User: Chrome test of the Updates section and PP 42 preview; then Reviewer pass and commit.
3. User: answer the PP sync questions; then the Command Center writes the sync plan (no code).
