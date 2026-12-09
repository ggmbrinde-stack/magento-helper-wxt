// Copy PP to a new code, one PP at a time, in one helper tab opened from the user's own Options
// Grid tab. Every write is a native Magento page action: the Add Attribute Set form's Save, the
// grid row's own Duplicate link, and the record form's Save. The first failure stops the copy and
// says what already exists; nothing is deleted or undone. Only the title and the attribute set
// change on the copy; its translations (customer labels) stay as copied. Behind PP_COPY_ENABLED (off).
import type { CopyPpBatchResponse, CopyPpResponse, PpCopyPlan, PpCopyStep, PpListResponse } from '../../core/messages';
import { PP_COPY_ENABLED } from '../../shared/flags';
import { PP_ADMIN_HOSTS as HOSTS } from '../../shared/ppHosts';
import { readPpList, readPpListInPage, ppListResponse, PP_LIST_MAX_PAGES, PP_LIST_PAGE_SIZE } from './ppList';
import { PP_COPY_BATCH_CAP, PP_COPY_OFF_REASON, ppCopyBatchCapReason, ppCopyBatchPlan, ppCopyLeftovers, ppCopyMessageId, ppCopyNewRecord, ppCopyPlan, ppCopyReadBack, ppCopySamePlan } from './ppCopyPlan';
import { fillPpCopyForm, fillPpSetForm, followPpListAction, goPpSetAdd, type PpCopyPageStep } from '../../page/features/pp-scan/copy';
import { pressPpSave, readPpSaveOutcome, type PpSaveOutcome, type PpSavePress } from '../../page/features/pp-scan/save';
import { readPpReadiness } from '../../page/features/pp-scan/readiness';

const GRID_ROUTE = /\/toogas_attributesetcustomoptions\/attributesetcustomoptions\/index(?:\/|$)/;
// Duplicate answers with a redirect to the copy's own edit page (live r3 run, 2026-12-09).
const COPY_EDIT = /\/toogas_attributesetcustomoptions\/attributesetcustomoptions\/edit\/attributesetcustomoptions_id\/(\d{1,16})(?:\/|$)/;
const SIGN_IN_ROUTE = /\/(?:auth\/login|admin\/index\/index)(?:\/|$)/i;
const INJECT_WAIT = 60_000;
/** Poll gap and page wait while a helper navigation finishes; tests shorten them. */
export const ppCopyTiming = { poll: 150, wait: 45_000, ready: 30_000, click: 8_000 };
const SET_ROUTE = /\/catalog\/product_set\/(?:index\/|add\/|key\/|$)/, SET_ADD = /\/catalog\/product_set\/add\//;
let running = false;
/** The current or last batch; while its status is 'running' no other copy or batch starts. */
let batch: CopyPpBatchResponse | null = null;
let batchJob: Promise<void> = Promise.resolve();

class CopyStop extends Error {}
const pause = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));
const timed = <T>(promise: Promise<T>, ms = INJECT_WAIT): Promise<T> => new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new CopyStop('A Magento page did not answer in time.')), ms);
  promise.then(value => { clearTimeout(timer); resolve(value); }, error => { clearTimeout(timer); reject(error); });
});

function isPlan(value: unknown): value is PpCopyPlan {
  if (!value || typeof value !== 'object') return false;
  const plan = value as Record<string, unknown>;
  return ['sourceCode', 'targetCode', 'sourceRecordId', 'sourceLabel', 'sourceTitle', 'baseSetId', 'setName', 'optionTitle', 'title']
    .every(key => typeof plan[key] === 'string');
}

/** The background entry: the flag, the confirm gate and one copy at a time, before any tab call. */
export async function copyPp(requestId: string, plan: unknown, confirm: unknown, owner?: number): Promise<CopyPpResponse> {
  if (!PP_COPY_ENABLED) return { source: 'magento-pp-copy', requestId, status: 'off', reason: PP_COPY_OFF_REASON, steps: [], created: {} };
  if (batch?.status === 'running') return { source: 'magento-pp-copy', requestId, status: 'refused', reason: 'A batch copy is running. Wait for it to finish. Nothing was changed.', steps: [], created: {} };
  return runPpCopy(requestId, plan, confirm, owner);
}

