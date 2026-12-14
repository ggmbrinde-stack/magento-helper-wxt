# BOG Studio: Handoff

Short verified state. Rules: [AGENTS.md](AGENTS.md). Commands and links:
[docs/REFERENCE.md](docs/REFERENCE.md). The map of roles and tools: [SKILLS.md](SKILLS.md).
Role handoffs: `coordination/handoffs/<role>.md` (ignored by Git). Older handoffs in `docs/shared/`
are history. Feature in progress, in full: `coordination/handoffs/feature-pp-batch.md`.

## Current state (2026-12-14)

- Branch `experimental`, HEAD `4050742` (= `origin/experimental`, nothing unpushed).
- `main` at `32323f3`; tag `0.2.2` (release 2026-12-04); `package.json` version `0.2.2`.
- Flags: `PP_COPY_ENABLED = true` (experimental only), `PP_WRITES_ENABLED = false`,
  `WRITES_ENABLED = false`. Test builds patch `PP_WRITES_ENABLED` to true; never committed.
- Pushed since 2026-12-07 (all CI green, checked): PP Migration list, Copy PP (single, batch,
  rescue), tidy PP Preview, Apply/Save lane hardening (`1a04061`), helper tab after reload
  (`b8972b9`), PP batch Run (`4050742`).
- **Uncommitted, 20 entries, two groups:**
  1. **PP batch "stable and fast" round** (13 modified): `src/audit/ppCatalog.ts`,
     `src/core/messages/ui.ts`, `src/dashboard/sections/ui/{PpRun.tsx,ppRunModel.ts}`,
     `src/entrypoints/background/{ppBatch,ppBatchPlan,ppCopy,ppFreshForm,ppList,ppRunLock}.ts`,
     `routers/ui.ts`, `tests/{ppBatch,ppCopy}.test.ts`. Reviewer accepted (incl. fixes). Waits for
     the live test on build r8, then the user's yes to commit via Release.
  2. **Updates section** (7, not ours): `package.json` (`test:updates`), `Dashboard.tsx`,
     `dashboard.css`, `Updates.tsx`, `updatesModel.ts`, `useUpdates.ts`, `tests/updates.test.ts`.
     Status as of 2026-12-07: waits for the user's Chrome test and a Reviewer pass. Never stage it
     with PP work.

## Verified

- 2026-12-10/11, Node 22.23.5, by the Command Center on this checkout: typecheck, test:pp-selection,
  pp-apply, pp-save, pp-preview, `npm test` (0 not ok), check:ui, check:notion, zip, all exit 0, for
  each committed round. CI `validate` green on `1a04061`, `b8972b9`, `4050742`.
- Stable round (group 1): QA 3 all exit 0 reported by Complex Coding 2026-12-12; Reviewer ran
  typecheck, lanes, features, notion, ui and `npm test` (781 pass, 0 fail), exit 0. Last nit
  (check-only stop): typecheck and test:pp-selection exit 0 (reported). Build r8 export: zip and
  typecheck exit 0 (Command Center).
- Live (REA, 2026-12-10): copy PP558 -> PP990 (record 977, set 1119), Remove 5, Add 3, two Saves;
  only 977 changed; PP429/PP601 refused on every path with `1a04061` (r6).

## Not verified

- The batch Run on live Magento (never run). The stable round live. Translations, price and other
  fields of added rows after a save. Shop sort order (PP990 has no products). Worker restart mid-Run.
- Updates section in Chrome.

## Decisions

- 2026-12-03 to 2026-12-04: as in AGENTS.md (branches, releases, PP Apply/Save exception).
- 2026-12-09: Copy PP approved and on in experimental. 2026-12-10: "Finish this copy" approved.
- 2026-12-10: batch = copy + remove + add + one Save per PP; one confirmation; stop and report on
  any failure from the copy step on; only the pre-check skips; never undo or delete; max 5 per Run.
- 2026-12-11: about 800 old PPs become about 400 new ones; merges only in Notion (future V3); the
  Run copies the first old code by order to the next free code from 1000; old PPs never touched;
  products later; only the user runs it, from experimental, stable-polished; no Magento DB backup
  (the tool's proof and run log are the safety record); the "Chrome Agent (BOG)" shortcut may get
  anti-throttling flags.

## Open decisions

- Notion write-back of the new code ("Migrado para PP1005"): needs its own plan.
- V3 database: not yet created; the Run must read it before the real migration.
- PP_COPY_ENABLED / PP batch for `main`: the user's separate yes at release.

## Next actions

1. User + REA: live batch test on 2 small v2 PPs with build r8 (user loads r8 and confirms each Run).
2. Complex Coding: fix live findings; then Release commits group 1 (user's yes).
3. Live test on 10 PPs, then raise `PP_BATCH_CAP` to 25 (user's yes); V3 reading when V3 exists.
