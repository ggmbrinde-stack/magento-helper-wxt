// Run: PP by PP, copy to the new code (or use the copy an earlier Run left), remove and add rows on
// the copy's form, then one Save and its read-back. One confirmation covers the whole list. The Magento
// list is read once per Run; before each PP only its source record and its Notion page are checked
// again, and a PP that fails that check is skipped (nothing written). Any failure once a PP has started
// writing (copy, update or Save) stops the Run and says what is left in Magento (user decision 2026-12-10).
// Proof: the source record's fingerprint before and after each PP, the new record read again after its
// Save, and a final pass over every new PP. The Run state is saved after each step and every Run keeps
// a log (the only record of what it wrote). Nothing is ever undone or deleted; a copy left with its old
// options takes an "update only" Run. Behind PP_WRITES_ENABLED and PP_COPY_ENABLED.
import type { CopyPpResponse, PpBatchPlan, PpBatchResponse, PpBatchRow, PpCopyPlan, PpFreshFormState, PpListRecord, PpListResponse, PpRunLog } from '../../core/messages';
import type { PpMigrationDetail } from '../../shared/ppCatalog';
import { PP_COPY_ENABLED, PP_WRITES_ENABLED } from '../../shared/flags';
import { loadPpMigrationDetail, loadPpReviewState, type PpReviewState } from '../../audit';
import { ppPendencias, PP_MIGRATION_READY_STATUS } from '../../dashboard/sections/ui/ppMigrationModel';
import { PROTECTED_PP_CODE_LIST, PROTECTED_PP_ENTITY_IDS, ppBusinessCode } from '../../page/features/pp-scan/protected';
import { readPpList, readPpRecord, ppListSnapshot } from './ppList';
import { setPpRunLock, setPpRunWindow } from './ppRunLock';
import { ppCopyBatchPlan, ppCopySamePlan } from './ppCopyPlan';
import { openPpEditHelper, ppCopyBatchStatus, runPpCopy } from './ppCopy';
import { discardHelperForm, helperState, savePpForm, updatePpCopyForm, PP_FORM_NOT_LOADED, ppFormCatalogueReady } from './ppFreshForm';
import {
  PP_BATCH_CAP, PP_BATCH_OFF_REASON, PP_PROOF_LIMITS, PP_RUN_PAUSE_MS, ppBatchCapReason, ppBatchDone, ppBatchRows, ppCopiedProblem, ppProof, ppProvenText, ppRecordHash, ppSameBatchRows, ppShortDiff
} from './ppBatchPlan';

/** What the Run calls; tests replace them, the extension uses the real lanes. */
export interface PpBatchDeps {
  list: () => Promise<PpListResponse>;
  /** One record read again (the grid filtered on its id). */
  record: (entityId: string) => Promise<{ status: PpListResponse['status']; record?: PpListRecord; reason: string }>;
  review: (code: string) => Promise<PpReviewState>;
  detail: (pageId: string) => Promise<PpMigrationDetail>;
  helper: (owner: number | undefined) => Promise<PpFreshFormState>;
  copyRunning: () => boolean;
  copy: (requestId: string, plan: PpCopyPlan, confirm: true, owner?: number) => Promise<CopyPpResponse>;
  open: typeof openPpEditHelper;
  update: typeof updatePpCopyForm;
  save: typeof savePpForm;
  discard: typeof discardHelperForm;
  /** The Run's own window: opened once, brought to the front before each step, closed at the end. */
  window: { open: () => Promise<void>; front: () => Promise<void>; close: () => Promise<void> };
  /** Waits up to `ms` by the clock, ending early once `stopped()` is true; answers the time waited. */
  pause: (ms: number, stopped: () => boolean) => Promise<number>;
  /** The Run state (survives a worker restart) and the Run logs (kept for the last Runs). */
  store: { save: (state: PpBatchResponse) => Promise<void>; load: () => Promise<PpBatchResponse | null>;
    saveLog: (log: PpRunLog) => Promise<void>; logs: () => Promise<PpRunLog[]> };
}

const RUN_KEY = 'ppRunState', LOG_KEY = 'ppRunLogs', LOGS_KEPT = 5;
let runWindow: number | undefined;
/** A wait measured on the clock in short slices, so a slowed timer cannot stretch it and Stop ends it at once. */
export async function ppRunPause(ms: number, stopped: () => boolean): Promise<number> {
  const began = Date.now();
  for (const until = began + ms; !stopped() && Date.now() < until;) {
    await new Promise(resolve => setTimeout(resolve, Math.min(250, Math.max(0, until - Date.now()))));
  }
  return Date.now() - began;
}

