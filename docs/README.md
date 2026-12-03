# Docs — one folder per lane

The extension is three products in one build. A document lives in the folder of
the lane that owns the code it describes, so an agent working on the audit lane
never has to read a UI doc to find out what it may touch.

| Folder | Lane | Code it describes |
|---|---|---|
| [`ui/`](ui/) | Magento UI improvements | `src/page/**` (page features), `src/ui/**` (toolkit), `src/dashboard/**`, `src/entrypoints/**` |
| [`audit/`](audit/) | Audit | `src/audit/**` — resolver, image/text audits, Notion reads + the two writers |
| [`automation/`](automation/) | Automation | `src/automation/**` — batch pipeline, mirror tidy, model bridge |
| [`shared/`](shared/) | Cross-lane | `src/shared/**`, `src/core/messages/**`, plus analysis that spans all three |

## Index

**ui/**
- [PP-CUSTOM-OPTIONS-PAGE-REFERENCE.md](ui/PP-CUSTOM-OPTIONS-PAGE-REFERENCE.md) - observed PP page identity, fields, parent bindings, native save flow and integration limits.
- [PP-PREVIEW-PROGRESS-2026-11-18.md](ui/PP-PREVIEW-PROGRESS-2026-11-18.md) - PP Preview state: read, add, remove, order and save lanes, the page's dynamic-rows record list, the stored-order investigation and its open experiment, fixes, speed work, open risks and how to resume.
- [UI-TOOLKIT.md](ui/UI-TOOLKIT.md) — the token contract, delivery and primitives. Read before styling anything.
- [UI-MIGRATION-REMAINING.md](ui/UI-MIGRATION-REMAINING.md) — what is still on the old styling.

**audit/**
- [AUDIT-FULL-RUN.md](audit/AUDIT-FULL-RUN.md) — running a full audit pass.
- [AUDIT-SUMMARY.md](audit/AUDIT-SUMMARY.md) — what an audit produces.
- [RUN-AUDIT-OPTIMIZATION-SINGLE-SKU.md](audit/RUN-AUDIT-OPTIMIZATION-SINGLE-SKU.md) — single-SKU run.

**automation/**
- [RUN-AUDIT-OPTIMIZATION-BATCH-AUTO.md](automation/RUN-AUDIT-OPTIMIZATION-BATCH-AUTO.md) — the batch/auto pipeline.
- [RUN-AUDIT-OPTIMIZATION-VISION.md](automation/RUN-AUDIT-OPTIMIZATION-VISION.md) — the vision (model) stage.

**shared/**
- [HANDOFF.md](../HANDOFF.md) (repository root) - **current** project state; [REFERENCE.md](REFERENCE.md) - commands, Node 22, file map, Notion links, risks.
- [RELEASE-WORKFLOW.md](shared/RELEASE-WORKFLOW.md) - branches, validação, piloto Chrome em ZIP e recuperação.
- [AGENT-WORKFLOW.md](shared/AGENT-WORKFLOW.md) - historical Codex-era roles and briefs; current roles are in [AGENTS.md](../AGENTS.md).
- [AGENT-CHATS.md](shared/AGENT-CHATS.md) - historical Codex chat registry.
- [FOUR-PILLAR-MAP.md](shared/FOUR-PILLAR-MAP.md) - current business workflow map, boundaries, coverage and next analyses.
- [PROJECT-HANDOFF-2026-11-05.md](shared/PROJECT-HANDOFF-2026-11-05.md) - historical handoff (maintenance freeze, since lifted).
- [PROJECT-STATE-ANALYSIS-2026-10-27.md](shared/PROJECT-STATE-ANALYSIS-2026-10-27.md) — whole-project state.
- [PERFORMANCE-CODE-AUDIT.md](shared/PERFORMANCE-CODE-AUDIT.md) — cross-cutting performance review.
- [RUN-AUDIT-OPTIMIZATION-PLAN.md](shared/RUN-AUDIT-OPTIMIZATION-PLAN.md) — the plan spanning audit + automation.

## Rules

1. A doc that is only true for one lane does not belong in `shared/`.
2. `shared/` may describe all lanes; `ui/`, `audit/` and `automation/` may not
   describe each other's internals — link to the other lane's doc instead.
3. Code-level boundaries are enforced, not documented: `npm run check:lanes`
   (`scripts/check-lanes.mjs`). This folder follows the same split.
4. Dated documents and PP work logs are snapshots. Paths under `tmp/`,
   `coordination/` or `records/` that they mention were removed from the
   branch on 2026-12-03; get them from tag `archive/experimental-2026-12-03`.
   Removal does not make them private: they stay public in Git history.
