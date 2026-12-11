// Run: PP by PP, copy to the new code (or use the copy an earlier Run left), remove and add rows on
// the copy's form, then one Save and its read-back. One confirmation covers the whole list. Each PP is
// checked again on fresh Notion and Magento reads before anything is changed; a PP that fails that
// check is skipped (nothing written) and the Run goes on. Any failure once a PP has started writing
// (copy, update or Save) stops the Run and says what is left in Magento (user decision 2026-12-10).
// Nothing is ever undone or deleted; a copy left with its old options takes an "update only" Run.
// Behind PP_WRITES_ENABLED and PP_COPY_ENABLED: with either off, nothing starts.
import type { CopyPpResponse, PpBatchPlan, PpBatchResponse, PpBatchRow, PpCopyPlan, PpFreshFormState, PpListResponse } from '../../core/messages';
import type { PpMigrationDetail } from '../../shared/ppCatalog';
import { PP_COPY_ENABLED, PP_WRITES_ENABLED } from '../../shared/flags';
import { loadPpMigrationDetail, loadPpReviewState, type PpReviewState } from '../../audit';
import { ppPendencias, PP_MIGRATION_READY_STATUS } from '../../dashboard/sections/ui/ppMigrationModel';
import { PROTECTED_PP_CODE_LIST, PROTECTED_PP_ENTITY_IDS, ppBusinessCode } from '../../page/features/pp-scan/protected';
import { readPpList, ppListSnapshot } from './ppList';
import { setPpRunLock } from './ppRunLock';
import { ppCopyBatchPlan, ppCopySamePlan } from './ppCopyPlan';
import { openPpEditHelper, ppCopyBatchStatus, runPpCopy } from './ppCopy';
import { discardHelperForm, helperState, savePpForm, updatePpCopyForm, PP_FORM_NOT_LOADED } from './ppFreshForm';
import { PP_BATCH_CAP, PP_BATCH_OFF_REASON, ppBatchCapReason, ppBatchDone, ppBatchRows, ppCopiedProblem, ppSameBatchRows } from './ppBatchPlan';

/** What the Run calls; tests replace them, the extension uses the real lanes. */
export interface PpBatchDeps {
  list: () => Promise<PpListResponse>;
  review: (code: string) => Promise<PpReviewState>;
  detail: (pageId: string) => Promise<PpMigrationDetail>;
  helper: (owner: number | undefined) => Promise<PpFreshFormState>;
  copyRunning: () => boolean;
  copy: (requestId: string, plan: PpCopyPlan, confirm: true, owner?: number) => Promise<CopyPpResponse>;
  open: typeof openPpEditHelper;
  update: typeof updatePpCopyForm;
  save: typeof savePpForm;
  discard: typeof discardHelperForm;
}
const LANES: PpBatchDeps = {
  list: () => readPpList(true), review: loadPpReviewState, detail: loadPpMigrationDetail, helper: helperState,
  copyRunning: () => ppCopyBatchStatus().status === 'running', copy: runPpCopy, open: openPpEditHelper,
  update: updatePpCopyForm, save: savePpForm, discard: discardHelperForm,
};

let batch: PpBatchResponse | null = null;
let job: Promise<void> = Promise.resolve();
let stopAsked = false;
const copyOf = (value: PpBatchResponse): PpBatchResponse => JSON.parse(JSON.stringify(value)) as PpBatchResponse;

/** The current or last Run, for the dashboard's progress reads. */
export function ppBatchStatus(): PpBatchResponse {
  return batch ? copyOf(batch) : { source: 'pp-batch', requestId: '', status: 'none', reason: 'No Run since the extension started.', rows: [] };
}
/** Test only: resolves when the running Run has finished. */
export const ppBatchSettled = (): Promise<void> => job;

/** Stop once the PP being run has finished; the PPs after it are not started. */
export function stopPpBatch(requestId: unknown): PpBatchResponse {
  if (batch?.status === 'running' && batch.requestId === requestId) {
    stopAsked = true;
    batch.reason = 'Stopping after the PP that is running now.';
  }
  return ppBatchStatus();
}

const rowsOk = (value: unknown): boolean => Array.isArray(value) && value.every(row => !!row && typeof row === 'object' &&
  ['face', 'magentoFace', 'technique', 'catalogueId'].every(key => typeof (row as Record<string, unknown>)[key] === 'string') &&
  /^[1-9]\d{0,15}$/.test((row as { catalogueId: string }).catalogueId));
