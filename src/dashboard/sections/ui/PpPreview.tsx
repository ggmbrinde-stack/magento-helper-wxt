import { h, Fragment, type ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { PpFreshFormResponse, PpFreshFormState, PpReferenceSource, PpConnectionResponse, PpSourceSelection, ApplyPpPlanResponse, SavePpFormResponse, PpListResponse } from '../../../core/messages';
import { PP_WRITES_ENABLED } from '../../../shared/flags';
import { PP_CATALOG_DATABASE, PpCatalogResponseSchema, type PpCatalogResponse, type PpCatalogIndexRow } from '../../../shared/ppCatalog';
import { isPpDraftScanResponse } from '../../../entrypoints/background/ppPreview';
import { isPpListResponse, ppListMatch, ppListProtected, ppListRefusal, ppListSnapshot } from '../../../entrypoints/background/ppList';
import { ppBusinessCode, PROTECTED_PP_CODE_LIST, protectedPpInSnapshot } from '../../../page/features/pp-scan/protected';
import type { PpOrderDiagnostics } from '../../../page/features/pp-scan/apply';
import { attributeSetConsistency, catalogProblems, loadPpIndex, ppApplyPlannedOrder, ppCatalogueReason, ppCatalogueStatus, ppCell, PP_NEUTRAL_NOTICE, PP_NOT_LOADED, ppDropRemovedRows, ppExtraCopies, ppFaceRows, ppMergeReadBack, ppLanguage, ppNotionLists, ppOptionRows, ppOrderCheck, ppPartialMatches, ppSearchMode, ppSearchRows, PP_SEARCH_CAP, ppRemovedVerification, ppReviewLabel, ppSaveRows, ppSavedVerification, ppSnapshotSummary, ppUpdatePlan, ppWithLocationWarnings, PP_STORE_LANGUAGES, type PpIndexLoad, ppVerdict, ppTitleWithoutCode, ppUnclaimedRows, NO_MAGENTO_FACE, LIST_READ_WARNING, ppListFresh, ppConfirmGate, ppConfirmedChanged, ppSummarize, type PpVerdictInput, ppFormProtected } from './ppPreviewModel';
import { PpBatchWork, ppBatchCounts, ppPreviewBatchResult, PP_BATCH_RUN_CAP, ppAttentionResult, type PpBatchResult, type PpBatchStatus, type PpBatchSummary, type PpBatchRun } from './PpBatchWork';
import { ppPlanFaces } from './ppReconcileModel';
import { PpCopyBatch, type PpCopyIncoming } from './PpCopyBatch';
import { PpMigration } from './PpMigration';
import { PpRun } from './PpRun';

// Apply, Save, Remove and Order are switched off in this build; Preview keeps working.
const writesOff = !PP_WRITES_ENABLED;
export const PP_WRITES_OFF_NOTE = 'Apply and Save are switched off in this version (preview only).';

export { ppVerdict, ppTitleWithoutCode, type PpVerdictInput };
const sameEverywhere = (values: string[]): boolean => values.every(value => value === values[0]);

const show = (value: unknown): string => value === undefined || value === null ? 'Unknown / not supplied' : JSON.stringify(value, null, 2);
const time = (value: string | number | undefined | null): string => value == null ? 'Unknown' : new Date(value).toLocaleString();
type PpListRecordOf = NonNullable<PpListResponse['records']>[number];
type PpListPreview =
  | { kind: 'blocked'; reason: string }
  | { kind: 'failed'; reason: string }
  | { kind: 'notion'; reason: string; desired: PpCatalogResponse }
  | { kind: 'ok'; desired: PpCatalogResponse; record: PpListRecordOf; snapshot: ReturnType<typeof ppListSnapshot>; status: 'ok' | 'partial'; readAt: number; host: string | undefined; reason: string };
/**
 * The list match and the Notion read for one code, shared by the Single and the Batch screens. Read
 * only and sequential: it touches no page state, and it never guesses a record (several records, no
 * record and protected codes stop with their reason). Returns null when the caller is no longer current.
 */
async function ppPreviewFromList(row: PpCatalogIndexRow, problem: string | null | undefined, list: PpListResponse | null,
  labelEntries: Array<{ id: string; label: string }> | null, alive: () => boolean): Promise<PpListPreview | null> {
  const code = row.code ?? '';
  const business = ppBusinessCode(row.code);
  if (problem) return { kind: 'blocked', reason: 'Review the chosen Notion record first.' };
  if (business && PROTECTED_PP_CODE_LIST.includes(business)) return { kind: 'blocked', reason: ppListRefusal(business) };
  if (!list || list.status !== 'ok') return { kind: 'blocked', reason: list?.reason ?? 'The Magento list is not read.' };
  const found = ppListMatch(list.records ?? [], row.code);
  if (found.status === 'duplicate') return { kind: 'blocked', reason: 'PP ' + business + ' has ' + found.records.length + ' Magento records (' + found.records.map(record => record.entityId).join(', ') + '). Needs review: no record is chosen for you.' };
  const record = found.records[0];
  if (found.status !== 'one' || !record) return { kind: 'blocked', reason: 'No Magento record is labelled AS>PP' + (business ?? '').padStart(4, '0') + '. Needs review.' };
  const hit = ppListProtected(record);
  if (hit) return { kind: 'blocked', reason: ppListRefusal(hit) };
  let parsed;
  try { parsed = PpCatalogResponseSchema.safeParse(await chrome.runtime.sendMessage({ type: 'FETCH_PP_PREVIEW_CATALOG', code })); }
  catch { return alive() ? { kind: 'failed', reason: 'Preview failed. Retry.' } : null; }
  if (!alive()) return null;
  if (!parsed.success || parsed.data.code !== code || (parsed.data.definition &&
    (parsed.data.definition.pageId !== row.pageId || parsed.data.definition.code !== code))) return { kind: 'failed', reason: 'Notion record mismatch. Preview again.' };
  const desired = ppWithLocationWarnings(parsed.data);
  if (!['found', 'partial'].includes(desired.status) || !desired.definition) return { kind: 'notion', desired, reason: desired.reason };
  const readAt = list.readAt!;
  const snapshot = ppListSnapshot(record, labelEntries, readAt);
  return { kind: 'ok', desired, record, snapshot, status: snapshot.status === 'ok' ? 'ok' : 'partial', readAt, host: list.host, reason: list.reason };
}
/** Which side was read only partly, in plain words; empty when both were complete. */
const ppPartialNote = (magento: boolean, notion: boolean): string => magento && notion ? 'Magento and Notion read partly' : magento ? 'Magento read partly' : notion ? 'Notion read partly' : '';
const batchSummaryOf = (summary: ReturnType<typeof ppSummarize>): PpBatchSummary => ({ missing: summary.plan?.add ?? 0, present: summary.plan?.present ?? 0, review: summary.plan?.review ?? 0,
  extras: summary.unclaimed.length, verdictOk: summary.verdict.ok, verdictText: summary.verdict.text });
/** One of the four numbered, foldable steps of the PP Preview page. */
function Step({ n, title, open, onToggle, children }: { n: number; title: string; open: boolean; onToggle: (open: boolean) => void; children?: ComponentChildren }) {
  return <details class="db-disclosure db-stepblock" open={open} onToggle={event => onToggle((event.currentTarget as HTMLDetailsElement).open)}>
    <summary><span class="db-step">{n}</span> {title}</summary>
    {children}
  </details>;
}
interface PreviewRequest { id: string; stopped: boolean; cancellation?: Promise<PpFreshFormResponse | null> }

export function PpPreview() {
  const [index, setIndex] = useState<PpIndexLoad>(PP_NOT_LOADED);
  const [loading, setLoading] = useState(false), [filter, setFilter] = useState('');
  const [checked, setChecked] = useState<string[]>([]), [activeId, setActiveId] = useState('');
  // Rows the Migration list hands to the copy card; the copy card checks and confirms them itself.
  const [sentRows, setSentRows] = useState<PpCopyIncoming | null>(null), [taken, setTaken] = useState<{ id: number; note: string } | null>(null);
  const [entityId, setEntityId] = useState(''), [paired, setPaired] = useState(false);
  const [referenceSource, setReferenceSource] = useState<PpReferenceSource>('options-grid');
  const [connection, setConnection] = useState<PpConnectionResponse | null>(null);
  const [selection, setSelection] = useState<PpSourceSelection | undefined>();
  const [checking, setChecking] = useState(false);
  const [busy, setBusy] = useState(false), [notice, setNotice] = useState(PP_NEUTRAL_NOTICE);
  const [helper, setHelper] = useState<PpFreshFormState>({ status: 'idle' });
  const [result, setResult] = useState<{ desired: PpCatalogResponse; current?: PpFreshFormResponse } | null>(null);
  const [applyState, setApplyState] = useState<{ phase: 'idle' | 'confirming' | 'applying' | 'done'; kind?: 'add' | 'remove' | 'order' | 'rebuild'; response?: ApplyPpPlanResponse; error?: string }>({ phase: 'idle' });
  const [removeIds, setRemoveIds] = useState<string[]>([]);
  const [removed, setRemoved] = useState<Array<{ magentoFace: string; technique: string; catalogueId: string }>>([]);
  // Per-code outcome of the batch queue. Only the Single screen writes it, so the queue shows
  // real progress while the batch screen itself still sends nothing to Magento or Notion.
  const [batchResults, setBatchResults] = useState<Record<string, PpBatchResult>>({});
  // Set when the preview is showing the saved record's read-back instead of a fresh form load.
  const [readBackAt, setReadBackAt] = useState<number | null>(null);
  const [readBackSource, setReadBackSource] = useState<'form' | 'stored' | null>(null);
  // The rows the last change handled. The plan is re-based on the read-back, so saving has to keep
  // its own record of what was applied.
  const [appliedRows, setAppliedRows] = useState<Array<{ face: string; magentoFace: string; technique: string; catalogueId: string }>>([]);
  const [saveState, setSaveState] = useState<{ phase: 'idle' | 'confirming' | 'saving' | 'done'; response?: SavePpFormResponse; error?: string }>({ phase: 'idle' });
  const [sortCopy, setSortCopy] = useState('');
  // The Magento list read is the default; the old helper-tab form read stays behind a fallback.
  const [readMode, setReadMode] = useState<'list' | 'form'>('list');
  // The list and the label catalogue live in this page's memory for the session only.
  const [list, setList] = useState<PpListResponse | null>(null), [listing, setListing] = useState(false);
  // Labels belong to the host they were read on; another host's ids may differ.
  const [labels, setLabels] = useState<{ host: string; entries: Array<{ id: string; label: string }> | null; reason: string } | null>(null);
  // The record the operator confirmed for the picked code; any target change clears it.
  const [confirmedId, setConfirmedId] = useState('');
  const [confirmedLabel, setConfirmedLabel] = useState('');
  // Step 1 folds once a PP is picked; "Change PP" opens it again.
  const [pickerOpen, setPickerOpen] = useState(true);
  // The four steps fold; only the step in use is open, and any step can be opened or closed by hand.
  const [steps, setSteps] = useState<Record<number, boolean>>({ 1: true, 2: false, 3: false, 4: false });
  const toggleStep = (n: number, value: boolean): void => setSteps(previous => previous[n] === value ? previous : { ...previous, [n]: value });
  const openStep = (n: number): void => setSteps(previous => previous[n] ? previous : { ...previous, [n]: true });
  const focusStep = (n: number): void => setSteps({ 1: n === 1, 2: n === 2, 3: n === 3, 4: n === 4 });
  // "Preview all": one summary per previewed code, and the state of the run that made them.
  const [batchSummaries, setBatchSummaries] = useState<Record<string, PpBatchSummary>>({});
  const [run, setRun] = useState<PpBatchRun | null>(null);
  const runJob = useRef<{ stopped: boolean } | null>(null);
  const listJob = useRef<object | null>(null);
  const mounted = useRef(true), generation = useRef(0);
  const catalogueJob = useRef<{ stopped: boolean; timedOut: boolean; timer?: ReturnType<typeof setTimeout> } | null>(null);
  const previewJob = useRef<PreviewRequest | null>(null);
  const helperGeneration = useRef(0);
  const helperRequest = useRef<string | undefined>(undefined);
  const problems = catalogProblems(index.rows);
  // The picked record is independent of the ticks, which only build the Batch queue.
  const chosen = activeId ? index.rows.find(row => row.pageId === activeId) : undefined;
  const chosenProblem = problems[index.rows.findIndex(row => row === chosen)];
  // List read: exactly one Magento record per code, else it stops at "needs review".
  const chosenCode = chosen ? ppBusinessCode(chosen.code) : null;
  const match = readMode === 'list' && chosen && list?.status === 'ok' ? ppListMatch(list.records ?? [], chosen.code) : null;
  const matchRecord = match?.status === 'one' ? match.records[0] : undefined;
  const protectedHit = chosenCode && PROTECTED_PP_CODE_LIST.includes(chosenCode) ? chosenCode : matchRecord ? ppListProtected(matchRecord) : null;
  // The old form path: a protected Notion code or entity id never opens a helper tab or reads Notion.
  const formProtected = readMode === 'form' ? ppFormProtected(chosen?.code, entityId) : null;
  const search = ppSearchRows(index.rows, filter, PP_SEARCH_CAP), visible = search.shown;
  const searchMode = ppSearchMode(filter);
  // The single Tab stop of the step 1 table: the picked row if visible, else the first pickable one.
  const rovingId = visible.some(entry => entry.row.pageId === activeId && !problems[entry.position]) ? activeId
    : visible.find(entry => entry.row.pageId && !problems[entry.position])?.row.pageId;
  const partialHidden = ppPartialMatches(index.rows, filter);
  const searchHint = searchMode === 'exact-code' && partialHidden ? `${partialHidden} partial match(es) hidden; type part of the title to see them.` : '';

  const rememberCleanup = (response: PpFreshFormResponse | null, requestId: string): void => {
    if (!mounted.current || !response || response.requestId !== requestId || helperRequest.current !== requestId) return;
    helperGeneration.current++;
    if (response.cleanup === 'failed') {
      helperRequest.current = response.cleanupRequestId ?? response.requestId;
      setHelper({ status: 'cleanup-failed', requestId: helperRequest.current, leftoverTabId: response.leftoverTabId });
    }
    else if (response.cleanup === 'closed' || response.status === 'cancelled') setHelper(previous =>
      !previous.requestId || previous.requestId === response.requestId ? { status: 'idle' } : previous);
  };
  // The background names a kept unsaved helper form, so the view asks again after any reply that can
  // leave one (Apply, Save, a preview refused as busy) instead of assuming the helper is idle.
  const syncHelper = async (): Promise<void> => {
    const version = helperGeneration.current;
    try {
      const state = await chrome.runtime.sendMessage({ type: 'GET_PP_FRESH_FORM_STATE' }) as PpFreshFormState;
      if (mounted.current && version === helperGeneration.current && state && ['idle', 'reading', 'cleanup-failed', 'unsaved-form'].includes(state.status)) {
        helperRequest.current = state.requestId; setHelper(state);
      }
    } catch { /* the next read or Stop checks the helper again */ }
  };
  const cancelPreview = (job: PreviewRequest): Promise<PpFreshFormResponse | null> => {
    if (!job.cancellation) {
      job.cancellation = chrome.runtime.sendMessage({ type: 'CANCEL_PP_FRESH_FORM', requestId: job.id }).then((response: PpFreshFormResponse) => {
        rememberCleanup(response, job.id); return response;
      }, () => {
        if (mounted.current && helperRequest.current === job.id) setNotice('Stop not confirmed. Wait for the helper read, then check cleanup.');
        return null;
      });
    }
    return job.cancellation;
  };
  const stopPreview = (): void => {
    const job = previewJob.current;
    if (job) {
      job.stopped = true;
      void cancelPreview(job);
    }
  };
  // A new record or entity ID drops the preview, the pairing and the connection verdict, but keeps
  // the address source and the chosen tab: the next check re-validates that tab's token for the
  // new ID, and a tab that no longer qualifies is dropped there (checkConnection).
  const invalidateTarget = (): void => {
    generation.current++; setResult(null); setApplyState({ phase: 'idle' }); setSaveState({ phase: 'idle' }); setPaired(false); setConnection(null); setConfirmedId(''); setConfirmedLabel('');
    // Removal ticks and the removal record belong to the previous preview, so they are dropped
    // with it instead of being checked against a different record's read-back.
    setRemoveIds([]); setRemoved([]); setReadBackAt(null); setAppliedRows([]); stopPreview();
    // Only a preview that existed can be stale; otherwise drop an older failure or pairing notice.
    setNotice(result ? 'Selection changed. The preview is stale; pair and preview again.' : PP_NEUTRAL_NOTICE);
  };
  const invalidate = (): void => { invalidateTarget(); setSelection(undefined); };
  // The entity ID belongs to one record, so picking another record clears it with the pairing.
  const pickRecord = (pageId: string): void => {
    focusStep(3);
    if (pageId === activeId) return;
    invalidateTarget(); setActiveId(pageId); setEntityId(''); setPickerOpen(false);
    // One click: with Apply and Save off there is nothing to confirm, so the preview starts at once.
    const row = index.rows.find(entry => entry.pageId === pageId);
    if (row && readMode === 'list' && writesOff && !problems[index.rows.indexOf(row)]) void previewRow(row, false);
  };
  useEffect(() => {
    mounted.current = true;
    const version = helperGeneration.current;
    void chrome.runtime.sendMessage({ type: 'GET_PP_FRESH_FORM_STATE' }).then(state => {
      if (mounted.current && version === helperGeneration.current && state && ['idle', 'reading', 'cleanup-failed', 'unsaved-form'].includes(state.status)) {
        helperRequest.current = state.requestId; setHelper(state);
      }
    }).catch(() => { if (mounted.current) setNotice('Helper status unknown. A new read still checks the helper.'); });
    return () => {
      mounted.current = false; generation.current++;
      if (catalogueJob.current) { catalogueJob.current.stopped = true; clearTimeout(catalogueJob.current.timer); }
      stopPreview();
    };
  }, []);
  useEffect(() => {
    const valid = new Set(index.rows.filter((row, i) => row.pageId && !problems[i]).map(row => row.pageId!));
    setChecked(previous => previous.filter(id => valid.has(id)));
    if (activeId && !valid.has(activeId)) { invalidate(); setActiveId(''); setEntityId(''); }
  }, [index.rows]);

  const load = async (): Promise<void> => {
    if (catalogueJob.current) { catalogueJob.current.stopped = true; clearTimeout(catalogueJob.current.timer); }
    const job = { stopped: false, timedOut: false }; catalogueJob.current = job;
    invalidate(); setChecked([]); setActiveId(''); setEntityId('');
    setIndex({ rows: [], coverage: 'partial', reason: 'Loading summaries. Catalogue completeness is not established.' }); setLoading(true);
    const timer = setTimeout(() => {
      job.stopped = true; job.timedOut = true;
      if (mounted.current && catalogueJob.current === job) {
        setLoading(false); setIndex(previous => ({ ...previous, coverage: 'partial', reason: 'Catalogue time limit reached. Coverage is incomplete; an in-flight request may finish.' }));
      }
    }, 60_000);
    catalogueJob.current.timer = timer;
    try {
      const response = await loadPpIndex(cursor => chrome.runtime.sendMessage({ type: 'FETCH_PP_CATALOG_INDEX_PAGE', ...(cursor ? { cursor } : {}) }),
        (rows, checkedAt) => { if (mounted.current && catalogueJob.current === job && !job.stopped) setIndex({ rows, checkedAt, coverage: 'partial', reason: 'Loading summaries. Coverage and uniqueness are incomplete.' }); },
        () => !mounted.current || catalogueJob.current !== job || job.stopped);
      if (mounted.current && catalogueJob.current === job) setIndex(job.timedOut ? { ...response, coverage: 'partial', reason: 'Catalogue time limit reached. Coverage is incomplete.' } : response);
    } finally {
      clearTimeout(timer);
      if (catalogueJob.current === job) { catalogueJob.current = null; if (mounted.current) setLoading(false); }
    }
  };
  const stopLoad = (): void => {
    if (catalogueJob.current) { catalogueJob.current.stopped = true; clearTimeout(catalogueJob.current.timer); }
    setLoading(false); setIndex(previous => ({ ...previous, coverage: 'cancelled', reason: 'Catalogue load stopped. An in-flight request may finish; no further pages will be requested.' }));
  };
  const stopOrClose = async (): Promise<void> => {
    generation.current++; setResult(null);
    if (previewJob.current) { stopPreview(); setNotice('Stopping preview. Waiting for the helper tab to close.'); return; }
    if (helper.requestId) {
      setBusy(true);
      try {
        const response = await chrome.runtime.sendMessage({ type: 'CANCEL_PP_FRESH_FORM', requestId: helper.requestId });
        rememberCleanup(response, helper.requestId);
        if (mounted.current) setNotice(response?.reason ?? 'Check helper cleanup status.');
        await syncHelper();
      }
      catch { setNotice('Helper cleanup not confirmed. Check the helper tab.'); }
      finally { if (mounted.current) setBusy(false); }
    }
  };
  // `tab` is passed when a tab pick starts the check, because the state update has not landed
  // yet. That check keeps the tab list on screen (status `changed`) so the picker keeps its place.
  const checkConnection = async (tab: PpSourceSelection | undefined = selection, keepTabs = false): Promise<void> => {
    const version = ++generation.current;
    setChecking(true); setResult(null); setPaired(false); stopPreview();
    setConnection(previous => keepTabs && previous ? { ...previous, status: 'changed', reason: 'Tab choice changed. Checking the connection again.' } : null);
    try {
      const response = await chrome.runtime.sendMessage({ type: 'CHECK_PP_CONNECTION', entityId, referenceSource, selection: tab }) as PpConnectionResponse;
      if (!mounted.current || version !== generation.current) return;
      if (!response || !Array.isArray(response.tabs) || typeof response.reason !== 'string') { setConnection(null); setNotice('Invalid connection reply. Retry.'); return; }
      setConnection(response);
      if (tab && !response.tabs.some(entry => entry.tabId === tab.tabId && entry.selectionToken === tab.selectionToken)) setSelection(undefined);
      if (response.status === 'ready' && !tab && response.tabs.length === 1 && referenceSource !== 'current-draft') setSelection(response.tabs[0]);
    } catch { if (mounted.current && version === generation.current) setNotice('Connection check failed. Retry.'); }
    finally { if (mounted.current) setChecking(false); }
  };
  const read = async (): Promise<void> => {
    if (readMode === 'form' && formProtected) { setResult(null); setNotice(ppListRefusal(formProtected)); return; }
    if (connection?.status !== 'ready' || !selection || checking || previewJob.current || busy || !chosen || chosenProblem || !paired || !/^[1-9]\d{0,15}$/.test(entityId) || helper.status !== 'idle') return;
    const request = ++generation.current;
    // The queue entry belongs to the record this read runs for, not to whatever is selected later.
    const batchId = chosen.pageId;
    const job: PreviewRequest = { id: crypto.randomUUID(), stopped: false }; previewJob.current = job;
    setBusy(true); setResult(null); setApplyState({ phase: 'idle' }); setReadBackAt(null);
    // A fresh read replaces the rows these ticks referred to, so stale ticks cannot be sent
    // against a different set of rows.
    setRemoveIds([]); setRemoved([]); setAppliedRows([]);
    setNotice('Reading Notion and Magento together.');
    const current = (): boolean => mounted.current && previewJob.current === job && request === generation.current && !job.stopped;
    helperRequest.current = job.id; helperGeneration.current++; setHelper({ status: 'reading', requestId: job.id });
    // The two reads are independent, so the Magento form loads while Notion is still being read
    // instead of waiting for it. A rejected or abandoned read cancels the helper job.
    const formRequest = chrome.runtime.sendMessage({ type: 'READ_PP_FRESH_FORM', requestId: job.id, entityId, referenceSource, selection })
      .then((value: unknown) => value, () => null);
    let completed = false;
    try {
      const parsed = PpCatalogResponseSchema.safeParse(await chrome.runtime.sendMessage({ type: 'FETCH_PP_PREVIEW_CATALOG', code: chosen.code }));
      if (!current()) return;
      if (!parsed.success || parsed.data.code !== chosen.code || (parsed.data.definition &&
        (parsed.data.definition.pageId !== chosen.pageId || parsed.data.definition.code !== chosen.code))) {
        setNotice('Notion record mismatch. Magento read cancelled; preview again.'); return;
      }
      const desired = ppWithLocationWarnings(parsed.data);
      if (!['found', 'partial'].includes(desired.status) || !desired.definition) {
        setResult({ desired }); setNotice(desired.reason); return;
      }
      const response = await formRequest as PpFreshFormResponse;
      if (!response) { setNotice("Magento didn't answer. Check the helper, then retry."); return; }
      rememberCleanup(response, job.id);
      if (!current()) return;
      if (!response || response.source !== (referenceSource === 'current-draft' ? 'current-open-page-draft' : 'fresh-magento-form-load') || response.requestId !== job.id || response.entityId !== entityId ||
        !['ok', 'partial', 'cancelled', 'busy', 'invalid', 'unavailable', 'auth', 'cleanup-failed'].includes(response.status) ||
        typeof response.reason !== 'string' || !['closed', 'failed', 'not-created'].includes(response.cleanup)) {
        setNotice('Invalid Magento reply. Check the helper, then retry.'); return;
      }
      if (response.reference && response.reference.kind !== referenceSource) { setNotice('Address source mismatch. Snapshot rejected; check the connection, then preview again.'); return; }
      if ((['ok', 'partial'].includes(response.status) && (!response.snapshot || response.snapshot.status !== response.status ||
        typeof response.readAt !== 'number' || !Number.isFinite(response.readAt))) ||
        (response.snapshot && (!isPpDraftScanResponse(response.snapshot) || response.snapshot.entityId !== entityId ||
        String(response.snapshot.providerEntityId) !== entityId ||
        response.snapshot.routePath !== '/toogas_attributesetcustomoptions/attributesetcustomoptions/edit/attributesetcustomoptions_id/' + entityId))) {
        setNotice('Magento snapshot did not match the target. Rejected; check the entity ID and tab.'); return;
      }
      if (response.cleanup !== 'failed') setHelper({ status: 'idle' });
      // A busy refusal can mean a kept unsaved form: show it, so Stop can close it in this view.
      if (response.status === 'busy') void syncHelper();
      const named = response.snapshot ? protectedPpInSnapshot(response.snapshot) : null;
      if (named) { setResult(null); setNotice(ppListRefusal(named)); return; }
      completed = true;
      setResult({ desired, current: response });
      if (['ok', 'partial'].includes(response.status)) {
        rememberPreview(batchId, ppPartialNote(response.status === 'partial', desired.status === 'partial'));
      }
      setNotice(referenceSource === 'current-draft' ? 'Manual pairing only. This is the open draft, with unsaved edits. Source changes need a new preview.' : 'Manual pairing only. Fresh form load, not a saved-server snapshot. Source changes need a new preview.');
    } catch {
      if (current()) setNotice('Preview failed. Retry.');
    }
    finally {
      if (!completed) {
        const cancellation = cancelPreview(job);
        const response = await formRequest as PpFreshFormResponse | null;
        rememberCleanup(response, job.id);
        rememberCleanup(await cancellation, job.id);
        // Either reply can carry a failed close. A late successful read must not hide it.
        if (response?.cleanup === 'failed') rememberCleanup(response, job.id);
      }
      if (previewJob.current === job) {
        previewJob.current = null;
        if (mounted.current) {
          setBusy(false);
          if (job.stopped) setNotice('Preview stopped. Check helper cleanup, then retry.');
        }
      }
    }
  };
  // The old form read and the list read never share a target: switching drops it.
  const switchMode = (next: 'list' | 'form'): void => {
    if (next === readMode) return;
    invalidate(); setEntityId(''); setReadMode(next);
  };
  const keepList = (response: PpListResponse): void => {
    setList(response);
    if (response.status === 'ok' && response.host && response.catalogue) setLabels({ host: response.host, entries: response.catalogue.entries ?? null, reason: response.catalogue.reason });
  };
  // Labels are read once per host: the background skips them only for the host they came from.
  const listMessage = () => ({ type: 'READ_PP_LIST', catalogue: true, ...(labels?.entries ? { labelsFor: labels.host } : {}) });
  // One read of Magento's own PP list from an open admin tab. A new list drops any confirmation.
  const readList = async (): Promise<void> => {
    if (listing || busy) return;
    invalidateTarget();
    const job = {}; listJob.current = job;
    setListing(true); setNotice('Reading the Magento PP list.');
    try {
      const response: unknown = await chrome.runtime.sendMessage(listMessage());
      if (!mounted.current || listJob.current !== job) return;
      if (!isPpListResponse(response)) { setList(null); setNotice('Invalid Magento list reply. Retry.'); return; }
      keepList(response);
      setNotice(response.status === 'ok' ? 'Magento list read.' : response.reason);
    } catch { if (mounted.current && listJob.current === job) setNotice('The Magento list read failed. Retry.'); }
    finally { if (listJob.current === job) { listJob.current = null; if (mounted.current) setListing(false); } }
  };
  const labelsFor = (reply: PpListResponse): Array<{ id: string; label: string }> | null =>
    reply.catalogue?.entries ?? (labels && labels.host === reply.host ? labels.entries : null);
  // One read of the list; the reply is kept for the session. Null when it fails or is not a list reply.
  const fetchList = async (): Promise<PpListResponse | null> => {
    try {
      const response: unknown = await chrome.runtime.sendMessage(listMessage());
      if (!mounted.current) return null;
      if (!isPpListResponse(response)) { setList(null); return null; }
      keepList(response); return response;
    } catch { return null; }
  };
  // Preview one code: the list read is reused while it is fresh (or read when asked to refresh), the
  // record is matched by label, and Notion is read. Nothing is guessed and nothing is written.
  const previewRow = async (row: PpCatalogIndexRow, refresh: boolean): Promise<void> => {
    const request = ++generation.current;
    const job = {}; listJob.current = job;
    const problem = problems[index.rows.indexOf(row)];
    setBusy(true); setResult(null); setApplyState({ phase: 'idle' }); setReadBackAt(null); setRemoveIds([]); setRemoved([]); setAppliedRows([]);
    setNotice('Reading Notion and the Magento list.');
    const current = (): boolean => mounted.current && request === generation.current && listJob.current === job;
    try {
      let use: PpListResponse | null = !refresh && ppListFresh(list) ? list : null;
      if (!use) {
        setListing(true);
        use = await fetchList();
        if (!current()) return;
        if (!use) { setNotice('The Magento list read failed. Retry.'); return; }
      }
      const out = await ppPreviewFromList(row, problem, use, labelsFor(use), current);
      if (!out || !current()) return;
      if (out.kind === 'blocked' || out.kind === 'failed') {
        setConfirmedId(''); setConfirmedLabel(''); setNotice(out.reason);
        // A code the list cannot preview gets a flagged row with the reason (never over a finished one).
        if (out.kind === 'blocked' && row.pageId) { const id = row.pageId; setBatchSummaries(previous => { const next = { ...previous }; delete next[id]; return next; }); setBatchResults(previous => { const next = ppAttentionResult(previous[id], out.reason, Date.now()); return next ? { ...previous, [id]: next } : previous; }); }
        return;
      }
      if (out.kind === 'notion') { setResult({ desired: out.desired }); setNotice(out.reason); return; }
      // With Apply and Save on, the record the operator confirmed must still be the one found.
      if (!writesOff && ppConfirmedChanged(confirmedId, confirmedLabel, out.record)) { setConfirmedId(''); setConfirmedLabel(''); setNotice('The Magento list changed for this PP. Confirm the record again.'); return; }
      setEntityId(out.record.entityId);
      if (row.pageId) { const id = row.pageId; const sum = ppSummarize(out.desired, out.status, out.snapshot); setBatchSummaries(previous => ({ ...previous, [id]: batchSummaryOf(sum) })); }
      setResult({ desired: out.desired, current: { source: 'magento-options-list', requestId: crypto.randomUUID(), entityId: out.record.entityId, status: out.status,
        reason: out.reason, cleanup: 'not-created', host: out.host, readAt: out.readAt, snapshot: out.snapshot } });
      rememberPreview(row.pageId, ppPartialNote(out.status === 'partial', out.desired.status === 'partial'));
      setNotice('Magento list (saved data) and Notion read now. Previewing changes nothing.');
    } catch { if (current()) setNotice('Preview failed. Retry.'); }
    finally { if (listJob.current === job) { listJob.current = null; if (mounted.current) { setBusy(false); setListing(false); } } }
  };
  // Batch "Preview all": the queued codes one after the other, from one list read, with no Single state touched.
  // The Copy section's "Preview PP N": the existing preview against Notion, once the catalogue has the code.
  const previewCode = (code: string): string => {
    const row = index.rows.find(item => ppBusinessCode(item.code ?? '') === code);
    openStep(3);
    if (!row) return `Load the PP catalogue, then preview PP${code}. Notion may not have it yet.`;
    void previewRow(row, true); return '';
  };
  const previewAll = async (): Promise<void> => {
    if (runJob.current) return;
    const queue = index.rows.filter(row => row.pageId && checked.includes(row.pageId) && batchResults[row.pageId]?.status !== 'skipped').slice(0, PP_BATCH_RUN_CAP);
    if (!queue.length) return;
    const job = { stopped: false }; runJob.current = job;
    let done = 0; let endNote = '';
    const alive = (): boolean => mounted.current && !job.stopped;
    setPickerOpen(false);
    setBatchSummaries(previous => { const next = { ...previous }; for (const row of queue) delete next[row.pageId!]; return next; });
    setRun({ running: true, done: 0, total: queue.length, current: queue[0]!.code, note: '' });
    try {
      let use: PpListResponse | null = ppListFresh(list) ? list : null;
      for (const row of queue) {
        if (!alive()) break;
        setRun({ running: true, done, total: queue.length, current: row.code, note: '' });
        // A run that outlasts the cached list reads it again, never in parallel with a code.
        if (!ppListFresh(use)) {
          use = await fetchList(); if (!alive()) break;
          // A list that is not ok (signed out, blocked) ends the run once: no per-code reads, no code flagged.
          if (!use || use.status !== 'ok') { endNote = use ? 'Stopped: ' + use.reason : 'The Magento list read failed.'; break; }
        }
        const out = await ppPreviewFromList(row, problems[index.rows.indexOf(row)], use, labelsFor(use!), alive);
        if (!out || !alive()) break;
        const id = row.pageId!;
        if (out.kind === 'ok') {
          const summary = ppSummarize(out.desired, out.status, out.snapshot);
          setBatchSummaries(previous => ({ ...previous, [id]: batchSummaryOf(summary) }));
          rememberPreview(id, ppPartialNote(out.status === 'partial', out.desired.status === 'partial'));
        } else {
          setBatchSummaries(previous => { const next = { ...previous }; delete next[id]; return next; });
          setBatchResults(previous => ppAttentionResult(previous[id], out.reason, Date.now()) ? { ...previous, [id]: ppAttentionResult(previous[id], out.reason, Date.now())! } : previous);
        }
        done += 1;
      }
    } catch { /* the run ends; the queue keeps what was recorded */ }
    finally {
      runJob.current = null;
      if (mounted.current) setRun({ running: false, done, total: queue.length, current: null, note: endNote || (job.stopped ? 'Stopped.' : 'Finished.') });
    }
  };
  // Ticks only build the Batch queue; they never change the picked record.
  const setRow = (row: PpCatalogIndexRow, value: boolean): void => {
    if (!row.pageId) return;
    setChecked(previous => value ? [...new Set([...previous, row.pageId!])] : previous.filter(id => id !== row.pageId));
  };
  const rememberBatch = (pageId: string | null | undefined, status: PpBatchStatus, note: string): void => {
    if (!pageId) return;
    setBatchResults(previous => ({ ...previous, [pageId]: { status, note, at: Date.now() } }));
  };
  // Recorded only while Apply and Save are off, and never over a saved code (ppPreviewBatchResult).
  const rememberPreview = (pageId: string | null | undefined, note: string): void => {
    if (!pageId) return;
    setBatchResults(previous => {
      const next = ppPreviewBatchResult(previous[pageId], note, Date.now());
      return next ? { ...previous, [pageId]: next } : previous;
    });
  };
  const applyPlan = async (kind: 'add' | 'remove' | 'order' | 'rebuild' = 'add'): Promise<void> => {
    if (writesOff || !plan || busy || applyState.phase === 'applying' || helper.status !== 'idle' || referenceSource === 'current-draft' || form?.source === 'magento-options-list') return;
    // The queue entry belongs to the record this run works on, not to whatever is selected later.
    const batchId = chosen?.pageId;
    // Order and rebuild modes name every row the plan can identify, in Notion order, so the lane
    // can place / remove-and-re-add the existing rows without adding new ones.
    const rows = kind === 'add'
      ? plan.rows.filter(row => row.action === 'add' && row.catalogueId).map(row => ({
        face: row.face, magentoFace: row.magentoFace, technique: row.technique, catalogueId: row.catalogueId,
        // Present rows for the same face and id already account for a stored copy, so the page
        // must not treat that copy as the one this add row is meant to create.
        claimed: plan.rows.filter(other => other.action === 'present' && other.magentoFace === row.magentoFace &&
          other.catalogueId === row.catalogueId).length }))
      : kind === 'remove'
        ? removeRows.map(option => ({ face: option.face, magentoFace: option.face,
          technique: option.label || option.catalogueId, catalogueId: option.catalogueId }))
        : plan.rows.filter(row => row.catalogueId && /^[1-9]\d{0,15}$/.test(row.catalogueId)).map(row => ({
          face: row.face, magentoFace: row.magentoFace, technique: row.technique, catalogueId: row.catalogueId }));
    if (!rows.length) return;
    if (kind === 'remove') setRemoved(rows.map(row => ({ magentoFace: row.magentoFace, technique: row.technique, catalogueId: row.catalogueId })));
    setApplyState({ phase: 'applying', kind }); setSaveState({ phase: 'idle' });
    try {
      // Only this Confirm path sets confirm: true. The background checks it again and refuses
      // PP429 and PP601 on the paired code.
      const response = await chrome.runtime.sendMessage({ type: 'APPLY_PP_PLAN', requestId: crypto.randomUUID(), entityId, referenceSource, selection, rows, mode: kind,
        ppCode: pairedCode, confirm: true }) as ApplyPpPlanResponse;
      if (!mounted.current) return;
      if (!response || response.source !== 'fresh-magento-form' || !Array.isArray(response.results) ||
        !['applied', 'partial', 'failed', 'cancelled', 'invalid', 'unavailable', 'busy', 'auth'].includes(response.status) ||
        typeof response.reason !== 'string') {
        setApplyState({ phase: 'done', error: 'The apply response was invalid. Check the Magento form before saving anything.' }); return;
      }
      setApplyState({ phase: 'done', response });
      if (response.keptOpen || response.status === 'busy') void syncHelper();
      if (['applied', 'partial'].includes(response.status)) openStep(4);
      // What the change handled decides what Save writes, so it is captured before the read-back
      // re-bases the plan. A removal keeps its own list, and an order keeps every row it sent:
      // saving that arrangement writes the whole list, not just the rows that moved.
      setAppliedRows(ppSaveRows(kind, rows, response.results));
      // The fill lane read the form again, so the panel now shows the rows that are on the page
      // instead of the plan it had before the change.
      const filled = response.snapshot;
      if (filled) {
        setReadBackAt(response.readAt ?? Date.now());
        setReadBackSource('form');
        // The snapshot moved the rows, so a tick that used to point at one row could point at
        // another one now.
        setRemoveIds([]);
        setResult(previous => {
          if (!previous?.current) return previous;
          const merged = ppMergeReadBack(previous.current.snapshot, filled);
          return { ...previous, current: { ...previous.current, snapshot: merged, readAt: response.readAt ?? previous.current.readAt } };
        });
      }
      const handled = response.results.filter(result =>
        result.outcome === 'added' || result.outcome === 'removed' || result.outcome === 'ordered').length;
      rememberBatch(batchId, ['applied', 'partial'].includes(response.status) ? 'applied' : 'attention',
        `${kind === 'remove' ? 'Removed' : kind === 'order' ? 'Ordered' : kind === 'rebuild' ? 'Rebuilt' : 'Added'} ${handled} row(s), unsaved.`);
      // The form really lost these rows, so the panel drops them now instead of asking for
      // another full Magento read just to see what was removed.
      if (kind === 'remove') {
        const gone = rows.filter(row => response.results.some(result =>
          result.outcome === 'removed' && result.catalogueId === row.catalogueId && result.face === row.face));
        if (gone.length) setResult(previous => {
          if (!previous?.current?.snapshot) return previous;
          return { ...previous, current: { ...previous.current, snapshot: ppDropRemovedRows(previous.current.snapshot, gone) } };
        });
        setRemoveIds([]);
      }
      // The form now holds the plan order, so the panel shows it without another Magento read.
      if (kind === 'order') {
        // One result per row, in the order the rows were sent, so a repeated technique on one face
        // is matched to its own result. A report of another length cannot be aligned, so nothing
        // is refreshed from it.
        const placed = response.results.length === rows.length
          ? rows.filter((_row, at) => response.results[at]?.outcome === 'ordered')
          : [];
        if (placed.length) setResult(previous => {
          if (!previous?.current?.snapshot) return previous;
          return { ...previous, current: { ...previous.current, snapshot: ppApplyPlannedOrder(previous.current.snapshot, placed) } };
        });
      }
      // Rebuild re-adds in Notion order, so the panel reflects the new order.
      if (kind === 'rebuild') {
        const added = rows.filter(row => response.results.some(result =>
          result.outcome === 'added' && result.catalogueId === row.catalogueId && result.face === row.face));
        if (added.length) setResult(previous => {
          if (!previous?.current?.snapshot) return previous;
          return { ...previous, current: { ...previous.current, snapshot: ppApplyPlannedOrder(previous.current.snapshot, added) } };
        });
      }
    } catch { if (mounted.current) setApplyState({ phase: 'done', error: 'The apply request failed. Check the Magento form before saving anything.' }); }
  };
  const savePlan = async (): Promise<void> => {
    if (writesOff) return;
    const helperTab = applyState.response?.tabId;
    if (!helperTab || !plan || busy || saveState.phase === 'saving') return;
    const batchId = chosen?.pageId;
    // The save lane checks the rows the apply actually handled. An order apply sends the whole
    // ordered list, an add sends the added rows, a rebuild sends the rebuilt (re-added) rows,
    // and a removal sends none: its rows were never added to that form, so asking for them
    // would block the save that persists the removal.
    const appliedMode = applyState.response?.mode;
    // Rows the change actually handled, captured at apply time. The plan is re-based on the
    // read-back, where they are already present, so it cannot supply them any more.
    const rows = appliedMode === 'remove' ? [] : appliedRows;
    if (!rows.length && !removed.length) return;
    setSortCopy(''); setSaveState({ phase: 'saving' });
    try {
      const response = await chrome.runtime.sendMessage({ type: 'SAVE_PP_FORM', requestId: crypto.randomUUID(),
        entityId, tabId: helperTab, rows, arrangement: appliedMode === 'order' ? 'plan' : 'append', ppCode: pairedCode, confirm: true }) as SavePpFormResponse;
      if (!mounted.current) return;
      if (!response || response.source !== 'pp-save' || response.entityId !== entityId || typeof response.reason !== 'string' ||
        !['saved', 'rejected', 'unknown', 'blocked', 'invalid', 'unavailable', 'busy'].includes(response.status)) {
        setSaveState({ phase: 'done', error: 'The save response was invalid. Check the Magento record before pressing Save again.' }); return;
      }
      setSaveState({ phase: 'done', response });
      rememberBatch(batchId, response.status === 'saved' ? 'saved' : 'attention',
        response.status === 'saved' ? 'Saved and read back.' : `Save ${response.status}: ${response.reason}`);
      // The save lane already read the record again, so its snapshot becomes the panel's data:
      // the operator sees the stored state without a second full load.
      const stored = response.snapshot;
      if (stored) {
        setReadBackAt(response.readAt ?? Date.now());
        setReadBackSource('stored');
        setResult(previous => {
          if (!previous?.current) return previous;
          const merged = ppMergeReadBack(previous.current.snapshot, stored);
          return { ...previous, current: { ...previous.current, snapshot: merged, readAt: response.readAt ?? previous.current.readAt } };
        });
      }
      // A saved record has no unsaved helper tab left, so the apply report and its Save section
      // are cleared: pressing Save again would target a closed tab.
      if (response.status === 'saved' && response.keptOpen === false) {
        setApplyState({ phase: 'idle' }); setRemoveIds([]); setRemoved([]); setAppliedRows([]);
      }
      // A save clears the kept form, or keeps it after a refusal: the helper state follows.
      void syncHelper();
    } catch { if (mounted.current) setSaveState({ phase: 'done', error: 'The save request failed. Check the Magento record before pressing Save again.' }); }
  };
  const desired = result?.desired, form = result?.current;
  // The business code of the paired Notion record the plan comes from, sent with Apply and Save.
  const pairedCode = desired?.definition?.code ?? desired?.code ?? chosen?.code ?? '';
  const draft = form && ['ok', 'partial'].includes(form.status) ? form.snapshot : undefined;
  const faces = draft ? ppFaceRows(draft) : [];
  const options = draft ? ppOptionRows(draft) : [];
  const notionLists = desired?.definition ? ppNotionLists(desired.definition) : null;
  const plan = desired && draft ? ppUpdatePlan(desired, draft) : null;
  const order = plan && draft ? ppOrderCheck(plan.rows, draft) : null;
  const summary = draft ? ppSnapshotSummary(draft) : null;
  const languages = PP_STORE_LANGUAGES.filter(([store]) => faces.some(face => face.translations[store] !== undefined));
  const applied = applyState.response && ['applied', 'partial'].includes(applyState.response.status) ? applyState.response : undefined;
  // Read-only account of the order lane, so a failure names its cause instead of needing a guess.
  const orderDiagnostics = applyState.response?.diagnostics as PpOrderDiagnostics | undefined;
  const saved = saveState.response?.snapshot && appliedRows.length
    ? ppSavedVerification(appliedRows, saveState.response.snapshot) : null;
  const removedCheck = saveState.response?.snapshot && removed.length
    ? ppRemovedVerification(removed, saveState.response.snapshot) : null;
  // What the record now holds, compared with the Notion order, not just with the added rows.
  const storedOrder = saveState.response?.snapshot && plan
    ? ppOrderCheck(plan.rows, saveState.response.snapshot) : null;
  // The tick key carries the row position, so one tick is one row even when a face holds the same
  // technique twice. Comparing without the position made every tick match every copy.
  const removeKey = (option: { face: string; catalogueId: string; position: number }): string =>
    option.face + '|' + option.catalogueId + '|' + option.position;
  const removeRows = options.filter(option => removeIds.indexOf(removeKey(option)) !== -1);
  // The rows Notion does not ask for, offered as a tick helper. Nothing is removed by computing
  // them: the operator still confirms the removal and then the save.
  const extraCopies = plan ? ppExtraCopies(plan, options) : [];
  const extraKeys = extraCopies.map(removeKey);
  const confirmRows = applyState.kind === 'remove'
    ? removeRows.map(option => ({ magentoFace: option.face, technique: option.label || option.catalogueId, catalogueId: option.catalogueId }))
    : applyState.kind === 'order' || applyState.kind === 'rebuild'
      ? plan ? plan.rows.filter(row => row.catalogueId && /^[1-9]\d{0,15}$/.test(row.catalogueId))
        .map(row => ({ magentoFace: row.magentoFace, technique: row.technique, catalogueId: row.catalogueId })) : []
      : plan ? plan.rows.filter(row => row.action === 'add' && row.catalogueId)
        .map(row => ({ magentoFace: row.magentoFace, technique: row.technique, catalogueId: row.catalogueId })) : [];
  const { review, unclaimed, verdict } = ppSummarize(desired, form?.status, draft);
  const matchedRows = plan ? plan.rows.filter(row => row.magentoFace !== NO_MAGENTO_FACE) : [];
  const noFaceRows = plan ? plan.rows.filter(row => row.magentoFace === NO_MAGENTO_FACE) : [];
  const catalogueTone = loading ? 'warn' : index.coverage === 'complete' ? 'ok' : index.coverage === 'error' ? 'bad' : 'idle';
  const connectionTone = checking ? 'warn' : connection?.status === 'ready' ? 'ok' : connection ? 'warn' : 'idle';
  const listTone = listing ? 'warn' : list?.status === 'ok' ? 'ok' : list ? 'bad' : 'idle';
  const helperTone = helper.status === 'idle' ? 'ok' : helper.status === 'cleanup-failed' ? 'bad' : 'warn';
  // Why the primary action is still disabled, in the order the operator has to solve it.
  const previewBlocked = readMode === 'list' ? (listing ? 'Wait for the Magento list.'
    : !chosen ? 'Pick a PP row above.'
    : chosenProblem ? 'Review the chosen Notion record first.'
    : list?.status !== 'ok' ? 'Read the Magento list in Match in Magento.'
    : protectedHit ? 'PP' + protectedHit + ' is protected; no preview is offered.'
    : match?.status === 'duplicate' ? 'This PP has several Magento records. Needs review.'
    : !matchRecord ? 'No Magento record for this PP. Needs review.'
    : ppConfirmGate(!writesOff, confirmedId === matchRecord.entityId))
    : checking ? 'Wait for the connection check.'
    : !chosen ? 'Pick a PP row above.'
    : chosenProblem ? 'Review the chosen Notion record first.'
    : formProtected ? 'PP' + formProtected + ' is protected; no preview is offered.'
    : !/^[1-9]\d{0,15}$/.test(entityId) ? 'Enter the Magento entity ID in Point at Magento.'
    : connection?.status !== 'ready' ? (connection ? 'Check the connection in Point at Magento: ' + connection.reason : 'Check the connection in Point at Magento.')
    : !selection ? 'Choose a source tab in Point at Magento.'
    : helper.status !== 'idle' ? 'Close the open helper tab first.'
    : !paired ? 'Tick the pairing box.'
    : '';
  // A queued code the list read cannot preview (protected, several records, no record) is marked
  // "Needs attention" with the reason, so the queue shows why it stays open until it is skipped.
  const batchBlock = readMode !== 'list' || !chosen?.pageId || !checked.includes(chosen.pageId) ? null
    : protectedHit ? ppListRefusal(protectedHit)
      : list?.status !== 'ok' ? null
        : match?.status === 'duplicate' ? 'PP ' + chosenCode + ' has ' + match.records.length + ' Magento records. Needs review.'
          : !matchRecord ? 'No Magento record for this PP. Needs review.' : null;
  useEffect(() => {
    const id = chosen?.pageId;
    if (!id || !batchBlock) return;
    setBatchResults(previous => {
      const old = previous[id];
      if (old && old.status !== 'waiting' && old.status !== 'attention') return previous;
      if (old?.status === 'attention' && old.note === batchBlock) return previous;
      return { ...previous, [id]: { status: 'attention', note: batchBlock, at: Date.now() } };
    });
  }, [chosen?.pageId, batchBlock]);
  // The results table: the ticked codes plus every code a click or a run previewed or flagged.
  const batchRows = index.rows.filter(row => row.pageId && (checked.includes(row.pageId) || batchResults[row.pageId] || batchSummaries[row.pageId]));
  const tickedCount = checked.length;
  return <div class="db-stack">
    <p class="db-note">{writesOff ? PP_WRITES_OFF_NOTE : 'Previewing changes nothing. Apply and Save need your confirmation.'}</p>
    <PpRun />
    {/* Everything one by one: the Migration list, Copy PPs, Apply and Save. Moved here, unchanged. */}
    <details class="db-disclosure"><summary>Details</summary>
    <Step n={1} title="Migration list" open={!!steps[1]} onToggle={value => toggleStep(1, value)}>
    <PpMigration onSend={rows => { focusStep(2); setSentRows(previous => ({ id: (previous?.id ?? 0) + 1, rows })); }}
      sendNote={!sentRows ? '' : taken?.id === sentRows.id ? `Sent to Copy PPs: ${taken.note}` : 'Waiting: Copy PPs is busy.'} />
    </Step>
    <Step n={2} title="Copy PPs" open={!!steps[2]} onToggle={value => toggleStep(2, value)}>
    <PpCopyBatch incoming={sentRows} onReceived={(id, note) => setTaken({ id, note })} onPreview={previewCode} ticked={index.rows.filter(row => row.pageId && checked.includes(row.pageId)).map(row => ppBusinessCode(row.code ?? '')).filter((code): code is string => !!code)} />
    </Step>
    <Step n={3} title="Apply: preview and fill the form" open={!!steps[3]} onToggle={value => toggleStep(3, value)}>
    <section class="db-card">
      <h2>Pick a Notion PP</h2>
      <p class="db-note">Click a PP to preview it, or tick PPs and press Preview ticked.</p>
      <details class="db-disclosure"><summary aria-label="How this works and its limits" title="How this works and its limits">?</summary>
        <ul class="db-pp-list">
          <li>Magento list (default): reads the saved PP list from an open Magento admin tab, one record per code.</li>
          <li>Options Grid: only rows already loaded; freshness is not verified.</li>
          <li>Exact-record: keep one edit tab open. Only its address is copied to a fresh helper; your draft is never read.</li>
          <li>Current draft: select the open edit tab. Unsaved edits are read. The tab is never navigated, reloaded or closed.</li>
          <li>Clicking a result row previews that PP again from the same Magento list read.</li>
          <li>A ready address proves the tab and the entity ID only, not a business-code match.</li>
          <li>Search filters the list only. Digits match the exact code.</li>
          <li>A code is certainly unique only once the catalogue is complete.</li>
          {writesOff ? null : <li>Apply changes a helper form and Save writes the Magento record, each after your confirmation. PP429 and PP601 are always refused.</li>}
        </ul>
      </details>
      <div class="db-actions">
        <button type="button" class="db-btn" disabled={loading} onClick={() => void load()}>Load PP catalogue</button>
        {loading ? <button type="button" class="db-btn" onClick={stopLoad}>Stop catalogue load</button> : null}
        <span class={'db-pill db-pill--' + catalogueTone} role="status" aria-live="polite">{ppCatalogueStatus(index, loading)}</span>
      </div>
      <div class="db-actions">
        <button type="button" class="db-btn db-btn--primary" disabled={!tickedCount || !!run?.running || readMode !== 'list'} onClick={() => void previewAll()}>{'Preview ticked (' + tickedCount + ')'}</button>
        {run?.running ? <button type="button" class="db-btn" onClick={() => { if (runJob.current) runJob.current.stopped = true; }}>Stop</button> : null}
      </div>
      {tickedCount > PP_BATCH_RUN_CAP ? <p class="db-warn">{tickedCount} PPs are ticked; one run previews the first {PP_BATCH_RUN_CAP}.</p> : null}
      {run ? <p class="db-meta" role="status" aria-live="polite">{run.running ? 'Previewing ' + Math.min(run.done + 1, run.total) + ' of ' + run.total + (run.current ? ' · ' + run.current : '') : run.note + ' ' + run.done + ' of ' + run.total + ' checked.'}</p> : null}
      {ppCatalogueReason(index, loading) ? <p class={index.coverage === 'error' ? 'db-warn' : 'db-note'} role={index.coverage === 'error' ? 'alert' : 'status'}>{index.reason}</p> : null}
      <details class="db-disclosure db-pick" open={pickerOpen} onToggle={event => setPickerOpen((event.currentTarget as HTMLDetailsElement).open)}>
        <summary>{run && (run.running || !chosen) ? tickedCount + ' ticked (Change selection)' : chosen ? 'PP ' + chosen.code + ' · ' + ppTitleWithoutCode(chosen.name, chosen.code) + ' (Change PP)' : 'Choose a PP'}</summary>
      <label class="db-field"><span>Search loaded codes or titles</span><input value={filter} onInput={event => setFilter(event.currentTarget.value)} /></label>
      <p class="db-meta">{chosen ? 'Picked ' + chosen.code : 'None picked'} · {checked.length} ticked for Batch{search.matches > visible.length ? ` · showing the first ${visible.length} of ${search.matches}; narrow the search to see the rest` : ''}{searchHint ? ' · ' + searchHint : ''}</p>
      {index.rows.length && index.coverage !== 'complete' ? <p class="db-note">Not yet checked (catalogue incomplete): a code may still repeat.</p> : null}
      <div class="db-table-wrap"><table class="db-table db-table--select"><thead><tr><th scope="col">Batch</th><th scope="col">Exact code</th><th scope="col">Notion title</th><th scope="col">Review</th></tr></thead><tbody>
        {visible.map(({ row, position }) => {
          const selected = !!row.pageId && checked.includes(row.pageId);
          // A problem row has no safe identity, so it can be neither picked nor queued.
          const pickable = !!row.pageId && !problems[position];
          const picked = pickable && row.pageId === activeId;
          return <tr key={row.pageId ?? 'invalid-' + position} class={picked ? 'db-row--selected' : undefined}
            aria-current={picked ? 'true' : undefined}
            // Roving focus: one row is the Tab stop, arrows move between pickable rows.
            tabIndex={pickable ? (row.pageId === rovingId ? 0 : -1) : undefined}
            aria-label={pickable ? 'PP ' + row.code + ' · ' + (row.name ?? '') + (picked ? ', picked' : ', press Enter to pick') : undefined}
            onClick={event => {
              const target = event.target as HTMLElement;
              if (target.closest('input, button, a') || !pickable) return;
              pickRecord(row.pageId!);
            }}
            onKeyDown={event => {
              if (event.target !== event.currentTarget) return;
              if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault();
                const step = (node: Element | null): Element | null => event.key === 'ArrowDown' ? node?.nextElementSibling ?? null : node?.previousElementSibling ?? null;
                let next = step(event.currentTarget);
                while (next && !next.hasAttribute('tabindex')) next = step(next);
                (next as HTMLElement | null)?.focus();
                return;
              }
              if (!pickable || (event.key !== 'Enter' && event.key !== ' ')) return;
              event.preventDefault(); pickRecord(row.pageId!);
            }}>
            <td><input type="checkbox" aria-label={'Queue PP ' + (row.code ?? 'missing code') + ' for Batch'} disabled={!!problems[position]} checked={selected} onChange={event => setRow(row, event.currentTarget.checked)} /></td>
            <td class="db-mono">{row.code === null ? 'Unknown' : row.code}</td><td>{row.name ?? 'Unknown'}{problems[position] ? <em class="db-warn"> {problems[position]}</em> : null}</td>
            <td title={row.reviewStatus ?? undefined}>{ppReviewLabel(row.reviewStatus ?? null).label}</td>
          </tr>;
        })}
      </tbody></table></div>
      {index.rows.length === 0 ? <p class="db-empty">No catalogue rows loaded yet. Press Load PP catalogue.</p>
        : visible.length === 0 ? <p class="db-empty">No loaded record matches this search.</p> : null}
      </details>
    </section>
    <PpBatchWork rows={batchRows} results={batchResults} summaries={batchSummaries} openId={activeId}
      onOpen={row => { if (row.pageId) pickRecord(row.pageId); }}
      onSkip={row => { if (row.pageId) setBatchResults(previous => ({ ...previous, [row.pageId!]: { status: 'skipped', note: 'Skipped by the operator.', at: Date.now() } })); }} />
    {readMode === 'form' ? <>
    <section class="db-card">
      <h2>Point at Magento</h2>
      <label class="db-field"><span>Magento address source</span><select value={referenceSource} onChange={event => { invalidate(); setReferenceSource(event.currentTarget.value as PpReferenceSource); }}>
        <option value="options-grid">Options Grid: loaded results only</option><option value="exact-record">Exact-record edit tab: address for fresh helper</option><option value="current-draft">Read CURRENT DRAFT: selected open edit tab</option>
      </select></label>
      <p class="db-note">{referenceSource === 'options-grid' ? 'Reads loaded Grid rows only. Filter and page it yourself.'
        : referenceSource === 'current-draft' ? 'Select the open edit tab. Unsaved edits are read.' : 'Keep one edit tab open for this entity.'}</p>
      <label class="db-field"><span>Exact Magento custom-option entity ID</span><input inputMode="numeric" value={entityId} maxLength={16} onInput={event => { invalidateTarget(); setEntityId(event.currentTarget.value); }} />
        <em>Not the PP code or Attribute Set ID. Never paste a URL.</em></label>
      <div class="db-actions">
        <button type="button" class="db-btn" disabled={busy || checking || !/^[1-9]\d{0,15}$/.test(entityId)} onClick={() => void checkConnection()}>{checking ? 'Checking connection…' : 'Check Magento connection'}</button>
        <span class={'db-pill db-pill--' + connectionTone}>{checking ? 'Checking' : connection ? 'Magento address ' + connection.status : 'Not checked'}</span>
      </div>
      {selection && !connection && !checking ? <p class="db-note">Kept tab {selection.tabId}. Check the connection again for this entity ID.</p> : null}
      {/* A status pill alone leaves the operator guessing why preview stays blocked. */}
      {connection && connection.status !== 'ready' ? <p class="db-note" role="alert">{connection.reason}</p>
        : null}
      {connection ? <>
        <label class="db-field"><span>Detected source tab</span><em>The tab that holds this entity.</em><select value={selection?.tabId ?? ''} disabled={busy || checking} onChange={event => {
          const tab = connection.tabs.find(entry => String(entry.tabId) === event.currentTarget.value);
          setSelection(tab);
          // Picking a tab re-checks it at once, with the same token checks as the button.
          if (tab && /^[1-9]\d{0,15}$/.test(entityId)) { void checkConnection(tab, true); return; }
          generation.current++; setResult(null); setPaired(false); stopPreview();
          setConnection({ ...connection, status: 'changed', reason: 'Choose a detected tab; the connection is checked again when you pick one.' });
        }}><option value="">Choose a detected tab explicitly</option>{connection.tabs.map(tab => <option key={tab.tabId} value={tab.tabId}>Tab {tab.tabId} · {tab.host} · {tab.kind}{tab.loading ? ' · loading' : ''}</option>)}</select></label>
      </> : null}
    </section>
    <section class="db-card">
      <h2>Pair and preview</h2>
      <p class="db-meta">{chosen ? <>Pairing {chosen.code} · {ppTitleWithoutCode(chosen.name, chosen.code)} with Magento entity {entityId || '(not entered)'}.</> : 'No Notion PP picked. Click a row above.'}</p>
      <label class="db-pair"><input type="checkbox" checked={paired} disabled={!chosen || !!chosenProblem || !/^[1-9]\d{0,15}$/.test(entityId)} onChange={event => { generation.current++; setResult(null); stopPreview(); setPaired(event.currentTarget.checked); }} />
        <span>Pair this PP with this Magento entity (not verified).</span></label>
      {formProtected ? <p class="db-warn" role="alert">{ppListRefusal(formProtected)}</p> : null}
      <div class="db-actions"><button type="button" class="db-btn db-btn--primary" disabled={checking || connection?.status !== 'ready' || !selection || busy || helper.status !== 'idle' || !chosen || !!chosenProblem || !paired || !!formProtected} aria-busy={busy} onClick={() => void read()}>{busy ? 'Reading selected PP…' : 'Preview selected PP'}</button>
        <button type="button" class="db-btn" disabled={!busy && helper.status === 'idle'} onClick={() => void stopOrClose()}>Stop preview / close helper tab</button>
        <span class={'db-pill db-pill--' + helperTone}>Helper {helper.status}</span></div>
      {previewBlocked ? <p class="db-hint">Next: {previewBlocked}</p> : null}
      {helper.status === 'cleanup-failed' ? <p role="alert">Helper tab {helper.leftoverTabId} could not be closed. Retry Stop, or close it manually.</p> : null}
      {helper.status === 'unsaved-form' ? <p role="alert">Helper tab {helper.keptTabId} still holds an unsaved form. No preview reads it. Stop closes it without saving.</p> : null}
      <p class="db-note" role="status" aria-live="polite">{notice}</p>
    </section>
    </> : <>
    <section class="db-card">
      <h2>Match in Magento</h2>
      <p class="db-meta" role="status">{!chosen ? 'Pick a PP above; its Magento record is matched by label.'
        : listing ? 'Reading the Magento list…'
        : list?.status !== 'ok' ? (list ? 'Magento list ' + list.status + '.' : 'Magento list not read yet.')
        : protectedHit || !matchRecord ? 'No record matched.'
        : <>Magento record {matchRecord.entityId} · matched by label ({matchRecord.label || 'no label'}) · read {time(list.readAt)}</>}</p>
      {list && list.status !== 'ok' ? <p class="db-note" role="alert">{list.reason}</p> : null}
      {labels && !labels.entries ? <p class="db-meta">{'Technique labels unavailable: ' + labels.reason + ' Catalogue ids are shown instead.'}</p> : null}
      {list?.status !== 'ok' || !chosen ? null
        : protectedHit ? <p class="db-warn" role="alert">{ppListRefusal(protectedHit)}</p>
        : matchRecord ? (writesOff ? null : <label class="db-pair"><input type="checkbox" checked={confirmedId === matchRecord.entityId} disabled={busy || !!chosenProblem}
          onChange={event => { const yes = event.currentTarget.checked; generation.current++; setResult(null); setConfirmedId(yes ? matchRecord.entityId : ''); setConfirmedLabel(yes ? matchRecord.label ?? '' : ''); setEntityId(yes ? matchRecord.entityId : ''); }} />
          <span>PP {chosenCode} → record {matchRecord.entityId} ({matchRecord.label || 'no label'}). This is the right Magento record.</span></label>)
        : match?.status === 'duplicate' ? <p class="db-warn" role="alert">PP {chosenCode} has {match.records.length} Magento records ({match.records.map(record => record.entityId).join(', ')}). Needs review: no record is chosen for you.</p>
        : <p class="db-warn" role="alert">No Magento record is labelled AS&gt;PP{(chosenCode ?? '').padStart(4, '0')}. Needs review.</p>}
      <div class="db-actions">
        <button type="button" class="db-btn db-btn--primary" disabled={!!previewBlocked || busy} aria-busy={busy} onClick={() => void previewRow(chosen!, true)}>{busy ? 'Reading selected PP…' : result ? 'Preview again' : 'Preview selected PP'}</button>
        <button type="button" class="db-btn" disabled={busy || listing} onClick={() => void readList()}>{listing ? 'Reading the Magento list…' : list?.status === 'ok' ? 'Read the Magento list again' : 'Read the Magento list'}</button>
      </div>
      {previewBlocked && chosen ? <p class="db-hint">Next: {previewBlocked}</p> : null}
      <p class="db-note" role="status" aria-live="polite">{notice}</p>
    </section>
    </>}
    {result ? <section class="db-card db-summary">
      <h2>PP {desired?.code ?? 'unknown'} · {desired?.definition?.name ? ppTitleWithoutCode(desired.definition.name, desired.code) : 'Notion title not supplied'}</h2>
      <p class="db-meta">Magento record {entityId || 'unknown'} · Notion {desired?.status ?? 'not read'}</p>
      <p class={'db-verdict db-verdict--' + (verdict.ok ? 'ok' : 'warn')} role="status">{verdict.text}</p>
      <p class="db-meta">Magento {form?.source === 'current-open-page-draft' ? 'current draft' : form?.source === 'magento-options-list' ? 'saved list' : 'fresh form'} {form?.status ?? 'not read'} {time(form?.readAt)} · Notion {desired?.status ?? 'not read'} {time(desired?.checkedAt)}{review.label === 'Needs review' ? ' · ' + review.label : ''}{draft ? ' · ' + (attributeSetConsistency(draft) === 'matching' ? 'attribute set matches the form' : 'attribute set ' + attributeSetConsistency(draft)) : ''}{readBackAt ? ' · read back ' + time(readBackAt) : ''}</p>
      {!draft ? <p class="db-warn" role="alert">No usable Magento snapshot. Check the connection, then preview again.</p> : null}
      {!desired?.definition ? <p class="db-warn" role="alert">No unique desired definition. Comparison blocked.</p> : null}
      {draft && desired?.definition && ppCell(draft.general.option_title).trim().toLowerCase() !== (desired.definition.name ?? '').trim().toLowerCase()
        ? <p class="db-note">Magento title: {ppCell(draft.general.option_title)}</p> : null}
      {options.length && options.every(option => !option.label) ? <p class="db-note">{form?.source === 'magento-options-list' ? 'No labels: the technique labels were not read. Catalogue ids are shown.' : 'No labels: Magento shows labels only after the Options tab is opened. Catalogue ids are shown.'}</p> : null}
    </section> : null}
    {plan ? <section class="db-card"><div class="db-card-head"><h2>Planned changes <span class="db-badge">Existing record only</span></h2></div>
      <div class="db-pills">
        <span class={'db-pill' + (plan.add ? ' db-pill--ok' : '')}>{plan.add} missing in Magento</span>
        <span class="db-pill">{plan.present} already present</span>
        <span class={'db-pill' + (plan.review ? ' db-pill--warn' : '')}>{plan.review} need review</span>
      </div>
      {order && order.faces.length ? <div class="db-order">
        <div class="db-pills">
          <span class={'db-pill' + (order.ordered ? ' db-pill--ok' : ' db-pill--bad')}>{order.ordered ? 'Form order follows the Notion list' : order.outOfPlace.length + ' row(s) not in Notion order'}</span>
        </div>
        {!writesOff && !order.ordered && form?.source === 'fresh-magento-form-load' ? <div class="db-actions">
          <button type="button" class="db-btn" disabled={writesOff || busy || !!applied || helper.status !== 'idle' || referenceSource === 'current-draft'}
            onClick={() => setApplyState({ phase: 'confirming', kind: 'order' })}>Set the row order from Notion</button>
          <span class="db-meta"> Reorders rows in Magento's record list. Unsaved.</span>
        </div> : null}
        {!writesOff && !order.ordered && form?.source === 'fresh-magento-form-load' ? <div class="db-actions">
          <button type="button" class="db-btn" disabled={writesOff || busy || !!applied || helper.status !== 'idle' || referenceSource === 'current-draft'}
            onClick={() => setApplyState({ phase: 'confirming', kind: 'rebuild' })}>Rebuild row order</button>
          <span class="db-meta"> Removes out-of-order rows and re-adds them in Notion order, with new record IDs. Unsaved.</span>
        </div> : null}
        {order.faces.filter(face => face.outOfPlace.length).map(face => <p key={face.face} class="db-warn" role="alert">
          {face.face}: Out of order: {face.outOfPlace.join(', ')}. Notion {face.wanted.join(' → ')}. Form {face.actual.join(' → ')}.
        </p>)}
      </div> : null}
      {ppPlanFaces(matchedRows).map(group => <div class="db-face" key={group.face}>
        <h3>{group.face || '(no face)'} <span class="db-meta">· {group.add} missing in Magento · {group.present} already present{group.review ? ' · ' + group.review + ' review' : ''}</span></h3>
        <div class="db-table-wrap"><table class="db-table"><thead><tr><th scope="col">Notion option</th><th scope="col">Magento row</th><th scope="col">Status</th></tr></thead><tbody>
          {group.rows.map((row, index) => {
            const label = row.catalogueId ? options.find(option => option.catalogueId === row.catalogueId && option.label)?.label : '';
            return <tr key={row.face + index}><td>{row.technique}</td>
              <td>{row.action === 'add' ? '(none)' : row.catalogueId ? (row.action === 'present' && label ? label + ' (id ' + row.catalogueId + ')' : 'id ' + row.catalogueId) : '(none)'}</td>
              <td>{row.action === 'add' ? <span class="db-pill db-pill--ok">Add</span> : row.action === 'present' ? <span class="db-pill">Already present</span> : <span class="db-pill db-pill--warn">Review</span>}{row.note && row.action !== 'present' ? <em> {row.note}</em> : null}</td></tr>;
          })}
        </tbody></table></div>
        {(() => {
          const extra = unclaimed.filter(option => option.face === group.face);
          return extra.length ? <p class="db-warn">Also in Magento, not in Notion: {extra.length === 1 ? '1 row' : extra.length + ' rows'} ({extra.map(option => option.label || 'id ' + option.catalogueId).join(', ')})</p> : null;
        })()}
      </div>)}
      {noFaceRows.length ? <div class="db-face">
        <h3>Notion options with no Magento face</h3>
        <ul class="db-pp-list">{Array.from(new Set(noFaceRows.map(row => row.face))).map(face =>
          <li key={face}><strong>{face || '(no face)'}</strong>: {noFaceRows.filter(row => row.face === face).map(row => row.technique).join(', ')}</li>)}</ul>
      </div> : null}
      {(() => {
        const inPlan = new Set(matchedRows.map(row => row.magentoFace));
        const other = unclaimed.filter(option => !inPlan.has(option.face));
        return other.length ? <p class="db-warn">Also in Magento, on faces Notion does not list: {other.map(option => option.face + ' · ' + (option.label || 'id ' + option.catalogueId)).join(', ')}</p> : null;
      })()}
      {!writesOff && options.length && form?.source !== 'magento-options-list' ? <div class="db-remove">
        <h3>Remove existing rows <span class="db-badge">Manual</span></h3>
        <p class="db-note">Tick the exact rows to remove, one copy at a time. Notion never removes rows by itself. Save is separate.</p>
        {plan && plan.review > 0 ? <p class="db-note">{plan.review} Notion row(s) are unresolved, so no ticks are offered. A row without an exact catalogue id cannot justify a deletion.</p> : extraKeys.length ? <div class="db-actions">
          <button type="button" class="db-btn" disabled={writesOff || busy || !!applied || helper.status !== 'idle' || referenceSource === 'current-draft'}
            onClick={() => setRemoveIds(previous => Array.from(new Set([...previous, ...extraKeys])))}>
            Tick the {extraKeys.length} row{extraKeys.length === 1 ? '' : 's'} Notion does not ask for</button>
          {removeIds.length ? <button type="button" class="db-btn" onClick={() => setRemoveIds([])}>Clear ticks</button> : null}
        </div> : null}
        {extraKeys.length ? <p class="db-note">Ticks only select. Nothing changes until you confirm and Save.</p> : null}
        <div class="db-table-wrap"><table class="db-table"><thead><tr><th scope="col">Remove</th><th scope="col">Face</th><th scope="col">Catalogue id</th><th scope="col">Name</th><th scope="col">Sort</th><th scope="col">Store</th></tr></thead><tbody>
          {options.map(option => {
            const key = removeKey(option);
            const checked = removeIds.indexOf(key) !== -1;
            return <tr key={key}>
              <td><input type="checkbox" checked={checked} disabled={writesOff}
                onChange={() => setRemoveIds(previous => checked ? previous.filter(entry => entry !== key) : [...previous, key])} /></td>
              <td>{option.face}</td><td>{ppCell(option.catalogueId)}</td><td>{option.label || '(not read)'}</td>
              <td>{ppCell(option.sort)}</td><td>{option.store ? ppLanguage(option.store) : '(blank)'}</td>
            </tr>;
          })}
        </tbody></table></div>
        {removeRows.length ? <div class="db-actions">
          <button type="button" class="db-btn" disabled={writesOff || busy || !!applied || helper.status !== 'idle' || referenceSource === 'current-draft'}
            onClick={() => setApplyState({ phase: 'confirming', kind: 'remove' })}>
            Remove {removeRows.length} row{removeRows.length === 1 ? '' : 's'} in a Magento form</button>
          {applied ? <span> Rows were already added to this form, so Remove is locked. Close the helper tab, read a fresh form and remove first.</span>
            : plan.add > 0 ? <span> Remove first, then Add. Once rows are added, Remove is locked for that form.</span> : null}
        </div> : null}
      </div> : null}
      {!writesOff ? <div class="db-note">
        {applyState.phase === 'idle' && plan.add > 0 && form?.source === 'fresh-magento-form-load' &&
          !(applyState.response && ['applied', 'partial'].includes(applyState.response.status)) ? <div class="db-actions">
          <button type="button" class="db-btn db-btn--primary" disabled={writesOff || referenceSource === 'current-draft' || helper.status !== 'idle'} onClick={() => setApplyState({ phase: 'confirming' })}>
            Add {plan.add} missing technique{plan.add === 1 ? '' : 's'} to a Magento form</button>
          {referenceSource === 'current-draft' ? <span> An open user draft is never changed. Read a fresh helper form first.</span>
            : removeRows.length ? <span> Remove the ticked rows first: after Add, Remove is locked for this form.</span> : null}
        </div> : null}
        {applyState.phase === 'confirming' ? <div>
          <p><strong>{applyState.kind === 'remove'
            ? `Open Magento entity ${entityId} in a helper tab and remove these rows?`
            : applyState.kind === 'order'
              ? `Open Magento entity ${entityId} in a helper tab and set the option rows to the Notion order?`
              : applyState.kind === 'rebuild'
                ? `Open Magento entity ${entityId} in a helper tab, remove out-of-order rows and re-add them in Notion order?`
                : `Open Magento entity ${entityId} in a helper tab and add these rows?`}</strong> Only the unsaved form changes. Save is a separate confirmation.</p>
          <ul class="db-pp-list">{confirmRows.map((row, index) =>
            <li key={row.magentoFace + index}>{row.magentoFace} · {row.technique} · catalogue id {row.catalogueId}</li>)}</ul>
          <div class="db-actions"><button type="button" class="db-btn db-btn--primary" disabled={writesOff}
            onClick={() => void applyPlan(applyState.kind === 'remove' ? 'remove' : applyState.kind === 'order' ? 'order' : applyState.kind === 'rebuild' ? 'rebuild' : 'add')}>
            Confirm: {applyState.kind === 'remove' ? 'remove the rows' : applyState.kind === 'order' ? 'set the order' : applyState.kind === 'rebuild' ? 'rebuild row order' : 'fill the form'}</button>
            <button type="button" class="db-btn" onClick={() => setApplyState({ phase: 'idle' })}>Cancel</button></div>
        </div> : null}
        {applyState.phase === 'applying' ? <p role="status">Filling the helper form. Not saved.</p> : null}
        {applyState.phase === 'done' ? <div>
          <p role="alert">{applyState.error ?? applyState.response?.reason}</p>
          {applyState.response?.tabId ? <p>Helper tab {applyState.response.tabId} holds the unsaved form in the background. Save in step 4, or open that tab if you want to check the form yourself.</p> : null}
          {applyState.response?.results.length ? <div class="db-table-wrap"><table class="db-table"><thead><tr><th scope="col">Face</th><th scope="col">Technique</th><th scope="col">Catalogue id</th><th scope="col">Outcome</th><th scope="col">Reason</th></tr></thead><tbody>
            {applyState.response.results.map((row, index) => <tr key={row.face + index}><td>{row.face}</td><td>{row.technique}</td><td>{row.catalogueId}</td><td>{row.outcome}</td><td>{row.reason}</td></tr>)}
          </tbody></table></div> : null}
          <div class="db-actions"><button type="button" class="db-btn" onClick={() => setApplyState(previous => ({ phase: 'idle', response: previous.response }))}>Dismiss</button></div>
        </div> : null}
      </div> : null}
    </section> : null}
    </Step>
    <Step n={4} title="Save in Magento" open={!!steps[4]} onToggle={value => toggleStep(4, value)}>
        {!writesOff && plan && applied ? <div class="db-save">
          <p class="db-warn db-guard" role="alert">This Save changes the original Magento PP {entityId} in place. No copy is made.</p>
          {saveState.phase === 'idle' ? <>
            <p class="db-note">The rows are in helper tab {applied.tabId}, unsaved. Save presses Magento's Save, then reads the record back. Notion is untouched.</p>
            <div class="db-actions"><button type="button" class="db-btn db-btn--primary" disabled={writesOff || !plan || !applied ||
              !applied.results.some(result => result.outcome === 'added' || result.outcome === 'removed' || result.outcome === 'ordered') || !entityId}
              onClick={() => setSaveState({ phase: 'confirming' })}>Save PP {entityId} in Magento</button></div>
          </> : null}
          {saveState.phase === 'confirming' ? <div>
            <p><strong>Press Magento's Save for PP {entityId}?</strong> It writes the original record, then reads it back.</p>
            <ul class="db-pp-list">{appliedRows.map((row, index) =>
              <li key={row.face + index}>{applyState.response?.mode === 'order' ? 'Order: ' : ''}{row.magentoFace} · {row.technique} · catalogue id {row.catalogueId}</li>)}</ul>
            {removed.length ? <ul class="db-pp-list">{removed.map((row, index) =>
              <li key={'removed-' + index}>Remove: {row.magentoFace} · {row.technique} · catalogue id {row.catalogueId}</li>)}</ul> : null}
            {order && !order.ordered ? <p role="alert">The form is not in Notion order yet ({order.outOfPlace.join(', ')}). Save keeps the current order; added rows go after their face.</p> : null}
            <div class="db-actions"><button type="button" class="db-btn db-btn--primary" disabled={writesOff} onClick={() => void savePlan()}>Confirm: press Magento Save</button>
              <button type="button" class="db-btn" onClick={() => setSaveState({ phase: 'idle' })}>Cancel</button></div>
          </div> : null}
          {saveState.phase === 'saving' ? <p role="status">Pressing Magento's Save and reading the record back.</p> : null}
          {saveState.phase === 'done' ? <div>
            <div class="db-pills">
              {saveState.response ? <span class={'db-pill db-pill--' + (saveState.response.status === 'saved' ? 'ok' : saveState.response.status === 'unknown' ? 'warn' : 'bad')}>Save {saveState.response.status}</span> : null}
              {saved && saved.checked > 0 ? <span class={'db-pill' + (saved.missing.length ? ' db-pill--bad' : ' db-pill--ok')}>{saved.found.length} of {saved.checked} rows read back</span> : null}
              {saved && saved.missing.length ? <span class="db-pill db-pill--warn">{saved.missing.length} not found</span> : null}
              {saved && saved.checked > 0 && saved.misplaced.length ? <span class="db-pill db-pill--bad">{saved.misplaced.length} out of order</span> : null}
              {saved && saved.checked > 0 && !saved.missing.length && !saved.misplaced.length ? <span class="db-pill db-pill--ok">Added rows confirmed</span> : null}
              {storedOrder && storedOrder.faces.length ? <span class={'db-pill' + (storedOrder.ordered ? ' db-pill--ok' : ' db-pill--bad')}>{storedOrder.ordered ? 'Stored order follows Notion' : storedOrder.outOfPlace.length + ' stored row(s) out of Notion order'}</span> : null}
              {removedCheck ? <span class={'db-pill' + (removedCheck.present.length ? ' db-pill--bad' : ' db-pill--ok')}>{removedCheck.gone} of {removedCheck.checked} removed row(s) gone</span> : null}
            </div>
            <p role="alert">{saveState.error ?? saveState.response?.reason}</p>
            {saveState.response?.magentoMessage ? <p class="db-note">Magento said: {saveState.response.magentoMessage}</p> : null}
            {saveState.response && ['saved', 'unknown'].includes(saveState.response.status) && !saved
              ? <p class="db-note">No read-back came back; the written rows are unverified.</p> : null}
            {saved && saved.found.length ? <p class="db-note">Stored now: {saved.found.join(' · ')}</p> : null}
            {saved && saved.missing.length ? <p role="alert">Not found in the read-back: {saved.missing.join(' · ')}</p> : null}
            {saved && saved.misplaced.length ? <p role="alert">Stored, but not last on its face: {saved.misplaced.join(' · ')}</p> : null}
            {storedOrder && !storedOrder.ordered ? <p role="alert">Stored order, against Notion: {storedOrder.faces.filter(face => face.outOfPlace.length).map(face =>
              `${face.face} holds ${face.actual.join(' → ')}, Notion wants ${face.wanted.join(' → ')}`).join(' · ')}.</p> : null}
            {removedCheck && removedCheck.present.length ? <p role="alert">Still stored after the save: {removedCheck.present.join(' · ')}</p> : null}
            {saveState.response?.status === 'saved' && !saveState.response.snapshot
              ? <p class="db-note">Preview again before changing it further.</p> : null}
            <div class="db-actions"><button type="button" class="db-btn" onClick={() => setSaveState({ phase: 'idle' })}>Dismiss</button></div>
          </div> : null}
      </div> : <p class="db-note">{writesOff ? 'Apply and Save are off in this version (preview only).' : 'Nothing to save yet. Apply a plan first.'}</p>}
    </Step>
    </details>
    <details class="db-disclosure db-tech"><summary>Technical details</summary>
    {saveState.response?.sortDiagnostic ? <section class="db-card">
      <h2>Save Sort diagnostic</h2>
      <p class="db-note">Face, option, catalogue ID and Sort only. Before and after reads; unavailable reads are marked.</p>
      <textarea class="db-textarea" readOnly rows={10} aria-label="Copyable Save Sort diagnostic"
        value={JSON.stringify(saveState.response.sortDiagnostic, null, 2)} />
      <div class="db-actions"><button type="button" class="db-btn" onClick={() => {
        if (!navigator.clipboard?.writeText) { setSortCopy('Clipboard unavailable. Select and copy the text above.'); return; }
        void navigator.clipboard.writeText(JSON.stringify(saveState.response?.sortDiagnostic, null, 2))
          .then(() => setSortCopy('Copied.'), () => setSortCopy('Clipboard unavailable. Select and copy the text above.'));
      }}>Copy diagnostic</button><span role="status">{sortCopy}</span></div>
    </section> : null}
    {draft ? <section class="db-card"><details class="db-disclosure"><summary>All Magento faces, options and Notion lists</summary>
      {summary ? <p class="db-note">Magento record {draft.entityId} · attribute set {summary.attributeSet || '(not supplied)'} · {summary.faces} face(s) · {summary.options} option row(s) · {summary.languages.length} language(s)</p> : null}
      {faces.length ? (() => {
        const columns = [['Key', faces.map(face => ppCell(face.keyId))], ['Sort', faces.map(face => ppCell(face.sort))], ['Price', faces.map(face => ppCell(face.price))]] as Array<[string, string[]]>;
        const shown = columns.filter(([, values]) => !sameEverywhere(values)), hidden = columns.filter(([, values]) => sameEverywhere(values));
        return <>
          <h3>Magento faces (locations)</h3>
          {hidden.length ? <p class="db-meta">{hidden.map(([name, values]) => name + ' ' + (values[0] ?? '')).join(' · ')} on every row</p> : null}
          <div class="db-table-wrap"><table class="db-table"><thead><tr><th scope="col">Face</th>{languages.map(([, label]) => <th scope="col" key={label}>{label}</th>)}{shown.map(([name]) => <th scope="col" key={name}>{name}</th>)}</tr></thead><tbody>
            {faces.map((face, at) => <tr key={face.position}><th scope="row">{face.name || '(blank)'}</th>
              {languages.map(([store, label]) => <td key={label}>{face.translations[store] || '(blank)'}</td>)}
              {shown.map(([name, values]) => <td key={name}>{values[at]}</td>)}</tr>)}
          </tbody></table></div></>;
      })() : null}
      {options.length ? (() => {
        const columns = [['Sort', options.map(option => ppCell(option.sort))], ['Store', options.map(option => option.store ? ppLanguage(option.store) : '(blank)')]] as Array<[string, string[]]>;
        const shown = columns.filter(([, values]) => !sameEverywhere(values)), hidden = columns.filter(([, values]) => sameEverywhere(values));
        return <>
          <h3>Magento options (technique rows)</h3>
          {hidden.length ? <p class="db-meta">{hidden.map(([name, values]) => name + ' ' + (values[0] ?? '')).join(' · ')} on every row</p> : null}
          <div class="db-table-wrap"><table class="db-table"><thead><tr><th scope="col">#</th><th scope="col">Face</th><th scope="col">Catalogue id</th><th scope="col">Name (page label)</th>{shown.map(([name]) => <th scope="col" key={name}>{name}</th>)}</tr></thead><tbody>
            {options.map((option, at) => <tr key={option.position}><td>{option.position}</td><td>{option.face}</td><td>{ppCell(option.catalogueId)}</td><td>{option.label || '(not read)'}</td>{shown.map(([name, values]) => <td key={name}>{values[at]}</td>)}</tr>)}
          </tbody></table></div></>;
      })() : null}
      {notionLists ? <>
        <h3>Notion lists (property values; the plan reads the body location table)</h3>
        <ul class="db-pp-list">
          <li><strong>Faces:</strong> {notionLists.faces}</li>
          <li><strong>Options:</strong> {notionLists.options}</li>
          <li><strong>Techniques:</strong> {notionLists.techniques}</li>
        </ul>
      </> : null}
      <p class="db-note">Catalogue ids are raw Magento values; labels are display only.</p>
    </details></section> : null}
    <section class="db-card">
      <div class="db-card-head"><h2>Diagnostics and details</h2><span class="db-badge">Read-only</span></div>
      <details class="db-disclosure"><summary>Catalogue</summary>
        <p class="db-note">Coverage {index.coverage}. {index.rows.length} row(s). Read {time(index.checkedAt)}. {search.matches} match(es), {visible.length} visible.</p>
        <p class="db-note">{index.reason}</p>
      </details>
      <details class="db-disclosure"><summary>Read mode</summary>
        <p class="db-note">{readMode === 'list' ? 'Reading the saved PP list from an open Magento admin tab.' : 'Reading one edit form (old path).'}</p>
        {labels?.entries ? <p class="db-note">{labels.reason + ' Read once this session for ' + labels.host + '.'}</p> : null}
        <div class="db-actions"><button type="button" class="db-btn" disabled={busy || listing || checking} onClick={() => switchMode(readMode === 'list' ? 'form' : 'list')}>{readMode === 'list' ? 'Use the old form read' : 'Use the Magento list read'}</button></div>
      </details>
      {connection ? <details class="db-disclosure"><summary>Connection and helper</summary>
        <p class="db-note">Connection {connection.status}. {connection.reason}</p>
        <p class="db-note">{connection.tabs.length} detected tab(s). Selected {selection ? 'tab ' + selection.tabId : 'none'}. Helper {helper.status}.</p>
      </details> : null}
      {form ? <details class="db-disclosure"><summary>Magento read details and warnings</summary>
        <p class="db-note">{form.source === 'current-open-page-draft' ? 'Current open-page draft, unsaved edits included. Saved state is not certified.' : form.source === 'magento-options-list' ? 'Magento Options Grid list (saved data), read from an open admin tab.' : 'Fresh helper form load. Not a certified saved-server snapshot.'}{readBackAt ? (readBackSource === 'stored'
          ? ' The stored record was read again after Save at ' + time(readBackAt) + '.'
          : ' The helper form was read again at ' + time(readBackAt) + ', unsaved.') : ''} Read {time(form.readAt)}.</p>
        <p>Status: {form.status} · helper cleanup: {form.cleanup} · host {form.host}.</p>
        <p class="db-note">{form.reason}</p>
        {form.source !== 'magento-options-list' && form.reference ? <p class="db-note">Address source: {form.reference.kind}.{form.reference.grid ? <> Loaded Grid: {form.reference.grid.status}; rows {form.reference.grid.loadedRows ?? 'unknown'} of {form.reference.grid.totalRows ?? 'unknown'}; page {form.reference.grid.page ?? 'unknown'}, page size {form.reference.grid.pageSize ?? 'unknown'}. Loaded data only; filters or paging may hide other records.{form.reference.grid.detail ? <> Rejected: {form.reference.grid.detail}.</> : null}</> : null}</p> : null}
        {form.source !== 'magento-options-list' && form.readiness ? <div class="db-note">
          <p>Readiness checks: {form.readiness.checks}. Full reads: {form.readiness.extractions}. Elapsed: {(form.readiness.elapsedMs / 1000).toFixed(1)}s.</p>
          <p>Last checkpoint: {form.readiness.last?.stage ?? 'none'}. Document: {form.readiness.last?.document ?? 'unknown'}. Registry: {form.readiness.last?.registry ?? 'unknown'}. Provider: {form.readiness.last?.provider ?? 'unknown'}. Data: {form.readiness.last?.data ?? 'unknown'}. Identity: {form.readiness.last?.identity ?? 'unknown'}.</p>
          <p>Last scan: {form.readiness.lastScanStatus ?? 'not attempted'}. Warning codes: {form.readiness.warningCodes.join(', ') || 'none'}.{form.readiness.last?.blockedAccessor ? ' An accessor was blocked.' : ''}</p>
        </div> : null}
        {draft ? <p class="db-note">Provider entity: {show(draft.providerEntityId)}. Attribute Set IDs: {show(draft.generalAttributeSetId)}.</p> : null}
        {draft ? draft.warnings.map((warning, i) => <p class="db-note" key={i}>{warning}</p>) : null}
      </details> : null}
      {desired ? <details class="db-disclosure"><summary>Notion reference details and warnings ({desired.definition?.warnings.length ?? 0})</summary>
        <p class="db-note">{desired.reason}</p>
        {desired.definition ? <>
          <p class="db-note">Notion page {desired.definition.pageId}. Source database: {PP_CATALOG_DATABASE}. A rever, partial and unknown data need manual review.</p>
          {desired.definition.warnings.map((warning, i) => <p class="db-note" key={i}>{warning}</p>)}
          <details><summary>Raw definition and body reference</summary><pre class="db-pp-data">{show(desired.definition)}</pre></details>
        </> : null}
      </details> : null}
      {orderDiagnostics ? <details class="db-disclosure"><summary>Order lane</summary>
        <p class="db-note">Build {orderDiagnostics.build}. Table {orderDiagnostics.tableFound ? 'found' : 'missing'}, {orderDiagnostics.rowCount} row(s), waited {orderDiagnostics.waitedMs} ms.
          {' '}Record list {orderDiagnostics.listFound ? `found as ${orderDiagnostics.listKey} with ${orderDiagnostics.listLength} entries` : 'not found'}.</p>
        <p class="db-note">Model order {orderDiagnostics.modelOrder.join(' then ') || 'unknown'}. Plan {orderDiagnostics.ordered} of {orderDiagnostics.total} in place. Record list in plan order {orderDiagnostics.modelMoved ? 'yes' : 'no'}.</p>
        <p class="db-note">Source {orderDiagnostics.url}</p>
      </details> : null}
      {plan ? <details class="db-disclosure"><summary>Plan source</summary>
        <p class="db-note">{plan.catalogueSize} catalogue entries read. {plan.locations} location row(s) in Notion.</p>
      </details> : null}
      {draft ? <details><summary>Show raw Magento snapshot</summary><pre class="db-pp-data">{show(draft)}</pre></details> : null}
    </section>
    </details>
  </div>;
}
