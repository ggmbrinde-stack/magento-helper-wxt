// Copy PP to a new code, one PP at a time (each row of a batch), in one helper tab opened from the user's own Options
// Grid tab. Every write is a native Magento page action: the Add Attribute Set form's Save, the
// grid row's own Duplicate link, and the record form's Save. The first failure stops the copy and
// says what already exists; nothing is deleted or undone. Only the title and the attribute set
// change on the copy; its translations (customer labels) stay as copied. Behind PP_COPY_ENABLED.
import type { CopyPpBatchResponse, CopyPpResponse, FinishPpCopyResponse, PpCopyPlan, PpCopyRescue, PpCopyStep, PpListRecord, PpListResponse } from '../../core/messages';
import { PP_COPY_ENABLED } from '../../shared/flags';
import { PP_ADMIN_HOSTS as HOSTS } from '../../shared/ppHosts';
import { readPpList, readPpListInPage, ppListResponse, PP_LIST_MAX_PAGES, PP_LIST_PAGE_SIZE } from './ppList';
import {
  PP_COPY_BATCH_CAP, PP_COPY_OFF_REASON, isPpCopyRescue, ppCopyBatchCapReason, ppCopyBatchPlan, ppCopyFinishCheck, ppCopyLeftovers, ppCopyMessageId, ppCopyNewRecord,
  ppCopyPlan, ppCopyReadBack, ppCopySamePlan, ppCopySameRescue, ppCopyShopWarning,
} from './ppCopyPlan';
import { fillPpCopyForm, readPpCopyFields, fillPpSetForm, followPpListAction, goPpSetAdd, type PpCopyPageStep } from '../../page/features/pp-scan/copy';
import { pressPpSave, readPpSaveOutcome, type PpSaveOutcome, type PpSavePress } from '../../page/features/pp-scan/save';
import { readPpReadiness } from '../../page/features/pp-scan/readiness';
import { PP_RUN_BUSY, ppRunBusy, ppRunWindow, setPpRunWindow } from './ppRunLock';

const GRID_ROUTE = /\/toogas_attributesetcustomoptions\/attributesetcustomoptions\/index(?:\/|$)/;
// Duplicate answers with a redirect to the copy's own edit page (live r3 run, 2026-12-09).
const COPY_EDIT = /\/toogas_attributesetcustomoptions\/attributesetcustomoptions\/edit\/attributesetcustomoptions_id\/(\d{1,16})(?:\/|$)/;
const SIGN_IN_ROUTE = /\/(?:auth\/login|admin\/index\/index)(?:\/|$)/i;
const INJECT_WAIT = 60_000;
/**
 * Poll gap and page wait while a helper navigation finishes; tests shorten them. `form`: how long the
 * copy's own form (and the page after its Save) may take; the copy is live on the source set meanwhile.
 */
export const ppCopyTiming = { poll: 150, wait: 45_000, ready: 30_000, click: 8_000, form: 120_000 };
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

type Run = <A extends unknown[], R>(func: (...args: A) => R, args: A, main?: boolean, immediate?: boolean) => Promise<Awaited<R>>;
interface Helper {
  run: Run;
  /** The next page by tab status 'complete' (set pages and the grid). */
  settle: (from: string | null, route: RegExp, start?: number, quiet?: boolean) => Promise<string>;
  /** Where Duplicate went: the copy's edit page (its id, as soon as the address commits) or the grid. */
  land: (from: string) => Promise<{ url: string; id?: string }>;
  /** Record N's form ready and matching, whatever the tab status says. */
  waitForm: (recordId: string) => Promise<string>;
  /** Then its two fields built (readPpCopyFields), within the same form wait. */
  waitFields: (recordId: string) => Promise<void>;
  /** The page after the copy's Save, once its HTML is parsed. */
  afterSave: (from: string) => Promise<string>;
  readList: () => Promise<PpListResponse>;
}