function isPlan(value: unknown): value is PpBatchPlan {
  if (!value || typeof value !== 'object') return false;
  const plan = value as Record<string, unknown>, copy = plan.copy as Record<string, unknown> | undefined;
  return !!copy && ['sourceCode', 'targetCode', 'sourceRecordId', 'sourceLabel', 'sourceTitle', 'baseSetId', 'setName', 'optionTitle', 'title']
    .every(key => typeof copy[key] === 'string') &&
    typeof plan.pageId === 'string' && typeof plan.name === 'string' &&
    Array.isArray(plan.newLines) && plan.newLines.every(line => typeof line === 'string') &&
    Array.isArray(plan.pendencias) && plan.pendencias.every(line => typeof line === 'string') &&
    rowsOk(plan.keep) && rowsOk(plan.add) && rowsOk(plan.remove) &&
    (plan.copied === undefined || /^[1-9]\d{0,15}$/.test(String((plan.copied as { recordId?: unknown })?.recordId)));
}

/** The gates, then the Run in the background. Answers at once; the dashboard reads the progress. */
export async function runPpBatch(requestId: unknown, plans: unknown, confirm: unknown, owner?: number,
  enabled: { writes: boolean; copy: boolean } = { writes: PP_WRITES_ENABLED, copy: PP_COPY_ENABLED }, deps: PpBatchDeps = LANES): Promise<PpBatchResponse> {
  const id = typeof requestId === 'string' ? requestId.slice(0, 80) : '';
  const out = (status: PpBatchResponse['status'], reason: string): PpBatchResponse => ({ source: 'pp-batch', requestId: id, status, reason, rows: [] });
  if (!enabled.writes || !enabled.copy) return out('off', PP_BATCH_OFF_REASON);
  if (confirm !== true) return out('refused', 'The Run needs your confirmation of the whole list. Nothing was changed.');
  if (!/^[a-z0-9-]{1,80}$/i.test(id)) return out('refused', 'The Run request is not valid. Nothing was changed.');
  if (!Array.isArray(plans) || !plans.length || !plans.every(isPlan)) return out('refused', 'The Run list is not complete. Check it again. Nothing was changed.');
  if (plans.length > PP_BATCH_CAP) return out('refused', ppBatchCapReason(plans.length));
  if (new Set(plans.map(plan => plan.copy.sourceCode)).size !== plans.length || new Set(plans.map(plan => plan.copy.targetCode)).size !== plans.length) {
    return out('refused', 'A PP or a new code is in the list twice. Nothing was changed.');
  }
  if (batch?.status === 'running') return out('refused', 'A Run is going on. Wait for it to finish. Nothing was changed.');
  if (deps.copyRunning()) return out('refused', 'A copy batch is running. Wait for it to finish. Nothing was changed.');
  let helper: PpFreshFormState;
  try { helper = await deps.helper(owner); } catch { helper = { status: 'cleanup-failed' }; }
  if (helper.status !== 'idle') {
    return out('refused', helper.status === 'unsaved-form'
      ? `Helper tab ${helper.keptTabId} still holds an unsaved form. Press Stop in Details to close it without saving, then run again. Nothing was changed.`
      : 'A helper tab is still open or busy. Close it in Details, then run again. Nothing was changed.');
  }
  stopAsked = false;
  batch = { source: 'pp-batch', requestId: id, status: 'running', reason: `Running 1 of ${plans.length}.`,
    rows: plans.map(plan => ({ sourceCode: plan.copy.sourceCode, targetCode: plan.copy.targetCode, state: 'ready', step: '', detail: '', left: '', created: {} })) };
  const current = batch;
  // The other PP write lanes refuse until the Run ends; the Run's own calls carry its id.
  setPpRunLock(id);
  job = runRows(current, plans, owner, enabled.writes, deps).catch(() => {
    current.status = 'stopped'; current.reason = 'The Run stopped with a script error. Check the rows in Magento.';
  }).finally(() => setPpRunLock(''));
  return copyOf(current);
}

type Outcome = 'next' | 'stop';