/** The Run's own window, maximized (exported for its tests). */
export const PP_RUN_WINDOW: PpBatchDeps['window'] = {
  open: async () => {
    // Maximized and in front, so Chrome never slows the helper pages down (user request 15 Dec).
    try { const made = await chrome.windows.create({ url: 'about:blank', focused: true, state: 'maximized' }); runWindow = made?.id; setPpRunWindow(runWindow); } catch { runWindow = undefined; }
  },
  front: async () => { if (runWindow !== undefined) { try { await chrome.windows.update(runWindow, { state: 'maximized', focused: true }); } catch { runWindow = undefined; setPpRunWindow(undefined); } } },
  close: async () => {
    const id = runWindow; runWindow = undefined; setPpRunWindow(undefined);
    if (id === undefined) return;
    // Only a window that holds nothing but its own blank tab is closed.
    try { const tabs = await chrome.tabs.query({ windowId: id }); if (tabs.every(tab => !tab.url || tab.url === 'about:blank')) await chrome.windows.remove(id); } catch { /* already closed */ }
  },
};
const LANES: PpBatchDeps = {
  list: () => readPpList(true), record: entityId => readPpRecord(entityId), review: loadPpReviewState, detail: loadPpMigrationDetail, helper: helperState,
  copyRunning: () => ppCopyBatchStatus().status === 'running', copy: runPpCopy, open: openPpEditHelper,
  update: updatePpCopyForm, save: savePpForm, discard: discardHelperForm,
  window: PP_RUN_WINDOW, pause: ppRunPause,
  store: {
    save: async state => { try { await chrome.storage.session.set({ [RUN_KEY]: state }); } catch { /* the memory copy still serves this worker */ } },
    load: async () => { try { const value = (await chrome.storage.session.get(RUN_KEY))?.[RUN_KEY]; return value && typeof value === 'object' ? value as PpBatchResponse : null; } catch { return null; } },
    saveLog: async log => {
      try {
        const old = ((await chrome.storage.local.get(LOG_KEY))?.[LOG_KEY] as PpRunLog[] | undefined) ?? [];
        await chrome.storage.local.set({ [LOG_KEY]: [...old.filter(item => item.runId !== log.runId), log].slice(-LOGS_KEPT) });
      } catch { /* the Run goes on; the summary still shows the result */ }
    },
    logs: async () => { try { const value = (await chrome.storage.local.get(LOG_KEY))?.[LOG_KEY]; return Array.isArray(value) ? value as PpRunLog[] : []; } catch { return []; } },
  },
};

let batch: PpBatchResponse | null = null;
let log: PpRunLog | null = null;
let job: Promise<void> = Promise.resolve();
let stopAsked = false;
const copyOf = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** The current or last Run in this worker, for the dashboard's progress reads. */
export function ppBatchStatus(): PpBatchResponse {
  return batch ? copyOf(batch) : { source: 'pp-batch', requestId: '', status: 'none', reason: 'No Run since the extension started.', rows: [] };
}
/**
 * The same, after a worker restart: a Run saved as running was cut off. It becomes "interrupted", with
 * the PP and the step it was on and what may be left, so the next Run can carry on.
 */
export async function ppBatchStatusSaved(deps: PpBatchDeps = LANES): Promise<PpBatchResponse> {
  if (batch) return ppBatchStatus();
  const saved = await deps.store.load();
  if (!saved || !Array.isArray(saved.rows)) return ppBatchStatus();
  if (saved.status !== 'running') return saved;
  const cut = ppBatchInterrupted(saved);
  await deps.store.save(cut);
  const logs = await deps.store.logs(), old = logs.find(item => item.runId === cut.requestId);
  if (old) await deps.store.saveLog({ ...old, status: cut.status, reason: cut.reason, endedAt: cut.endedAt,
    pps: old.pps.map((pp, i) => ({ ...pp, ...cut.rows[i]!, sourceRecordId: pp.sourceRecordId, pageId: pp.pageId })) });
  return cut;
}