/** The copy itself. Exported for tests, which cannot turn the flag on. */
export async function runPpCopy(requestId: string, plan: unknown, confirm: unknown, owner?: number): Promise<CopyPpResponse> {
  const steps: PpCopyStep[] = (['check', 'set', 'duplicate', 'save', 'read-back'] as const).map(step => ({ step, state: 'not-run', detail: '' }));
  const created: CopyPpResponse['created'] = {};
  const out = (status: CopyPpResponse['status'], reason: string, extra: Partial<CopyPpResponse> = {}): CopyPpResponse =>
    ({ source: 'magento-pp-copy', requestId, status, reason, steps, created, ...extra });
  if (confirm !== true) return out('refused', 'Copy needs your confirmation on the summary screen. Nothing was changed.');
  if (!isPlan(plan)) return out('refused', 'The copy plan is not complete. Check it again. Nothing was changed.');
  if (running) return out('refused', 'Another copy is running. Wait for it to finish. Nothing was changed.');
  running = true;
  const mark = (step: PpCopyStep['step'], state: PpCopyStep['state'], detail: string): void => {
    const row = steps.find(item => item.step === step)!;
    row.state = state; row.detail = detail;
  };
  let current: PpCopyStep['step'] = 'check';
  let helper: number | undefined;
  // Set before each write step runs, so a lost answer is never reported as "nothing created".
  const tried: { set: boolean; duplicate: boolean; copyId?: string } = { set: false, duplicate: false };
  try {
    // Pre-checks on a fresh list read, against the plan the user confirmed.
    const fresh = await readPpList(false);
    const again = ppCopyPlan(fresh, plan.sourceCode, plan.targetCode, plan.title);
    if (!again.plan) { mark('check', 'failed', again.problems.join(' ')); return out('refused', `${again.problems.join(' ')} Nothing was changed.`); }
    if (!ppCopySamePlan(again.plan, plan)) {
      mark('check', 'failed', 'The Magento list changed since the summary screen.');
      return out('refused', 'The Magento list changed since you confirmed. Check the plan again. Nothing was changed.');
    }
    const source = fresh.records!.find(record => record.entityId === plan.sourceRecordId)!;
    const host = fresh.host!;
    const grids = (await timed(chrome.tabs.query({ url: `https://${host}/*` }))).filter(tab => typeof tab.id === 'number' &&
      tab.status === 'complete' && !tab.pendingUrl && typeof tab.url === 'string' && GRID_ROUTE.test(tab.url) && /\/key\//.test(tab.url));
    if (!grids.length || !HOSTS.has(host)) {
      mark('check', 'failed', 'No Options Grid tab.');
      return out('refused', `Open the PP Options Grid on ${host} in Magento, then retry. Nothing was changed.`);
    }
    const gridUrl = grids[0]!.url!, origin = new URL(gridUrl).origin;
    mark('check', 'done', `PP${plan.sourceCode} is record ${plan.sourceRecordId} on set ${plan.baseSetId}; PP${plan.targetCode} is free.`);

    // In front, so Chrome does not throttle the page's scripts as it does in hidden tabs (23 s late
    // live). Only this new tab is shown; the dashboard is brought back at the end.
    const tab = await timed(chrome.tabs.create({ url: gridUrl, active: true }));
    if (typeof tab.id !== 'number') throw new CopyStop('No helper tab could be opened.');
    helper = tab.id;
    const helperId = helper;
    const run = async <A extends unknown[], R>(func: (...args: A) => R, args: A, main = false): Promise<Awaited<R>> => {
      const [injection] = await timed(chrome.scripting.executeScript({ target: { tabId: helperId, frameIds: [0] },
        ...(main ? { world: 'MAIN' as const } : {}), func, args } as never) as Promise<Array<{ result?: unknown }>>);
      return injection?.result as Awaited<R>;
    };
    /** Wait for the helper's next page: a navigation seen (loading or a new address), then complete, on our origin. */
    // `start` bounds the wait for a navigation to begin; once one is seen, the full page wait applies.
    // With `quiet`, a page that never moved gives '' instead of an error.
    const settle = async (from: string | null, route: RegExp, start = ppCopyTiming.wait, quiet = false): Promise<string> => {
      let deadline = Date.now() + start;
      let moved = from === null;
      while (Date.now() < deadline) {
        const now = await timed(chrome.tabs.get(helperId));
        const url = now.url ?? '';
        if (!moved && (now.status !== 'complete' || now.pendingUrl || (from !== null && url !== from))) {
          moved = true; deadline = Math.max(deadline, Date.now() + ppCopyTiming.wait);
        }
        if (moved && now.status === 'complete' && !now.pendingUrl && url) {
          const parsed = new URL(url);
          if (parsed.origin !== origin) throw new CopyStop('The helper tab left the Magento admin.');
          if (SIGN_IN_ROUTE.test(parsed.pathname)) throw new CopyStop('Magento asked to sign in. Sign in yourself, then retry.');
          if (route.test(parsed.pathname)) return url;
          throw new CopyStop('Magento opened an unexpected page.');
        }
        await pause(ppCopyTiming.poll);
      }
      if (quiet && !moved) return '';
      throw new CopyStop('A Magento page did not finish loading in time.');
    };
    const readList = async (): Promise<PpListResponse> => {
      const read = await run(readPpListInPage, [{ pageSize: PP_LIST_PAGE_SIZE, maxPages: PP_LIST_MAX_PAGES, catalogue: false }]);
      const list = ppListResponse(read, Date.now(), host);
      if (list.status !== 'ok' || !list.records) throw new CopyStop(`The Magento list could not be read (${list.status}).`);
      return list;
    };
    const page = (result: PpCopyPageStep | undefined, fallback: string): void => {
      if (!result || result.ok !== true) throw new CopyStop(result?.reason || fallback);
    };
    let at = await settle(null, GRID_ROUTE);

    // Step 1: the attribute set, through the menu and the native Add form.
    current = 'set';
    if (!SET_ROUTE.test(new URL(at).pathname)) {
      page(await run(goPpSetAdd, [{ readyWait: ppCopyTiming.ready }], true), 'The Attribute Set page could not be opened.');
      at = await settle(at, SET_ROUTE);
    }
    // The Add button only opens the empty form, so pressing it again is safe; Save is never repeated.
    for (let clicks = 0; !SET_ADD.test(new URL(at).pathname); clicks++) {
      if (clicks === 3) throw new CopyStop('The Add Attribute Set button did nothing after 3 presses.');
      page(await run(goPpSetAdd, [{ readyWait: ppCopyTiming.ready }], true), 'The Add Attribute Set button could not be pressed.');
      at = await settle(at, SET_ROUTE, ppCopyTiming.click, true) || at;
    }
    tried.set = true;
    const filledSet = await run(fillPpSetForm, [{ setName: plan.setName, baseSetId: plan.baseSetId, baseSetName: plan.sourceLabel, targetCode: plan.targetCode, readyWait: ppCopyTiming.ready }], true);
    if (filledSet?.ok === false) tried.set = false; // refused in the form: Save was not pressed
    page(filledSet, 'The New Attribute Set form could not be filled.');
    at = await settle(at, /\/catalog\/product_set\/(?:edit|add)\//);
    const setId = /\/catalog\/product_set\/edit\/id\/(\d{1,16})\//.exec(new URL(at).pathname)?.[1];
    if (!setId) {
      const outcome = await run(readPpSaveOutcome, []) as PpSaveOutcome | undefined;
      throw new CopyStop(`Magento did not create the set${outcome?.errors?.length ? ': ' + outcome.errors[0] : '.'}`);
    }
    created.setId = setId;
    mark('set', 'done', `Set ${setId} "${plan.setName}", based on set ${plan.baseSetId}.`);

    // Step 2: Duplicate through the grid row's own link; the new record by list diff.
    current = 'duplicate';
    await timed(chrome.tabs.update(helperId, { url: gridUrl }));
    at = await settle(at, GRID_ROUTE);
    const before = (await readList()).records!.map(record => record.entityId);
    tried.duplicate = true;
    const followed = await run(followPpListAction, [{ action: 'duplicate' as const, entityId: plan.sourceRecordId, label: plan.sourceLabel, pageSize: PP_LIST_PAGE_SIZE, maxPages: PP_LIST_MAX_PAGES }]);
    if (followed?.ok === false) tried.duplicate = false; // refused in the page: the link was not followed
    page(followed, 'The Duplicate link could not be followed.');
    at = await settle(at, new RegExp(`${GRID_ROUTE.source}|${COPY_EDIT.source}`));
    const landed = COPY_EDIT.exec(new URL(at).pathname)?.[1];
    if (landed) tried.copyId = landed;
    const said = await run(readPpSaveOutcome, []) as PpSaveOutcome | undefined;
    if (said?.errors?.length) throw new CopyStop(`Magento reported: ${said.errors[0]}`);
    // The list is read only on the grid, so leave the copy's edit page (nothing is pressed there).
    if (landed) { await timed(chrome.tabs.update(helperId, { url: gridUrl })); at = await settle(at, GRID_ROUTE); }
    const after = await readList();
    const added = ppCopyNewRecord(before, after.records!, plan, ppCopyMessageId(said?.success ?? []));
    if (!added.record) throw new CopyStop(added.reason);
    if (landed && added.record.entityId !== landed) throw new CopyStop(`Magento opened record ${landed} after Duplicate, but the list shows ${added.record.entityId} as new. Not guessed.`);
    const recordId = added.record.entityId;
    created.recordId = recordId;
    mark('duplicate', 'done', `${added.reason} It is linked to the source set until the next step.`);

    // Step 3: relink, rename and press the native Save on the copy's form.
    current = 'save';
    page(await run(followPpListAction, [{ action: 'edit' as const, entityId: recordId, label: plan.sourceLabel, pageSize: PP_LIST_PAGE_SIZE, maxPages: PP_LIST_MAX_PAGES }]),
      'The copy could not be opened.');
    at = await settle(at, new RegExp(`/attributesetcustomoptions_id/${recordId}/`));
    const deadline = Date.now() + ppCopyTiming.wait;
    for (;;) {
      const ready = await run(readPpReadiness, [recordId], true) as { stage?: string; identity?: string } | undefined;
      if (ready?.stage === 'ready' && ready.identity === 'matching') break;
      if (ready?.identity === 'mismatched' || Date.now() > deadline) throw new CopyStop(`The form of record ${recordId} did not load.`);
      await pause(ppCopyTiming.poll);
    }
    const filled = await run(fillPpCopyForm, [{ entityId: recordId, setId, optionTitle: plan.optionTitle }], true);
    page(filled, 'The copy form could not be filled.');
    const press = await run(pressPpSave, [plan.targetCode], true) as PpSavePress | undefined;
    if (!press?.clicked) throw new CopyStop(press?.reason || 'Magento Save was not pressed.');
    at = await settle(at, /./);
    const saved = await run(readPpSaveOutcome, []) as PpSaveOutcome | undefined;
    if (saved?.errors?.length) throw new CopyStop(`Magento did not save: ${saved.errors[0]}`);
    if (ppCopyMessageId(saved?.success ?? []) !== recordId) throw new CopyStop(`Magento did not confirm saving record ${recordId}.`);
    mark('save', 'done', `Record ${recordId}: set ${setId}, title "${plan.optionTitle}"; translations kept.`);

    // Read back through the list.
    current = 'read-back';
    if (!GRID_ROUTE.test(new URL(at).pathname)) { await timed(chrome.tabs.update(helperId, { url: gridUrl })); at = await settle(at, GRID_ROUTE); }
    const checks = ppCopyReadBack((await readList()).records!, plan, recordId, setId, source);
    const failed = checks.filter(check => !check.pass);
    mark('read-back', failed.length ? 'failed' : 'done', failed.length ? `${failed.length} field(s) differ: ${failed.map(check => check.field).join(', ')}.` : 'Every field matches.');
    return out(failed.length ? 'failed' : 'done', failed.length
      ? `PP${plan.targetCode} was saved, but ${failed.length} field(s) differ in the read back. Check record ${recordId} in Magento.`
      : `PP${plan.targetCode} is record ${recordId} on set ${setId}. Preview it against Notion next.`, { readBack: checks });
  } catch (error) {
    const why = error instanceof CopyStop ? error.message : 'The copy stopped with a script error.';
    mark(current, 'failed', why);
    return out('failed', `Stopped at step "${current}": ${why}${ppCopyLeftovers(created, plan, tried)}`);
  } finally {
    running = false;
    if (helper !== undefined) { try { await chrome.tabs.remove(helper); } catch { /* the user may have closed it */ } }
    if (typeof owner === 'number' && owner >= 0) {
      try { const back = await chrome.tabs.update(owner, { active: true }); if (back?.windowId !== undefined) await chrome.windows.update(back.windowId, { focused: true }); } catch { /* the dashboard may be closed */ }
    }
  }
}

const batchCopy = (value: CopyPpBatchResponse): CopyPpBatchResponse => JSON.parse(JSON.stringify(value)) as CopyPpBatchResponse;

/** The current or last batch, for the dashboard's progress reads. */
export function ppCopyBatchStatus(): CopyPpBatchResponse {
  return batch ? batchCopy(batch) : { source: 'magento-pp-copy-batch', requestId: '', status: 'none', reason: 'No batch copy has run since the extension started.', rows: [] };
}
/** Resolves when the running batch has finished; for tests. */
export const ppCopyBatchSettled = (): Promise<void> => batchJob;

/** The batch entry: the flag first, before any tab call. */
export async function copyPpBatch(requestId: string, plans: unknown, confirm: unknown, owner?: number): Promise<CopyPpBatchResponse> {
  if (!PP_COPY_ENABLED) return { source: 'magento-pp-copy-batch', requestId, status: 'off', reason: PP_COPY_OFF_REASON, rows: [] };
  return startPpCopyBatch(requestId, plans, confirm, owner);
}

/**
 * The confirm gate, one batch at a time, the pre-check of every row on a fresh list read, then the
 * rows in the background, each one the unchanged single copy. Answers once the pre-check is decided,
 * so no message waits for the whole batch. Exported for tests, which cannot turn the flag on and
 * pass a stub for the single copy.
 */
export async function startPpCopyBatch(requestId: string, plans: unknown, confirm: unknown, owner?: number,
  copy: typeof runPpCopy = runPpCopy): Promise<CopyPpBatchResponse> {
  const out = (status: CopyPpBatchResponse['status'], reason: string, rows: CopyPpBatchResponse['rows'] = []): CopyPpBatchResponse =>
    ({ source: 'magento-pp-copy-batch', requestId, status, reason, rows });
  if (confirm !== true) return out('refused', 'The batch needs your confirmation of the whole list. Nothing was changed.');
  if (!Array.isArray(plans) || !plans.length || !plans.every(isPlan)) return out('refused', 'The batch list is not complete. Check it again. Nothing was changed.');
  if (plans.length > PP_COPY_BATCH_CAP) return out('refused', ppCopyBatchCapReason(plans.length));
  if (running || batch?.status === 'running') return out('refused', 'Another copy is running. Wait for it to finish. Nothing was changed.');
  const list = plans as PpCopyPlan[];
  // Locked before the list read, so a second press cannot pass while the first is checking.
  batch = out('running', 'Checking every row against a fresh Magento list.',
    list.map(plan => ({ sourceCode: plan.sourceCode, targetCode: plan.targetCode, state: 'not-started', detail: '', created: {} })));
  const current = batch;
  try {
    const again = ppCopyBatchPlan(await readPpList(false), list.map(plan => ({ sourceCode: plan.sourceCode, targetCode: plan.targetCode, title: plan.title })));
    if (!again.plans) {
      again.problems.forEach((problems, i) => { if (problems.length) current.rows[i]!.problems = problems; });
      current.status = 'refused'; current.reason = 'Some rows failed the checks, so no copy started. Nothing was changed.';
      return batchCopy(current);
    }
    if (again.plans.some((plan, i) => !ppCopySamePlan(plan, list[i]!))) {
      current.status = 'refused'; current.reason = 'The Magento list changed since you confirmed. Check the list again. Nothing was changed.';
      return batchCopy(current);
    }
  } catch {
    current.status = 'refused'; current.reason = 'The Magento list could not be read. Nothing was changed.';
    return batchCopy(current);
  }
  current.reason = `Copying 1 of ${list.length}.`;
  batchJob = runBatchRows(current, list, owner, copy);
  return batchCopy(current);
}

/** Strictly one after another; the first copy that is not done stops the batch. Nothing is undone. */
async function runBatchRows(current: CopyPpBatchResponse, list: PpCopyPlan[], owner: number | undefined, copy: typeof runPpCopy): Promise<void> {
  for (const [i, plan] of list.entries()) {
    const row = current.rows[i]!;
    row.state = 'running';
    current.reason = `Copying ${i + 1} of ${list.length}: PP${plan.sourceCode} to PP${plan.targetCode}.`;
    let result: Pick<CopyPpResponse, 'status' | 'reason' | 'created'>;
    try { result = await copy(`${current.requestId}-${i + 1}`, plan, true, owner); }
    catch { result = { status: 'failed', reason: 'The copy stopped with a script error. Check Magento for this row.', created: {} }; }
    row.created = result.created ?? {}; row.detail = result.reason;
    if (result.status !== 'done') {
      row.state = 'failed'; current.status = 'failed';
      const left = list.length - i - 1;
      current.reason = `Stopped at row ${i + 1} of ${list.length} (PP${plan.sourceCode} to PP${plan.targetCode}).${left ? ` ${left} row(s) after it were not started.` : ''} Nothing was undone.`;
      return;
    }
    row.state = 'done';
  }
  current.status = 'done'; current.reason = `All ${list.length} copies are done.`;
}