async function runRows(current: PpBatchResponse, plans: PpBatchPlan[], owner: number | undefined, writes: boolean, deps: PpBatchDeps): Promise<void> {
  for (const [i, plan] of plans.entries()) {
    if (stopAsked) return finish(current, i, 'you pressed Stop');
    const row = current.rows[i]!;
    row.state = 'running';
    current.reason = `Running ${i + 1} of ${plans.length}: PP${plan.copy.sourceCode} -> PP${plan.copy.targetCode}.`;
    let outcome: Outcome;
    try { outcome = await runOne(current.requestId, i, plan, row, owner, writes, deps); }
    catch {
      row.state = 'error'; row.detail = 'The Run stopped with a script error on this PP.';
      row.left = row.created.recordId ? `PP${plan.copy.targetCode} may exist (record ${row.created.recordId}). Check it in Magento.` : 'Check this PP in Magento.';
      outcome = 'stop';
    }
    if (outcome === 'stop') return finish(current, i + 1, `PP${plan.copy.sourceCode} failed at the ${row.step || 'check'} step`);
  }
  const count = (state: PpBatchRow['state']): number => current.rows.filter(row => row.state === state).length;
  current.status = 'done';
  current.reason = `Run finished: ${count('done')} done, ${count('skipped')} skipped, ${count('error')} with an error.`;
}

/** The rows from `from` on are not started. */
function finish(current: PpBatchResponse, from: number, why: string): void {
  for (const row of current.rows.slice(from)) {
    if (row.state !== 'ready') continue;
    row.state = 'skipped'; row.detail = `Not started: the Run stopped because ${why}.`; row.left = 'Nothing was changed for this PP.';
  }
  current.status = 'stopped';
  current.reason = `The Run stopped because ${why}.`;
}