/** A Run cut off by a restart: what each row may have left in Magento. */
export function ppBatchInterrupted(saved: PpBatchResponse): PpBatchResponse {
  const cut = copyOf(saved);
  const at = cut.rows.find(row => row.state === 'running');
  for (const row of cut.rows) {
    if (row.state === 'running') {
      row.state = 'error'; row.detail = `Interrupted at the ${row.step || 'check'} step: the extension restarted.`;
      row.left = row.step === 'copy' ? `A copy of PP${row.sourceCode} may have been made. Read the list again: it shows as "update only" or as an unfinished copy.`
        : row.step === 'update' ? `PP${row.targetCode} exists with the old options. Its helper tab may still hold an unsaved form: press Stop in Details to close it.`
        : row.step === 'save' ? `PP${row.targetCode}: the Save's outcome is not known. Check the record in Magento before anything else.`
        : row.step === 'proof' ? `PP${row.targetCode} was saved; its proof did not finish. Read the list again: it shows as Done; tick it to check it again (no write).`
        : 'Nothing was changed for this PP.';
    } else if (row.state === 'ready') { row.state = 'skipped'; row.detail = 'Not started: the Run was interrupted.'; row.left = 'Nothing was changed for this PP.'; }
  }
  cut.status = 'interrupted'; cut.endedAt = Date.now();
  cut.reason = at ? `Interrupted at PP${at.sourceCode} -> PP${at.targetCode}, step ${at.step || 'check'} (the extension restarted). Read the list again and Run: the PPs left are ticked.`
    : 'Interrupted: the extension restarted. Read the list again and Run: the PPs left are ticked.';
  return cut;
}

/** The kept Run logs, newest last. */
export const ppRunLogs = (deps: PpBatchDeps = LANES): Promise<PpRunLog[]> => deps.store.logs();

/** Test only: resolves when the running Run has finished; forgets the worker's memory like a restart. */
export const ppBatchSettled = (): Promise<void> => job;
export const ppBatchForgetForTest = (): void => { batch = null; log = null; };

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
    (plan.copied === undefined || /^[1-9]\d{0,15}$/.test(String((plan.copied as { recordId?: unknown })?.recordId))) &&
    (plan.lastEditedAt === undefined || (typeof plan.lastEditedAt === 'string' && plan.lastEditedAt.length <= 40)) &&
    (plan.bodyReadAt === undefined || (typeof plan.bodyReadAt === 'string' && plan.bodyReadAt.length <= 40)) &&
    (plan.checkOnly === undefined || (plan.checkOnly === true && plan.copied !== undefined));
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
  const startedAt = Date.now();
  batch = { source: 'pp-batch', requestId: id, status: 'running', reason: `Running 1 of ${plans.length}.`, startedAt,
    rows: plans.map(plan => ({ sourceCode: plan.copy.sourceCode, targetCode: plan.copy.targetCode, state: 'ready', step: '', detail: '', left: '', created: {} })) };
  log = { runId: id, host: '', startedAt, status: 'running', reason: batch.reason, limits: PP_PROOF_LIMITS,
    pps: plans.map((plan, i) => ({ ...batch!.rows[i]!, sourceRecordId: plan.copy.sourceRecordId, pageId: plan.pageId })) };
  const current = batch, record = log;
  // The other PP write lanes refuse until the Run ends; the Run's own calls carry its id.
  setPpRunLock(id);
  await deps.store.save(current);
  job = runRows(current, record, plans, owner, enabled.writes, deps).catch(() => {
    current.status = 'stopped'; current.reason = 'The Run stopped with a script error. Check the rows in Magento.';
  }).finally(async () => {
    setPpRunLock('');
    current.endedAt = Date.now();
    await persist(current, record, deps);
    await deps.window.close();
  });
  return copyOf(current);
}

type Outcome = 'next' | 'stop' | 'signed-out';
const SIGNED_OUT = 'Magento signed you out. Sign in to Magento, then Read list and Run again: the PPs left are ticked';

/** The Run state and its log, saved after every step. */
async function persist(current: PpBatchResponse, record: PpRunLog, deps: PpBatchDeps): Promise<void> {
  record.status = current.status; record.reason = current.reason; record.endedAt = current.endedAt;
  // In place: runOne holds the entry and adds the source proof to it.
  record.pps.forEach((pp, i) => Object.assign(pp, copyOf(current.rows[i]!)));
  await deps.store.save(current);
  await deps.store.saveLog(record);
}