/** The helper tab's tools: inject, wait for pages and forms, read the list. */
function helperTools(helperId: number, origin: string, host: string): Helper {
  const run: Run = async (func, args, main = false, immediate = false) => {
    const [injection] = await timed(chrome.scripting.executeScript({ target: { tabId: helperId, frameIds: [0] },
      ...(main ? { world: 'MAIN' as const } : {}), ...(immediate ? { injectImmediately: true } : {}), func, args } as never) as Promise<Array<{ result?: unknown }>>);
    return injection?.result as never;
  };
  /** A committed address on our admin origin, or a stop. */
  const place = (url: string): URL => {
    const parsed = new URL(url);
    if (parsed.origin !== origin) throw new CopyStop('The helper tab left the Magento admin.');
    if (SIGN_IN_ROUTE.test(parsed.pathname)) throw new CopyStop('Magento asked to sign in. Sign in yourself, then retry.');
    return parsed;
  };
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
        if (route.test(place(url).pathname)) return url;
        throw new CopyStop('Magento opened an unexpected page.');
      }
      await pause(ppCopyTiming.poll);
    }
    if (quiet && !moved) return '';
    throw new CopyStop('A Magento page did not finish loading in time.');
  };
  const land = async (from: string): Promise<{ url: string; id?: string }> => {
    const deadline = Date.now() + ppCopyTiming.form;
    let moved = false;
    while (Date.now() < deadline) {
      const now = await timed(chrome.tabs.get(helperId));
      const url = now.url ?? '';
      if (!moved && (now.status !== 'complete' || now.pendingUrl || url !== from)) moved = true;
      if (moved && url && !now.pendingUrl) {
        const parsed = place(url);
        const id = COPY_EDIT.exec(parsed.pathname)?.[1];
        if (id) return { url, id };
        if (now.status === 'complete') {
          if (GRID_ROUTE.test(parsed.pathname)) return { url };
          throw new CopyStop('Magento opened an unexpected page after Duplicate.');
        }
      }
      await pause(ppCopyTiming.poll);
    }
    throw new CopyStop('Magento did not open a page after Duplicate in time.');
  };
  // Chrome builds a hidden tab's form late: front tab 2 s, background tab 15 s (edit/558 probe, 2026-12-10).
  // A click elsewhere or a window behind another can hide the helper, so it comes back to the front before
  // each wait. Best effort: the fields wait is the guard.
  const front = async (): Promise<void> => {
    try {
      const tab = await timed(chrome.tabs.get(helperId));
      if (!tab.active) await timed(chrome.tabs.update(helperId, { active: true }));
      if (typeof tab.windowId === 'number') await timed(chrome.windows.update(tab.windowId, { focused: true }));
    } catch { /* the user may have closed or moved it; the waits below decide */ }
  };
  // One bound for the form and its fields together: the form wait starts it, the fields wait uses what is left.
  let formBy = 0;
  const waitForm = async (recordId: string): Promise<string> => {
    await front();
    const route = new RegExp(`/attributesetcustomoptions_id/${recordId}(?:/|$)`);
    const deadline = formBy = Date.now() + ppCopyTiming.form;
    while (Date.now() < deadline) {
      const now = await timed(chrome.tabs.get(helperId));
      const url = now.url ?? '';
      if (url && !now.pendingUrl && route.test(place(url).pathname)) {
        // Injected at once, not at document idle: a page still loading images is asked as it is.
        let ready: { stage?: string; identity?: string } | undefined;
        try { ready = await run(readPpReadiness, [recordId], true, true) as typeof ready; } catch { ready = undefined; } // between documents
        if (ready?.identity === 'mismatched') throw new CopyStop(`The form on the page is not record ${recordId}.`);
        if (ready?.stage === 'ready' && ready.identity === 'matching') return url;
      }
      await pause(ppCopyTiming.poll);
    }
    throw new CopyStop(`The form of record ${recordId} was not ready within ${Math.round(ppCopyTiming.form / 1000)} seconds.`);
  };
  const waitFields = async (recordId: string): Promise<void> => {
    await front();
    const deadline = formBy || Date.now() + ppCopyTiming.form;
    let last = '';
    do {
      let fields: PpCopyPageStep | undefined;
      try { fields = await run(readPpCopyFields, [recordId], true, true) as PpCopyPageStep | undefined; } catch { fields = undefined; }
      if (fields?.ok === true) return;
      last = fields?.reason ?? last;
      await pause(ppCopyTiming.poll);
    } while (Date.now() < deadline);
    throw new CopyStop(`The form fields of record ${recordId} were not ready within ${Math.round(ppCopyTiming.form / 1000)} seconds${last ? ` (${last.replace(/\.$/, '')})` : ''}. Nothing was filled.`);
  };
  const afterSave = async (from: string): Promise<string> => {
    const deadline = Date.now() + ppCopyTiming.form;
    let moved = false;
    while (Date.now() < deadline) {
      const now = await timed(chrome.tabs.get(helperId));
      const url = now.url ?? '';
      if (!moved && (now.status !== 'complete' || now.pendingUrl || url !== from)) moved = true;
      if (moved && url && !now.pendingUrl) {
        place(url);
        if (now.status === 'complete') return url;
        // A new address whose HTML is parsed already holds Magento's messages, even while images still load.
        if (url !== from) {
          let state: unknown;
          try { state = await run(() => document.readyState, [], false, true); } catch { state = undefined; }
          if (state === 'interactive' || state === 'complete') return url;
        }
      }
      await pause(ppCopyTiming.poll);
    }
    throw new CopyStop('Magento did not answer the Save in time.');
  };
  const readList = async (): Promise<PpListResponse> => {
    const read = await run(readPpListInPage, [{ pageSize: PP_LIST_PAGE_SIZE, maxPages: PP_LIST_MAX_PAGES, catalogue: false }]);
    const list = ppListResponse(read, Date.now(), host);
    if (list.status !== 'ok' || !list.records) throw new CopyStop(`The Magento list could not be read (${list.status}).`);
    return list;
  };
  return { run, settle, land, waitForm, waitFields, afterSave, readList };
}

