// The Run list: one row per ready PP, with what a Run would do to it. Read only. The background
// checks every row again before it changes anything.
import type { PpBatchPlan, PpListRecord } from '../../../core/messages';
import { ppListMatch, ppListSnapshot } from '../../../entrypoints/background/ppList';
import { ppCopyBatchPlan } from '../../../entrypoints/background/ppCopyPlan';
import { ppBatchRows, ppCopiedPlan, ppCopiedProblem } from '../../../entrypoints/background/ppBatchPlan';
import { ppTitleWithoutCode } from './ppPreviewModel';
import type { PpMigrationLoaded } from './ppMigrationLoad';

export interface PpRunRow {
  pageId: string;
  sourceCode: string;
  /** The new code, or '' when there is none yet. */
  targetCode: string;
  /** new: copy, then update. update: the copy exists, update only. done: nothing left. blocked: why not.
   *  unread: its Notion page is not read yet, so there is no plan. */
  status: 'new' | 'update' | 'done' | 'blocked' | 'unread';
  reason: string;
  plan: PpBatchPlan | null;
}

/** "keep 1, add 3, remove 5" */
export const ppRunCounts = (plan: Pick<PpBatchPlan, 'keep' | 'add' | 'remove'>): string =>
  `keep ${plan.keep.length}, add ${plan.add.length}, remove ${plan.remove.length}`;

export function ppRunRows(loaded: PpMigrationLoaded): { rows: PpRunRow[]; notReady: number } {
  const list = loaded.magentoList, records = list?.records ?? [], entries = list?.catalogue?.entries ?? null;
  const readAt = list?.readAt ?? Date.now();
  const rows: PpRunRow[] = [];
  let notReady = 0;
  for (const row of loaded.list.rows) {
    const detail = loaded.details.get(row.pageId);
    const source = row.magento.record;
    if (row.state === 'unread' && row.magento.status === 'one' && list) {
      rows.push({ pageId: row.pageId, sourceCode: row.code, targetCode: '', status: 'unread', reason: '', plan: null });
      continue;
    }
    if (row.state !== 'ready' || row.magento.status !== 'one' || !source || !detail?.newLines || !list || !entries) { notReady++; continue; }
    const out = (status: PpRunRow['status'], reason: string, targetCode = '', plan: PpBatchPlan | null = null): void =>
      void rows.push({ pageId: row.pageId, sourceCode: row.code, targetCode, status, reason, plan });
    const page = { pageId: row.pageId, code: row.code, name: row.name };
    // The page's edit time when its body was read: the Run then checks only that it has not moved.
    const editedAt = loaded.index.find(item => item.pageId === row.pageId)?.lastEditedAt;
    const base = { pageId: row.pageId, name: row.name, newLines: detail.newLines, pendencias: detail.pendencias ?? [],
      ...(editedAt ? { lastEditedAt: editedAt } : {}), ...(detail.checkedAt ? { bodyReadAt: detail.checkedAt } : {}) };
    const snap = (record: PpListRecord) => ppListSnapshot(record, entries, readAt);
    if (row.unfinished?.length) { out('blocked', `A stopped copy left set PP${row.unfinished.join(', PP')} with no record. See Details > Copy PPs.`); continue; }
    if (row.copiedTo.length > 1) { out('blocked', `Copied more than once (PP${row.copiedTo.join(', PP')}). Check it by hand.`); continue; }
    if (row.copiedTo.length === 1) {
      const target = row.copiedTo[0]!, match = ppListMatch(records, target);
      if (match.status !== 'one') { out('blocked', `PP${target} has ${match.records.length} Magento records.`, target); continue; }
      const copyRecord = match.records[0]!, copyForm = snap(copyRecord);
      const rest = ppBatchRows(page, detail.newLines, copyForm);
      if (rest.problem) { out('blocked', rest.problem, target); continue; }
      const copy = ppCopiedPlan(source, copyRecord, row.code);
      if (!rest.add.length && !rest.remove.length) {
        // Already done: it may be ticked to check it again (proof only, nothing written), with the plan the earlier Run had.
        const was = ppBatchRows(page, detail.newLines, snap(source));
        const check = was.problem || ppCopiedProblem(records, copy, copyRecord.entityId, snap(source), copyForm, 'any') ? null
          : { copy, copied: { recordId: copyRecord.entityId }, checkOnly: true as const, ...base, keep: was.keep, add: was.add, remove: was.remove };
        out('done', `PP${target} already has the New options.`, target, check);
        continue;
      }
      const problem = ppCopiedProblem(records, copy, copyRecord.entityId, snap(source), copyForm);
      if (problem) { out('blocked', problem, target); continue; }
      out('update', `Record ${copyRecord.entityId} still has the old options.`, target,
        { copy, copied: { recordId: copyRecord.entityId }, ...base, keep: rest.keep, add: rest.add, remove: rest.remove });
      continue;
    }
    if (!row.suggested) { out('blocked', 'No free new code.'); continue; }
    const checked = ppCopyBatchPlan(list, [{ sourceCode: row.code, targetCode: row.suggested, title: ppTitleWithoutCode(row.name, row.code).trim() }],
      list.catalogue?.copySets ?? null);
    if (!checked.plans) { out('blocked', (checked.problems[0] ?? []).join(' ') || 'The copy check failed.', row.suggested); continue; }
    const rest = ppBatchRows(page, detail.newLines, snap(source));
    if (rest.problem) { out('blocked', rest.problem, row.suggested); continue; }
    out('new', '', row.suggested, { copy: checked.plans[0]!, ...base, keep: rest.keep, add: rest.add, remove: rest.remove });
  }
  return { rows, notReady };
}