async function runRows(current: PpBatchResponse, record: PpRunLog, plans: PpBatchPlan[], owner: number | undefined, writes: boolean, deps: PpBatchDeps): Promise<void> {
  await deps.window.open();
  // The Magento list, once per Run: the copy plans and the update-only checks start from it.
  const list = await deps.list();
  record.host = list.host ?? '';
  if (list.status === 'signed-out') { finish(current, 0, SIGNED_OUT); return; }
  if (list.status !== 'ok' || !list.records || !list.catalogue?.entries) {
    finish(current, 0, 'the Magento list and its technique names could not be read. Keep a Magento admin tab open'); return;
  }
  for (const [i, plan] of plans.entries()) {
    if (stopAsked) { finish(current, i, 'you pressed Stop'); break; }
    const row = current.rows[i]!;
    row.state = 'running';
    current.reason = `Running ${i + 1} of ${plans.length}: PP${plan.copy.sourceCode} -> PP${plan.copy.targetCode}.`;
    let outcome: Outcome;
    try { outcome = await runOne(current, record, i, plan, list, owner, writes, deps); }
    catch {
      row.state = 'error'; row.detail = 'The Run stopped with a script error on this PP.';
      row.left = row.created.recordId ? `PP${plan.copy.targetCode} may exist (record ${row.created.recordId}). Check it in Magento.` : 'Check this PP in Magento.';
      outcome = 'stop';
    }
    await persist(current, record, deps);
    if (outcome === 'signed-out') { row.state = 'ready'; finish(current, i, SIGNED_OUT); break; }
    if (outcome === 'stop') { finish(current, i + 1, `PP${plan.copy.sourceCode} failed at the ${row.step || 'check'} step`); break; }
    // Between two PPs (never after the last), a pause spreads the load on the server; Stop ends it at once.
    const next = plans[i + 1];
    if (next && !stopAsked) {
      current.reason = `Pausing ${PP_RUN_PAUSE_MS / 1000} s before PP${next.copy.sourceCode} to spare the server.`;
      await persist(current, record, deps);
      record.pps[i + 1]!.pausedBeforeMs = await deps.pause(PP_RUN_PAUSE_MS, () => stopAsked);
    }
  }
  await finalPass(current, record, plans, deps);
  if (current.status === 'running') {
    const count = (state: PpBatchRow['state']): number => current.rows.filter(row => row.state === state).length;
    current.status = 'done';
    current.reason = `Run finished: ${count('done')} done, ${count('skipped')} skipped, ${count('error')} with an error.${record.finalPass ? ` ${record.finalPass.reason}` : ''}`;
  }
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

/**
 * After the Run: one fresh list read, then every new PP checked again against Notion New and its
 * source. The result goes into the row and the log; it never changes anything.
 */
async function finalPass(current: PpBatchResponse, record: PpRunLog, plans: PpBatchPlan[], deps: PpBatchDeps): Promise<void> {
  const done = current.rows.map((row, i) => ({ row, i })).filter(({ row }) => row.state === 'done' && row.created.recordId);
  if (!done.length) return;
  const list = await deps.list();
  const labels = list.catalogue?.entries ?? null;
  if (list.status !== 'ok' || !list.records) {
    record.finalPass = { at: Date.now(), checked: 0, ok: 0, reason: `Final check not run: ${list.reason}` };
    return;
  }
  let ok = 0, unchecked = 0;
  for (const { row, i } of done) {
    const plan = plans[i]!, saved = list.records.find(item => item.entityId === row.created.recordId);
    const source = record.pps[i]!.sourceRecord as PpListRecord | undefined;
    const proof = !saved || !source ? { ok: false, problems: [saved ? 'The source record was not kept in the log.' : `Record ${row.created.recordId} is not in the Magento list.`] }
      : ppProof({ pageId: plan.pageId, code: plan.copy.sourceCode, name: plan.name }, plan.newLines, plan,
        ppListSnapshot(source, labels, list.readAt ?? Date.now()), ppListSnapshot(saved, labels, list.readAt ?? Date.now()));
    row.proof = { ...row.proof, final: proof };
    if (proof.ok) ok++;
    unchecked += 'notChecked' in proof ? proof.notChecked?.length ?? 0 : 0;
  }
  record.finalPass = { at: Date.now(), checked: done.length, ok,
    reason: ok === done.length ? `Final check: all ${ok} new PP(s) match Notion New${unchecked ? ` (${unchecked} values not checked: see the log)` : ''}.`
      : `Final check: ${done.length - ok} of ${done.length} new PP(s) do NOT match. See the log.` };
}

async function runOne(current: PpBatchResponse, record: PpRunLog, i: number, plan: PpBatchPlan, list: PpListResponse, owner: number | undefined,
  writes: boolean, deps: PpBatchDeps): Promise<Outcome> {
  const requestId = current.requestId, row = current.rows[i]!, entry = record.pps[i]!;
  const { copy } = plan, target = copy.targetCode, source = copy.sourceCode;
  const skip = (detail: string): Outcome => { row.state = 'skipped'; row.detail = detail; row.left = row.left || 'Nothing was changed for this PP.'; return 'next'; };
  // Something may be written from here on: every failure stops the Run.
  // A check-only PP writes nothing, so its failure is reported and the Run goes on.
  // Each step: its time is kept, the state is saved, and the Run's window comes to the front.
  let at = Date.now();
  // A step that fails keeps its time too, so a slow failure shows in the log.
  const error = (detail: string, left: string): Outcome => {
    if (row.step) row.timings = { ...row.timings, [row.step]: Date.now() - at };
    row.state = 'error'; row.detail = detail; row.left = left; return plan.checkOnly ? 'next' : 'stop';
  };
  const step = async (next: PpBatchRow['step']): Promise<void> => {
    if (row.step) row.timings = { ...row.timings, [row.step]: Date.now() - at };
    at = Date.now(); row.step = next;
    await persist(current, record, deps);
    if (next !== 'proof') await deps.window.front();
  };
  const labels = list.catalogue!.entries!, readAt = list.readAt ?? Date.now();

  // 1. Fresh checks. Nothing is written before they all pass.
  await step('check');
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
  // Notion rounds last_edited_time down to the minute: an edit in the minute of the body read keeps the same
  // time. So the edit time alone is trusted only when the body was read 2 minutes or more after it.
  if (plan.lastEditedAt && review.lastEditedAt !== plan.lastEditedAt) return skip(`The Notion page of PP${source} was edited after you read the list. Read the list again.`);
  const gap = Date.parse(plan.bodyReadAt ?? '') - Date.parse(plan.lastEditedAt ?? '');
  if (!plan.lastEditedAt || !(gap >= 120_000)) {
    const detail = await deps.detail(plan.pageId);
    if (detail.status !== 'found' || detail.partial || !detail.newLines) return skip(`The Notion page of PP${source} could not be read completely.`);
    if (ppPendencias(detail.pendencias).state !== 'none') return skip(`The Notion page of PP${source} has open or unclear Pendências now.`);
    if (detail.newLines.join('\n') !== plan.newLines.join('\n') || (detail.pendencias ?? []).join('\n') !== plan.pendencias.join('\n')) {
      return skip(`The Notion page of PP${source} changed since you confirmed. Read the list again.`);
    }
  }
  // The source record alone, read again; its fingerprint and full copy go into the log.
  const fresh = await deps.record(copy.sourceRecordId);
  if (fresh.status === 'signed-out') return 'signed-out';
  const sourceRecord = fresh.record;
  if (!sourceRecord || sourceRecord.label !== copy.sourceLabel) return skip(fresh.reason || `The Magento record of PP${source} is not as confirmed.`);
  entry.sourceRecord = copyOf(sourceRecord);
  entry.sourceHash = await ppRecordHash(sourceRecord);
  const records = list.records!.map(item => item.entityId === sourceRecord.entityId ? sourceRecord : item);
  const sourceForm = ppListSnapshot(sourceRecord, labels, readAt);
  const page = { pageId: plan.pageId, code: source, name: plan.name };
  let recordId: string;
  if (plan.copied) {
    recordId = plan.copied.recordId;
    // A fresh full list: the copy and every other record on its set as they are now, not at the start of the Run.
    const now = await deps.list();
    if (now.status === 'signed-out') return 'signed-out';
    const copyRecord = now.status === 'ok' ? now.records?.find(item => item.entityId === recordId) : undefined;
    if (now.status !== 'ok' || !now.records) return skip(`The Magento list could not be read again: ${now.reason}`);
    if (!copyRecord) return skip(`Record ${recordId} (PP${target}) is not in the Magento list.`);
    const fresher = now.records.map(item => item.entityId === sourceRecord.entityId ? sourceRecord : item);
    const copyForm = ppListSnapshot(copyRecord, labels, readAt);
    const problem = ppCopiedProblem(fresher, copy, recordId, sourceForm, copyForm, plan.checkOnly ? 'any' : 'source');
    if (problem) return skip(problem);
    // Check only: the plan is the source against New (what the earlier Run did); the copy must hold exactly its result.
    if (plan.checkOnly ? !ppSameBatchRows(ppBatchRows(page, plan.newLines, sourceForm), plan) || !ppBatchDone(ppBatchRows(page, plan.newLines, copyForm), plan)
      : !ppSameBatchRows(ppBatchRows(page, plan.newLines, copyForm), plan)) return skip(`The options of PP${target} differ from what you confirmed. Read the list again.`);
    row.created = { recordId };
  } else {
    const again = ppCopyBatchPlan({ ...list, records }, [{ sourceCode: source, targetCode: target, title: copy.title }], list.catalogue?.copySets ?? null);
    if (!again.plans) return skip((again.problems[0] ?? []).join(' ') || 'The copy check failed.');
    if (!ppCopySamePlan(again.plans[0]!, copy)) return skip('The Magento list changed since you confirmed. Read the list again.');
    if (!ppSameBatchRows(ppBatchRows(page, plan.newLines, sourceForm), plan)) return skip(`The options of PP${source} changed since you confirmed. Read the list again.`);

    // 2. Copy, the unchanged single copy with its own checks on a fresh list.
    await step('copy');
    const result = await deps.copy(`${requestId}-${i + 1}`, copy, true, owner);
    row.created = result.created ?? {};
    // Its own pre-check refused with nothing made (the new code was taken meanwhile, for example): nothing written.
    if (result.status === 'refused' && !row.created.setId && !row.created.recordId && result.steps?.find(item => item.step === 'check')?.state === 'failed') {
      return skip(`The copy's own check refused: ${result.reason}`);
    }
    if (result.rescue) row.rescue = result.rescue;
    if (result.shopWarning) row.shopWarning = result.shopWarning;
    if (result.rescue || result.shopWarning) {
      return error(`The copy stopped half-way: ${result.reason}`, result.rescue
        ? `Record ${result.rescue.recordId} is a copy still on the source set. Finish it with "Finish this copy" in Details > Copy PPs.`
        : result.shopWarning ?? 'A copy may be on the source set. Check the Options Grid.');
    }
    if (result.status !== 'done' || !result.created.recordId) {
      const failed = (result.readBack ?? []).filter(check => !check.pass);
      if (failed.length) entry.readBack = failed.map(check => ({ field: check.field, ...ppShortDiff(check.expected, check.actual) }));
      return error(result.reason, result.created.setId
        ? `Set ${result.created.setId} was made${result.created.recordId ? ` and record ${result.created.recordId}` : ', with no record'}. Check it in Magento.`
        : result.status === 'refused' ? 'Nothing was made: the copy refused before writing.' : 'Check the Options Grid: the copy may not be complete.');
    }
    recordId = result.created.recordId;
  }
  const notUpdated = `PP${target} exists (record ${recordId}) with the old options. Read the list again: it shows as "update only: PP${target} already exists".`;

  if (!plan.checkOnly && (plan.add.length || plan.remove.length)) {
    // 3. Update the copy: remove, add, and check the form holds exactly the plan.
    await step('update');
    const opened = await deps.open(list.host ?? '', recordId, copy.setName, owner);
    if (opened.tabId === undefined) return error(opened.reason, notUpdated);
    const tabId = opened.tabId;
    const updated = await deps.update(`${requestId}-${i + 1}-update`, tabId, recordId, source, plan.add, plan.remove, (form, after) => {
      const rows = ppBatchRows(page, plan.newLines, form);
      if (rows.problem) return rows.problem;
      if (after) return ppBatchDone(rows, plan) ? '' : 'The form does not hold exactly the planned options after the change.';
      return ppSameBatchRows(rows, plan) ? '' : `The form of PP${target} does not hold the options you confirmed.`;
    }, writes);
    // Every planned removal with its grid row, times and proof goes into the log, done or not.
    if (updated.removal) entry.removal = updated.removal;
    if (updated.addition) entry.addition = updated.addition;
    if (updated.page) entry.pageState = { ...entry.pageState, update: updated.page };
    if (!updated.ok) { await deps.discard(tabId, owner); return error(updated.reason, notUpdated); }

    // 4. One Save and its read-back.
    await step('save');
    // The form read right before the press must still be exactly the plan, or Save is not pressed.
    const saved = await deps.save(`${requestId}-${i + 1}-save`, recordId, tabId, plan.add, owner, 'append', { ppCode: source, confirm: true,
      check: form => { const rows = ppBatchRows(page, plan.newLines, form);
        return rows.problem || (ppBatchDone(rows, plan) ? '' : 'The form does not hold exactly the planned options right before Save.'); } }, writes);
    if (saved.visibility) entry.pageState = { ...entry.pageState, save: { visibility: saved.visibility } };
    if (saved.status !== 'saved') {
      // An unknown Save, or a failure after the press may have started, is left for a person to check.
      if (saved.status === 'unknown' || (saved.status === 'unavailable' && saved.reason !== PP_FORM_NOT_LOADED)) {
        return error(saved.reason, `PP${target} (record ${recordId}): the Save's outcome is not known. Check the record in Magento before anything else.`);
      }
      await deps.discard(tabId, owner);
      return error(saved.magentoMessage ? `${saved.reason} Magento said: ${saved.magentoMessage}` : saved.reason, notUpdated);
    }
    // Save's own read-back proves the added rows; the whole form must also be exactly the plan. Without
    // Magento's technique list the form cannot be compared: that is "not proven", never a mismatch.
    const unprovenSave = `PP${target} (record ${recordId}) was saved; its options are not proven to be the New table. Check the record in Magento before anything else.`;
    if (!saved.snapshot) return error(`Magento saved PP${target}, but the record could not be read again, so its options could not be proven.`, unprovenSave);
    if (!ppFormCatalogueReady(saved.snapshot)) {
      return error(`Magento saved PP${target}, but the record read again did not show Magento's technique list, so its options could not be proven.`, unprovenSave);
    }
    if (!ppBatchDone(ppBatchRows(page, plan.newLines, saved.snapshot), plan)) {
      return error(`Magento saved PP${target}, but the record read again is not exactly the planned options.`, unprovenSave);
    }
  }

  // 5. Proof: the new record as the grid lists it now, and the source unchanged.
  await step('proof');
  const unproven = plan.checkOnly ? `PP${target} (record ${recordId}): the check found a problem. Nothing was written in this Run. Check the record in Magento.`
    : `PP${target} (record ${recordId}) was saved; its options are not proven to be the New table. Check the record in Magento before anything else.`;
  const now = await deps.record(recordId);
  if (!now.record) return error(`PP${target} could not be read again for its proof: ${now.reason}`, unproven);
  const proof = ppProof(page, plan.newLines, plan, sourceForm, ppListSnapshot(now.record, labels, Date.now()));
  row.proof = { ...row.proof, afterSave: proof };
  if (!proof.ok) return error(`PP${target} does not match: ${proof.problems.join(' ')}`, unproven);
  const after = await deps.record(copy.sourceRecordId);
  entry.sourceAfterHash = after.record ? await ppRecordHash(after.record) : undefined;
  row.proof.source = !after.record ? 'unread' : entry.sourceAfterHash === entry.sourceHash ? 'same' : 'changed';
  if (row.proof.source !== 'same') {
    // Something unexpected: the source must never change. The Run stops, check only included (user decision 2026-12-12).
    error(row.proof.source === 'changed' ? `PP${source}'s own record changed during the Run. It must never change.` : `PP${source} could not be read again to prove it did not change.`,
      `PP${target} (record ${recordId}) has the New options. Check PP${source} (record ${copy.sourceRecordId}) in Magento against the source copy in the log.`);
    return 'stop';
  }
  row.timings = { ...row.timings, proof: Date.now() - at };
  row.state = 'done';
  row.detail = plan.checkOnly ? `Already had the New options: checked, ${ppProvenText(proof)}. Nothing was written.`
    : plan.add.length || plan.remove.length ? `Saved, read back and ${ppProvenText(proof)}.` : 'Copied. The options already match the New table, so nothing else was needed.';
  row.left = `PP${target} is record ${recordId} with the New options.`;
  return 'next';
}