const page = (result: PpCopyPageStep | undefined, fallback: string): void => {
  if (!result || result.ok !== true) throw new CopyStop(result?.reason || fallback);
};

/** The user's own Options Grid tab on the host, with its key: the helper tab starts from its address. */
async function gridTab(host: string): Promise<string | null> {
  if (!HOSTS.has(host)) return null;
  const grids = (await timed(chrome.tabs.query({ url: `https://${host}/*` }))).filter(tab => typeof tab.id === 'number' &&
    tab.status === 'complete' && !tab.pendingUrl && typeof tab.url === 'string' && GRID_ROUTE.test(tab.url) && /\/key\//.test(tab.url));
  return grids[0]?.url ?? null;
}

/** In front, so Chrome does not throttle the page's scripts as it does in hidden tabs (23 s late live). */
async function openHelper(gridUrl: string): Promise<number> {
  // During a Run the helper opens in the Run's window; a window the user closed falls back to the current one.
  const tab = await timed(chrome.tabs.create({ url: gridUrl, active: true, ...ppRunWindow() }))
    .catch(error => { if (!ppRunWindow().windowId) throw error; setPpRunWindow(undefined); return timed(chrome.tabs.create({ url: gridUrl, active: true })); });
  if (typeof tab.id !== 'number') throw new CopyStop('No helper tab could be opened.');
  // An active tab in a window behind another one is still hidden: raise its window too.
  try { if (typeof tab.windowId === 'number') await timed(chrome.windows.update(tab.windowId, { focused: true })); } catch { /* best effort */ }
  return tab.id;
}

/** Close the helper tab and bring the dashboard back. */
async function closeHelper(helper: number | undefined, owner: number | undefined): Promise<void> {
  if (helper !== undefined) { try { await chrome.tabs.remove(helper); } catch { /* the user may have closed it */ } }
  if (typeof owner === 'number' && owner >= 0) {
    try { const back = await chrome.tabs.update(owner, { active: true }); if (back?.windowId !== undefined) await chrome.windows.update(back.windowId, { focused: true }); } catch { /* the dashboard may be closed */ }
  }
}

/**
 * The copy's Save, on its own open form: only if the form is the untouched copy (source set, source
 * title plus " - Copy") and the new set is offered under its name; then set and title, Magento's Save,
 * and Magento's own message naming this record. `tried.saved` stays true when the answer is unclear.
 */
async function saveCopy(h: Helper, at: string, recordId: string, setId: string, plan: PpCopyPlan, tried: { saved?: boolean }): Promise<string> {
  // A ready provider comes about 5 s before the fields exist (r2, record 976): nothing is filled before both do.
  await h.waitFields(recordId);
  const filled = await h.run(fillPpCopyForm, [{ entityId: recordId, setId, setName: plan.setName, optionTitle: plan.optionTitle,
    expect: { setId: plan.baseSetId, title: `${plan.sourceTitle} - Copy` } }], true);
  page(filled, 'The copy form could not be filled.');
  tried.saved = true;
  const press = await h.run(pressPpSave, [plan.targetCode], true) as PpSavePress | undefined;
  if (!press?.clicked) { tried.saved = false; throw new CopyStop(press?.reason || 'Magento Save was not pressed.'); }
  const next = await h.afterSave(at);
  const saved = await h.run(readPpSaveOutcome, []) as PpSaveOutcome | undefined;
  if (saved?.errors?.length) { tried.saved = false; throw new CopyStop(`Magento did not save: ${saved.errors[0]}`); }
  if (ppCopyMessageId(saved?.success ?? []) !== recordId) throw new CopyStop(`Magento did not confirm saving record ${recordId}.`);
  return next;
}

/** One copy; only the batch runs it (a single copy is a batch of one row), after its own gates. Exported for tests. */
export async function runPpCopy(requestId: string, plan: unknown, confirm: unknown, owner?: number): Promise<CopyPpResponse> {
  const steps: PpCopyStep[] = (['check', 'set', 'duplicate', 'save', 'read-back'] as const).map(step => ({ step, state: 'not-run', detail: '' }));
  const created: CopyPpResponse['created'] = {};
  const out = (status: CopyPpResponse['status'], reason: string, extra: Partial<CopyPpResponse> = {}): CopyPpResponse =>
    ({ source: 'magento-pp-copy', requestId, status, reason, steps, created, ...extra });
  if (confirm !== true) return out('refused', 'Copy needs your confirmation on the summary screen. Nothing was changed.');
  if (!isPlan(plan)) return out('refused', 'The copy plan is not complete. Check it again. Nothing was changed.');
  if (ppRunBusy(requestId)) return out('refused', PP_RUN_BUSY);
  if (running) return out('refused', 'Another copy is running. Wait for it to finish. Nothing was changed.');
  running = true;
  const mark = (step: PpCopyStep['step'], state: PpCopyStep['state'], detail: string): void => {
    const row = steps.find(item => item.step === step)!;
    row.state = state; row.detail = detail;
  };
  let current: PpCopyStep['step'] = 'check';
  let helper: number | undefined;
  // Set before each write step runs, so a lost answer is never reported as "nothing created".
  const tried: { set: boolean; duplicate: boolean; copyId?: string; saved?: boolean } = { set: false, duplicate: false };
  let confirmed = false;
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
    const gridUrl = await gridTab(host);
    if (!gridUrl) {
      mark('check', 'failed', 'No Options Grid tab.');
      return out('refused', `Open the PP Options Grid on ${host} in Magento, then retry. Nothing was changed.`);
    }
    const origin = new URL(gridUrl).origin;
    mark('check', 'done', `PP${plan.sourceCode} is record ${plan.sourceRecordId} on set ${plan.baseSetId}; PP${plan.targetCode} is free.`);

    helper = await openHelper(gridUrl);
    const helperId = helper;
    const h = helperTools(helperId, origin, host);
    let at = await h.settle(null, GRID_ROUTE);

    // Step 1: the attribute set, through the menu and the native Add form.
    current = 'set';
    if (!SET_ROUTE.test(new URL(at).pathname)) {
      page(await h.run(goPpSetAdd, [{ readyWait: ppCopyTiming.ready }], true), 'The Attribute Set page could not be opened.');
      at = await h.settle(at, SET_ROUTE);
    }
    // The Add button only opens the empty form, so pressing it again is safe; Save is never repeated.
    for (let clicks = 0; !SET_ADD.test(new URL(at).pathname); clicks++) {
      if (clicks === 3) throw new CopyStop('The Add Attribute Set button did nothing after 3 presses.');
      page(await h.run(goPpSetAdd, [{ readyWait: ppCopyTiming.ready }], true), 'The Add Attribute Set button could not be pressed.');
      at = await h.settle(at, SET_ROUTE, ppCopyTiming.click, true) || at;
    }
    tried.set = true;
    const filledSet = await h.run(fillPpSetForm, [{ setName: plan.setName, baseSetId: plan.baseSetId, baseSetName: plan.sourceLabel, targetCode: plan.targetCode,
      sourceCode: plan.sourceCode, readyWait: ppCopyTiming.ready }], true);
    if (filledSet?.ok === false) tried.set = false; // refused in the form: Save was not pressed
    page(filledSet, 'The New Attribute Set form could not be filled.');
    at = await h.settle(at, /\/catalog\/product_set\/(?:edit|add)\//);
    const setId = /\/catalog\/product_set\/edit\/id\/(\d{1,16})\//.exec(new URL(at).pathname)?.[1];
    if (!setId) {
      const outcome = await h.run(readPpSaveOutcome, []) as PpSaveOutcome | undefined;
      throw new CopyStop(`Magento did not create the set${outcome?.errors?.length ? ': ' + outcome.errors[0] : '.'}`);
    }
    created.setId = setId;
    mark('set', 'done', `Set ${setId} "${plan.setName}", based on set ${plan.baseSetId}.`);

    // Step 2: Duplicate through the grid row's own link.
    current = 'duplicate';
    await timed(chrome.tabs.update(helperId, { url: gridUrl }));
    at = await h.settle(at, GRID_ROUTE);
    // The record ids from the pre-check read: one full Options Grid read fewer per copy (user decision 2026-12-15).
    // Only an attribute set was made since, which adds no record here; a record someone else adds meanwhile counts
    // as new, so the copy stops instead of guessing. No check is weaker.
    const before = fresh.records!.map(record => record.entityId);
    tried.duplicate = true;
    const followed = await h.run(followPpListAction, [{ action: 'duplicate' as const, entityId: plan.sourceRecordId, label: plan.sourceLabel, pageSize: PP_LIST_PAGE_SIZE, maxPages: PP_LIST_MAX_PAGES }]);
    if (followed?.ok === false) tried.duplicate = false; // refused in the page: the link was not followed
    page(followed, 'The Duplicate link could not be followed.');
    const landing = await h.land(at);
    let recordId: string;
    if (landing.id) {
      // Duplicate has already saved the copy on the SOURCE set and opened it: Save it right here. Going back to
      // the grid and opening it again left it live on the source set when that second load timed out (2026-12-10).
      if (before.includes(landing.id)) throw new CopyStop(`Magento opened record ${landing.id} after Duplicate, but that record existed before. Not guessed.`);
      tried.copyId = landing.id;
      created.recordId = landing.id;
      at = await h.waitForm(landing.id);
      const said = await h.run(readPpSaveOutcome, []) as PpSaveOutcome | undefined;
      if (said?.errors?.length) throw new CopyStop(`Magento reported: ${said.errors[0]}`);
      const named = ppCopyMessageId(said?.success ?? []);
      if (named && named !== landing.id) {
        delete created.recordId; // unclear which record is the copy: no Finish offered, the leftovers name both new ids
        if (!before.includes(named)) tried.copyId = `${landing.id} or ${named}`;
        throw new CopyStop(`Magento named record ${named}, but opened record ${landing.id} after Duplicate. Not guessed.`);
      }
      recordId = landing.id;
    } else {
      // Duplicate came back to the grid: the copy by list diff, then its own edit link.
      at = landing.url;
      const said = await h.run(readPpSaveOutcome, []) as PpSaveOutcome | undefined;
      if (said?.errors?.length) throw new CopyStop(`Magento reported: ${said.errors[0]}`);
      const added = ppCopyNewRecord(before, (await h.readList()).records!, plan, ppCopyMessageId(said?.success ?? []));
      if (!added.record) throw new CopyStop(added.reason);
      recordId = added.record.entityId;
      created.recordId = recordId;
      page(await h.run(followPpListAction, [{ action: 'edit' as const, entityId: recordId, label: plan.sourceLabel, pageSize: PP_LIST_PAGE_SIZE, maxPages: PP_LIST_MAX_PAGES }]),
        'The copy could not be opened.');
      at = await h.waitForm(recordId);
    }
    mark('duplicate', 'done', `Duplicate made record ${recordId}; it is on the source set ${plan.baseSetId} until Save.`);

    // Step 3: relink, rename and press the native Save on the copy's open form.
    current = 'save';
    at = await saveCopy(h, at, recordId, setId, plan, tried);
    confirmed = true;
    mark('save', 'done', `Record ${recordId}: set ${setId}, title "${plan.optionTitle}"; translations kept.`);

    // Read back through the list; the copy must be the only record added since Duplicate.
    current = 'read-back';
    if (!GRID_ROUTE.test(new URL(at).pathname)) { await timed(chrome.tabs.update(helperId, { url: gridUrl })); at = await h.settle(at, GRID_ROUTE); }
    const checks = ppCopyReadBack((await h.readList()).records!, plan, recordId, setId, source, before);
    const failed = checks.filter(check => !check.pass);
    mark('read-back', failed.length ? 'failed' : 'done', failed.length ? `${failed.length} field(s) differ: ${failed.map(check => check.field).join(', ')}.` : 'Every field matches.');
    return out(failed.length ? 'failed' : 'done', failed.length
      ? `PP${plan.targetCode} was saved, but ${failed.length} field(s) differ in the read back. Check record ${recordId} in Magento.`
      : `PP${plan.targetCode} is record ${recordId} on set ${setId}. Preview it against Notion next.`, { readBack: checks });
  } catch (error) {
    const why = error instanceof CopyStop ? error.message : 'The copy stopped with a script error.';
    mark(current, 'failed', why);
    // The copy exists on the source set and its Save was not confirmed: the card offers to finish exactly this record.
    const rescue: PpCopyRescue | undefined = created.recordId && created.setId && !confirmed
      ? { plan, recordId: created.recordId, setId: created.setId, ...(tried.saved ? { saved: true } : {}) } : undefined;
    // Duplicate was followed but the copy's id is unknown: the same shop warning in red, with no Finish.
    const shopWarning = !rescue && tried.duplicate && !confirmed ? ppCopyShopWarning(plan, created.setId, tried.copyId) : undefined;
    return out('failed', `Stopped at step "${current}": ${why}${ppCopyLeftovers(created, plan, tried)}`, rescue ? { rescue } : shopWarning ? { shopWarning } : {});
  } finally {
    running = false;
    await closeHelper(helper, owner);
  }
}

/**
 * A Run's update step: open record `recordId` (a copy, set `label`) through its own Edit link from the
 * user's Options Grid, in a helper tab in front, and wait for its form and fields. Read only: nothing
 * is filled or pressed here. The caller owns the tab; on a failure it is already closed.
 */
export async function openPpEditHelper(host: string, recordId: string, label: string, owner?: number): Promise<{ tabId?: number; reason: string }> {
  let helper: number | undefined;
  try {
    const gridUrl = await gridTab(host);
    if (!gridUrl) return { reason: `Open the PP Options Grid on ${host} in Magento, then run again.` };
    helper = await openHelper(gridUrl);
    const h = helperTools(helper, new URL(gridUrl).origin, host);
    await h.settle(null, GRID_ROUTE);
    page(await h.run(followPpListAction, [{ action: 'edit' as const, entityId: recordId, label, pageSize: PP_LIST_PAGE_SIZE, maxPages: PP_LIST_MAX_PAGES }]),
      `Record ${recordId} could not be opened.`);
    await h.waitForm(recordId);
    await h.waitFields(recordId);
    return { tabId: helper, reason: '' };
  } catch (error) {
    await closeHelper(helper, owner);
    return { reason: error instanceof CopyStop ? error.message : `Record ${recordId} could not be opened.` };
  }
}

/**
 * "Finish this copy": only the Save step of a stopped copy, for that exact record. Gates: the flag, the
 * user's confirmation, one copy at a time, a full rescue, then a fresh list proving the record is still
 * the untouched copy on the source set (ppCopyFinishCheck) and, in its form, that the new set is offered
 * under its name. Never deletes, never undoes, never touches the source record. Exported for tests.
 */
export async function finishPpCopy(requestId: string, rescue: unknown, confirm: unknown, owner?: number, enabled: boolean = PP_COPY_ENABLED): Promise<FinishPpCopyResponse> {
  const out = (status: FinishPpCopyResponse['status'], reason: string, extra: Partial<FinishPpCopyResponse> = {}): FinishPpCopyResponse =>
    ({ source: 'magento-pp-copy-finish', requestId, status, reason, ...extra });
  if (!enabled) return out('off', PP_COPY_OFF_REASON);
  if (confirm !== true) return out('refused', 'Finishing the copy needs your confirmation. Nothing was changed.');
  if (!isPpCopyRescue(rescue)) return out('refused', 'The copy to finish is not complete. Nothing was changed.');
  if (ppRunBusy(requestId)) return out('refused', PP_RUN_BUSY);
  if (running || batch?.status === 'running') return out('refused', 'Another copy is running. Wait for it to finish. Nothing was changed.');
  const held = (batch?.rows ?? []).flatMap(row => row.rescue ? [row.rescue] : []);
  if (held.length && !held.some(item => ppCopySameRescue(item, rescue)))
    return out('refused', 'Refused: this is not the copy the last run stopped on. Nothing was changed.');
  running = true;
  const { plan, recordId, setId } = rescue;
  let helper: number | undefined;
  const tried: { saved?: boolean } = {};
  try {
    const fresh = await readPpList(false);
    const checked = ppCopyFinishCheck(fresh, rescue);
    if (checked.problems.length) return out('refused', `${checked.problems.join(' ')} Nothing was changed.`);
    const source = checked.source as PpListRecord, host = fresh.host!;
    const before = fresh.records!.map(record => record.entityId);
    const gridUrl = await gridTab(host);
    if (!gridUrl) return out('refused', `Open the PP Options Grid on ${host} in Magento, then retry. Nothing was changed.`);
    helper = await openHelper(gridUrl);
    const h = helperTools(helper, new URL(gridUrl).origin, host);
    let at = await h.settle(null, GRID_ROUTE);
    page(await h.run(followPpListAction, [{ action: 'edit' as const, entityId: recordId, label: plan.sourceLabel, pageSize: PP_LIST_PAGE_SIZE, maxPages: PP_LIST_MAX_PAGES }]),
      `Record ${recordId} could not be opened.`);
    at = await h.waitForm(recordId);
    at = await saveCopy(h, at, recordId, setId, plan, tried);
    if (!GRID_ROUTE.test(new URL(at).pathname)) { await timed(chrome.tabs.update(helper, { url: gridUrl })); at = await h.settle(at, GRID_ROUTE); }
    const checks = ppCopyReadBack((await h.readList()).records!, plan, recordId, setId, source, before);
    const failed = checks.filter(check => !check.pass);
    return out(failed.length ? 'failed' : 'done', failed.length
      ? `Record ${recordId} was saved, but ${failed.length} field(s) differ in the read back (${failed.map(check => check.field).join(', ')}). Check it in Magento.`
      : `Finished: record ${recordId} is PP${plan.targetCode} on set ${setId}. Set ${plan.baseSetId} has only its own record again.`, { readBack: checks });
  } catch (error) {
    const why = error instanceof CopyStop ? error.message : 'Finishing stopped with a script error.';
    return out('failed', `${why} ${tried.saved
      ? `Save was pressed but Magento did not confirm it: check record ${recordId} in the Options Grid.`
      : `Record ${recordId} was not changed: it is still on the source set ${plan.baseSetId}, so its options still show twice in the shop. Retry, or delete record ${recordId} in Magento.`}`);
  } finally {
    running = false;
    await closeHelper(helper, owner);
  }
}

const batchCopy = (value: CopyPpBatchResponse): CopyPpBatchResponse => JSON.parse(JSON.stringify(value)) as CopyPpBatchResponse;

/** The current or last batch, for the dashboard's progress reads. */
export function ppCopyBatchStatus(): CopyPpBatchResponse {
  return batch ? batchCopy(batch) : { source: 'magento-pp-copy-batch', requestId: '', status: 'none', reason: 'No batch copy has run since the extension started.', rows: [] };
}
/** Test only: resolves when the running batch has finished. */
export const ppCopyBatchSettled = (): Promise<void> => batchJob;

/** The batch entry: the flag first, before any tab call. `enabled` is PP_COPY_ENABLED; tests pass false to cover the off branch. */
export async function copyPpBatch(requestId: string, plans: unknown, confirm: unknown, owner?: number, enabled: boolean = PP_COPY_ENABLED): Promise<CopyPpBatchResponse> {
  if (!enabled) return { source: 'magento-pp-copy-batch', requestId, status: 'off', reason: PP_COPY_OFF_REASON, rows: [] };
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
  if (ppRunBusy(requestId)) return out('refused', PP_RUN_BUSY);
  if (running || batch?.status === 'running') return out('refused', 'Another copy is running. Wait for it to finish. Nothing was changed.');
  const list = plans as PpCopyPlan[];
  // Locked before the list read, so a second press cannot pass while the first is checking.
  batch = out('running', 'Checking every row against a fresh Magento list.',
    list.map(plan => ({ sourceCode: plan.sourceCode, targetCode: plan.targetCode, state: 'not-started', detail: '', created: {} })));
  const current = batch;
  try {
    // With the set names, so a set a stopped copy left ("... (PP558)", no record) blocks; the Add Set form checks again.
    const fresh = await readPpList(true);
    const again = ppCopyBatchPlan(fresh, list.map(plan => ({ sourceCode: plan.sourceCode, targetCode: plan.targetCode, title: plan.title })),
      fresh.catalogue?.copySets ?? null);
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
    let result: Pick<CopyPpResponse, 'status' | 'reason' | 'created' | 'rescue' | 'shopWarning'>;
    try { result = await copy(`${current.requestId}-${i + 1}`, plan, true, owner); }
    catch { result = { status: 'failed', reason: 'The copy stopped with a script error. Check Magento for this row.', created: {} }; }
    row.created = result.created ?? {}; row.detail = result.reason;
    if (result.rescue) row.rescue = result.rescue;
    if (result.shopWarning) row.shopWarning = result.shopWarning;
    if (result.status !== 'done') {
      row.state = 'failed'; current.status = 'failed';
      const left = list.length - i - 1;
      // The first row with no created id and no "may have been created" wrote nothing; a created id always names what was written.
      const untouched = i === 0 && !row.created.setId && !row.created.recordId && !/may have been created/i.test(result.reason);
      current.reason = `Stopped at row ${i + 1} of ${list.length} (PP${plan.sourceCode} to PP${plan.targetCode}).${left ? ` ${left} row(s) after it were not started.` : ''} ${untouched ? 'Nothing was changed in Magento.' : 'Nothing was undone.'}`;
      return;
    }
    row.state = 'done';
  }
  current.status = 'done'; current.reason = `All ${list.length} copies are done.`;
}