async function runOne(requestId: string, i: number, plan: PpBatchPlan, row: PpBatchRow, owner: number | undefined,
  writes: boolean, deps: PpBatchDeps): Promise<Outcome> {
  const { copy } = plan, target = copy.targetCode, source = copy.sourceCode;
  const skip = (detail: string): Outcome => { row.state = 'skipped'; row.detail = detail; row.left = row.left || 'Nothing was changed for this PP.'; return 'next'; };
  // Something may be written from here on: every failure stops the Run.
  const error = (detail: string, left: string): Outcome => { row.state = 'error'; row.detail = detail; row.left = left; return 'stop'; };

  // 1. Fresh checks. Nothing is written before they all pass.
  row.step = 'check';
  const codes = [ppBusinessCode(source), ppBusinessCode(target)];
  if (codes.some(code => !code || PROTECTED_PP_CODE_LIST.includes(code)) ||
    [copy.sourceRecordId, plan.copied?.recordId].some(entity => entity && PROTECTED_PP_ENTITY_IDS.includes(entity))) {
    return skip('Refused: PP429 and PP601 are protected and never changed.');
  }
  const helper = await deps.helper(owner);
  if (helper.status !== 'idle') return skip('A helper tab still holds a form. Close it in Details first.');
  const review = await deps.review(source);
  if (review.status !== 'found' || review.pageId !== plan.pageId) return skip(review.reason || `The Notion page of PP${source} could not be found again.`);
  if (review.reviewStatus !== PP_MIGRATION_READY_STATUS) return skip(`The Notion page of PP${source} is no longer Validado (it is ${review.reviewStatus ?? 'empty'}).`);
  const detail = await deps.detail(plan.pageId);
  if (detail.status !== 'found' || detail.partial || !detail.newLines) return skip(`The Notion page of PP${source} could not be read completely.`);
  if (ppPendencias(detail.pendencias).state !== 'none') return skip(`The Notion page of PP${source} has open or unclear Pendências now.`);
  if (detail.newLines.join('\n') !== plan.newLines.join('\n') || (detail.pendencias ?? []).join('\n') !== plan.pendencias.join('\n')) {
    return skip(`The Notion page of PP${source} changed since you confirmed. Read the list again.`);
  }
  const list = await deps.list();
  const records = list.status === 'ok' ? list.records : undefined, labels = list.catalogue?.entries;
  if (!records || !labels) return skip('The Magento list and its technique names could not be read. Keep an admin tab open.');
  const readAt = list.readAt ?? Date.now();
  const sourceRecord = records.find(record => record.entityId === copy.sourceRecordId);
  if (!sourceRecord || sourceRecord.label !== copy.sourceLabel) return skip(`The Magento record of PP${source} is not as confirmed.`);
  const sourceForm = ppListSnapshot(sourceRecord, labels, readAt);
  const page = { pageId: plan.pageId, code: source, name: plan.name };
  let recordId: string;
  if (plan.copied) {
    recordId = plan.copied.recordId;
    const copyRecord = records.find(record => record.entityId === recordId);
    if (!copyRecord) return skip(`Record ${recordId} (PP${target}) is not in the Magento list.`);
    const copyForm = ppListSnapshot(copyRecord, labels, readAt);
    const problem = ppCopiedProblem(records, copy, recordId, sourceForm, copyForm);
    if (problem) return skip(problem);
    if (!ppSameBatchRows(ppBatchRows(page, plan.newLines, copyForm), plan)) return skip(`The options of PP${target} differ from what you confirmed. Read the list again.`);
    row.created = { recordId };
  } else {
    const again = ppCopyBatchPlan(list, [{ sourceCode: source, targetCode: target, title: copy.title }], list.catalogue?.copySets ?? null);
    if (!again.plans) return skip((again.problems[0] ?? []).join(' ') || 'The copy check failed.');
    if (!ppCopySamePlan(again.plans[0]!, copy)) return skip('The Magento list changed since you confirmed. Read the list again.');
    if (!ppSameBatchRows(ppBatchRows(page, plan.newLines, sourceForm), plan)) return skip(`The options of PP${source} changed since you confirmed. Read the list again.`);

    // 2. Copy, the unchanged single copy with its own checks.
    row.step = 'copy';
    const result = await deps.copy(`${requestId}-${i + 1}`, copy, true, owner);
    row.created = result.created ?? {};
    if (result.rescue) row.rescue = result.rescue;
    if (result.shopWarning) row.shopWarning = result.shopWarning;
    if (result.rescue || result.shopWarning) {
      return error(`The copy stopped half-way: ${result.reason}`, result.rescue
        ? `Record ${result.rescue.recordId} is a copy still on the source set. Finish it with "Finish this copy" in Details > Copy PPs.`
        : result.shopWarning ?? 'A copy may be on the source set. Check the Options Grid.');
    }
    if (result.status !== 'done' || !result.created.recordId) {
      return error(result.reason, result.created.setId
        ? `Set ${result.created.setId} was made${result.created.recordId ? ` and record ${result.created.recordId}` : ', with no record'}. Check it in Magento.`
        : result.status === 'refused' ? 'Nothing was made: the copy refused before writing.' : 'Check the Options Grid: the copy may not be complete.');
    }
    recordId = result.created.recordId;
  }
  const notUpdated = `PP${target} exists (record ${recordId}) with the old options. Read the list again: it shows as "update only: PP${target} already exists".`;
  if (!plan.add.length && !plan.remove.length) {
    row.state = 'done'; row.detail = 'Copied. The options already match the New table, so nothing else was needed.';
    row.left = `PP${target} is record ${recordId}.`;
    return 'next';
  }

  // 3. Update the copy: remove, add, and check the form holds exactly the plan.
  row.step = 'update';
  const opened = await deps.open(list.host ?? '', recordId, copy.setName, owner);
  if (opened.tabId === undefined) return error(opened.reason, notUpdated);
  const tabId = opened.tabId;
  const updated = await deps.update(`${requestId}-${i + 1}-update`, tabId, recordId, source, plan.add, plan.remove, (form, after) => {
    const rows = ppBatchRows(page, plan.newLines, form);
    if (rows.problem) return rows.problem;
    if (after) return ppBatchDone(rows, plan) ? '' : 'The form does not hold exactly the planned options after the change.';
    return ppSameBatchRows(rows, plan) ? '' : `The form of PP${target} does not hold the options you confirmed.`;
  }, writes);
  if (!updated.ok) { await deps.discard(tabId, owner); return error(updated.reason, notUpdated); }

  // 4. One Save and its read-back.
  row.step = 'save';
  const saved = await deps.save(`${requestId}-${i + 1}-save`, recordId, tabId, plan.add, owner, 'append', { ppCode: source, confirm: true }, writes);
  if (saved.status === 'saved') {
    // Save's own read-back proves the added rows; the whole record must also be exactly the plan:
    // removed rows gone, kept rows still there, nothing else.
    if (!saved.snapshot || !ppBatchDone(ppBatchRows(page, plan.newLines, saved.snapshot), plan)) {
      return error(`Magento saved PP${target}, but the record read again is not exactly the planned options.`,
        `PP${target} (record ${recordId}) was saved; its options are not proven to be the New table. Check the record in Magento before anything else.`);
    }
    row.state = 'done'; row.detail = saved.reason;
    row.left = `PP${target} is record ${recordId} with the New options.`;
    return 'next';
  }
  // An unknown Save, or a failure after the press may have started, is left for a person to check.
  if (saved.status === 'unknown' || (saved.status === 'unavailable' && saved.reason !== PP_FORM_NOT_LOADED)) {
    return error(saved.reason, `PP${target} (record ${recordId}): the Save's outcome is not known. Check the record in Magento before anything else.`);
  }
  await deps.discard(tabId, owner);
  return error(saved.magentoMessage ? `${saved.reason} Magento said: ${saved.magentoMessage}` : saved.reason, notUpdated);
}
