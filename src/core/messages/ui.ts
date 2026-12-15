/**
 * Lane A — page UI contracts.
 *
 * Everything the Magento page and the side panel exchange with the worker about
 * the page itself: form state, guarded field writes, colour groups, the page
 * SKU, and the browser-tab capability our own controls ask for.
 *
 * These contracts describe the page. They never carry Notion or audit data —
 * that belongs in `audit.ts`, which this lane may read.
 */

import type { MageFieldKind, MageFormState } from '../../page/shared/magentoForm';

export interface OpenTabGroupRequest {
  type: 'OPEN_TAB_GROUP';
  urls: string[];
  groupName: string;
}

export interface OpenTabGroupResponse {
  success: boolean;
  groupId?: number;
  tabIds?: number[];
  error?: string;
}

/** M3a — read the current product-form field state from the open admin tab. */
export interface GetFormStateRequest {
  type: 'GET_FORM_STATE';
}

export interface GetFormStateResponse {
  available: boolean;
  state?: MageFormState;
  reason?: string;
}

/** M3a — apply (or step back from) one field on the open admin tab. */
export interface ApplyFieldRequest {
  type: 'APPLY_FIELD';
  sku: string;
  storeView: string;
  field: MageFieldKind;
  /** 'apply' writes the value, 'undo' restores the pre-apply snapshot. */
  action: 'apply' | 'undo';
  value: string;
}

export interface ApplyFieldResponse {
  ok: boolean;
  appliedValue?: string;
  previousValue?: string;
  reason?: string;
}

/** V2 — read the open page's configurable colour groups (read-only). */
export interface ConfigGroup {
  label: string;
  urls: string[];
}

export interface GetConfigRequest {
  type: 'GET_CONFIG';
}

export interface GetConfigResponse {
  available: boolean;
  /** True while a collapsed Configurations section is being expanded. */
  pending?: boolean;
  sku?: string;
  groups: ConfigGroup[];
  reason?: string;
}

/** V2 — plain SKU read from the open admin tab (read-only). */
export interface GetSkuRequest {
  type: 'GET_SKU';
}

export interface GetSkuResponse {
  sku: string;
}

/**
 * Bulk-select SKUs in the open "Select Associated Product" modal.
 *
 * The request is sent by the content script's panel. The response is the report
 * produced by the injected page-world function in
 * `src/page/features/assoc-bulk/page.ts`.
 */
export interface SelectAssociatedSkusRequest {
  type: 'SELECT_ASSOCIATED_SKUS';
  skus: string[];
}

export interface SelectAssociatedSkusResponse {
  ok: boolean;
  reason?: string;
  requested: number;
  found: number;
  missing: string[];
  /** SKUs that were already children of this configurable, so they were skipped. */
  already: string[];
  /** True when the operator stopped the run; no selection was applied. */
  cancelled: boolean;
  added: number;
  selectedBefore: number;
  selectedAfter: number;
  totalSelected: number | null;
  tickedOnScreen: number;
  filterPasses: number;
}

export type PpDraftValue =
  | null
  | boolean
  | number
  | string
  | PpDraftValue[]
  | { [key: string]: PpDraftValue };

export interface PpDraftTranslation {
  raw: PpDraftValue;
  parsed?: PpDraftValue;
  parseError?: string;
}

export interface PpDraftRow {
  position: number;
  values: Record<string, PpDraftValue>;
  translations: Record<string, PpDraftTranslation>;
}

export interface PpDraftCollection {
  state: 'available' | 'missing' | 'invalid';
  rows: PpDraftRow[];
  truncated: boolean;
  identifierGaps: number;
  skippedPositions: number[];
}

export interface ScanPpDraftRequest {
  type: 'SCAN_PP_DRAFT';
}

export interface ScanPpDraftResponse {
  version: 1;
  status: 'ok' | 'partial' | 'unavailable' | 'identity-mismatch';
  entityId: string | null;
  providerEntityId?: PpDraftValue;
  routePath: string;
  scannedAt?: number;
  providerAttributeSetId?: PpDraftValue;
  generalAttributeSetId?: PpDraftValue;
  general: Record<string, PpDraftValue>;
  generalTranslations?: PpDraftTranslation;
  locations: PpDraftCollection;
  items: PpDraftCollection;
  warnings: string[];
  /** Visible native option text per item record_id. Display only, never an identity. */
  itemLabels?: Record<string, string>;
  /** Technique catalogue rendered by Magento's own dropdown. Display only. */
  catalogue?: Array<{ id: string; label: string }>;
}

/** Sanitized identity of an existing supported Magento edit tab. No tab URL/title. */
export interface PpPreviewTab {
  tabId: number;
  host: string;
  entityId: string;
  routePath: string;
  selectionToken: string;
}

export interface ListPpPreviewTabsRequest { type: 'LIST_PP_PREVIEW_TABS' }
export type ListPpPreviewTabsResponse =
  | { ok: true; tabs: PpPreviewTab[] }
  | { ok: false; reason: string };

export interface ReadPpPreviewDraftRequest {
  type: 'READ_PP_PREVIEW_DRAFT';
  tabId: number;
  selectionToken: string;
}
export type ReadPpPreviewDraftResponse =
  | { ok: true; tab: PpPreviewTab; snapshot: ScanPpDraftResponse }
  | { ok: false; reason: string };

export type PpReferenceSource = 'options-grid' | 'exact-record' | 'current-draft';
export interface PpSourceSelection { tabId: number; selectionToken: string }
export interface PpConnectionTab extends PpSourceSelection { host: string; kind: 'options-grid' | 'edit'; loading: boolean }
export interface CheckPpConnectionRequest {
  type: 'CHECK_PP_CONNECTION'; entityId: string; referenceSource: PpReferenceSource; selection?: PpSourceSelection;
}
export interface PpConnectionResponse {
  status: 'ready' | 'invalid' | 'no-source' | 'base-mismatch' | 'loading' | 'ambiguous' | 'changed' | 'unavailable';
  reason: string; tabs: PpConnectionTab[]; grid?: PpGridCoverage;
}
export interface ReadPpFreshFormRequest { type: 'READ_PP_FRESH_FORM'; requestId: string; entityId: string; referenceSource?: PpReferenceSource; selection?: PpSourceSelection }
export interface CancelPpFreshFormRequest { type: 'CANCEL_PP_FRESH_FORM'; requestId: string }
export interface GetPpFreshFormStateRequest { type: 'GET_PP_FRESH_FORM_STATE' }
export interface PpReadinessCheckpoint {
  document: 'loading' | 'interactive' | 'complete' | 'unknown';
  stage: 'document-loading' | 'route-mismatch' | 'registry-unavailable' | 'provider-unavailable' |
    'data-unavailable' | 'identity-missing' | 'identity-invalid' | 'identity-mismatch' | 'ready' | 'read-error';
  registry: 'unknown' | 'available' | 'unavailable';
  provider: 'unknown' | 'available' | 'unavailable';
  data: 'unknown' | 'available' | 'unavailable';
  identity: 'unknown' | 'missing' | 'invalid' | 'matching' | 'mismatched';
  blockedAccessor: boolean;
}
export type PpScanWarningCode = 'registry-unavailable' | 'provider-unavailable' | 'data-unavailable' |
  'identity-missing' | 'identity-mismatch' | 'route-mismatch' | 'partial-fields' | 'scan-error' |
  'no-scan-result' | 'invalid-scan-result' | 'wrong-frame' | 'injection-error';
export interface PpFreshReadiness {
  elapsedMs: number;
  checks: number;
  extractions: number;
  last?: PpReadinessCheckpoint;
  lastScanStatus?: ScanPpDraftResponse['status'] | 'no-result' | 'invalid-result' | 'injection-error';
  warningCodes: PpScanWarningCode[];
}
export interface PpGridCoverage {
  status: 'found' | 'duplicate' | 'invalid-link' | 'loading' | 'error' | 'not-in-loaded-results' |
    'incomplete' | 'unavailable' | 'changed' | 'ambiguous-source';
  freshness: 'loaded-unverified';
  /** Which loaded field the read refused, in words. Display only; never a Magento value. */
  detail?: string;
  loadedRows?: number;
  totalRows?: number;
  page?: number;
  pageSize?: number;
  filtered?: boolean;
}
/**
 * One row of Magento's own Options Grid list (the admin `mui/index/render` GET), without its
 * action links: those carry session keys and never leave the Magento page.
 */
export interface PpListRecord {
  /** `attributesetcustomoptions_id`, a positive integer as text. */
  entityId: string;
  /** `attribute_set_name`, such as `AS>PP0042_<title>`. Display and code mapping only. */
  label: string;
  /** Business code from `^AS>PP(\d{4})`, without leading zeros; null when the label has none. */
  code: string | null;
  /** The row's own form fields (title, attribute set, translations and so on), raw. */
  fields: Record<string, PpDraftValue>;
  /** The row's `options` JSON string, parsed only when a preview needs it. */
  options: string | null;
}
/** Read the whole PP list from an open Magento admin tab. Read only; `catalogue` also reads the technique labels once. */
export interface ReadPpListRequest {
  type: 'READ_PP_LIST'; catalogue?: boolean;
  /** The host whose labels the dashboard already holds: labels are read again for any other host. */
  labelsFor?: string;
}
export interface PpListResponse {
  source: 'magento-options-list';
  /** `blocked`: the request failed before Magento answered; `signed-out`: Magento answered with anything but the list. */
  status: 'ok' | 'signed-out' | 'blocked' | 'incomplete' | 'no-admin-tab' | 'no-key' | 'invalid' | 'unavailable';
  reason: string;
  /** From the tab's own address, never from the page. */
  host?: string;
  readAt?: number;
  totalRecords?: number;
  records?: PpListRecord[];
  /** List rows without a usable entity id, left out of `records`. */
  skipped?: number;
  /** The `name_option` value→label catalogue from one PP edit page's embedded form JSON. */
  catalogue?: { status: 'ok' | 'unavailable'; reason: string; entityId?: string; entries?: Array<{ id: string; label: string }>;
    /** PP codes named by any attribute set (`AS>PP0042_...`), from the same edit page; absent when not read. */
    setCodes?: string[];
    /** True when the attribute set names stopped at the read limit (5000), so later names were not read. */
    setCodesCapped?: true;
    /** Attribute set names made by Copy PP ("AS>PP<new>_<title> (PP<old>)"), from the same read; absent when not read. */
    copySets?: string[] };
}

export interface PpFreshFormResponse {
  source: 'fresh-magento-form-load' | 'current-open-page-draft' | 'magento-options-list';
  requestId: string;
  entityId: string;
  status: 'ok' | 'partial' | 'cancelled' | 'busy' | 'invalid' | 'unavailable' | 'auth' | 'cleanup-failed';
  reason: string;
  cleanup: 'not-created' | 'closed' | 'failed';
  host?: string;
  readAt?: number;
  snapshot?: ScanPpDraftResponse;
  leftoverTabId?: number;
  cleanupRequestId?: string;
  readiness?: PpFreshReadiness;
  reference?: { kind: PpReferenceSource; grid?: PpGridCoverage };
}
export interface PpFreshFormState {
  /** `unsaved-form`: a helper tab still holds a form Apply filled and nobody saved (also after a dashboard reload). */
  status: 'idle' | 'reading' | 'cleanup-failed' | 'unsaved-form';
  /** For `unsaved-form`, the Apply request that filled it: CANCEL_PP_FRESH_FORM with this id closes it without saving. */
  requestId?: string;
  leftoverTabId?: number;
  /** For `unsaved-form`, the helper tab that holds the unsaved form. */
  keptTabId?: number;
}

/** One planned addition, already resolved to an exact face and Magento catalogue id. */
export interface PpApplyPlanRow {
  face: string;
  magentoFace: string;
  technique: string;
  catalogueId: string;
  /** Stored copies of this face and catalogue id that present plan rows already claim. */
  claimed?: number;
}
export interface PpApplyPlanResult {
  face: string;
  technique: string;
  catalogueId: string;
  outcome: 'added' | 'removed' | 'ordered' | 'failed' | 'skipped';
  reason: string;
}
export interface ApplyPpPlanRequest {
  type: 'APPLY_PP_PLAN';
  requestId: string;
  entityId: string;
  referenceSource?: 'options-grid' | 'exact-record';
  selection?: PpSourceSelection;
  /** Add missing rows, remove the exact rows chosen, set the existing rows to the plan order, or rebuild (remove then re-add) the out-of-order rows. */
  mode?: 'add' | 'remove' | 'order' | 'rebuild';
  rows: PpApplyPlanRow[];
  /** Business code of the paired Notion record. PP429 and PP601 are refused. */
  ppCode: string;
  /** Set only by the operator's own Confirm press; the background refuses anything else. */
  confirm: boolean;
}
export interface ApplyPpPlanResponse {
  source: 'fresh-magento-form';
  requestId: string;
  entityId: string;
  status: 'applied' | 'partial' | 'failed' | 'cancelled' | 'invalid' | 'unavailable' | 'busy' | 'auth';
  mode: 'add' | 'remove' | 'order' | 'rebuild';
  reason: string;
  keptOpen: boolean;
  tabId?: number;
  results: PpApplyPlanResult[];
  /** The helper form read again after the change, so the panel shows what is on the page now. */
  snapshot?: ScanPpDraftResponse;
  readAt?: number;
  readiness?: PpFreshReadiness;
  /** Read-only account of what the order lane saw, when the request set an order. */
  diagnostics?: unknown;
}
/** Press Magento's own Save in the helper tab that holds the apply result, then read it back. */
export interface SavePpFormRequest {
  type: 'SAVE_PP_FORM';
  requestId: string;
  entityId: string;
  tabId: number;
  rows: PpApplyPlanRow[];
  /** How the rows are arranged before the press: 'append' after their face, 'plan' in plan order. */
  arrangement?: 'append' | 'plan';
  /** Business code of the paired Notion record. PP429 and PP601 are refused. */
  ppCode: string;
  /** Set only by the operator's own Confirm press; the background refuses anything else. */
  confirm: boolean;
}
export interface SavePpFormResponse {
  source: 'pp-save';
  requestId: string;
  entityId: string;
  status: 'saved' | 'rejected' | 'unknown' | 'blocked' | 'invalid' | 'unavailable' | 'busy';
  reason: string;
  magentoMessage?: string;
  keptOpen: boolean;
  tabId?: number;
  readAt?: number;
  snapshot?: ScanPpDraftResponse;
  /** A Run's Save: whether the helper page was shown before the press (never pressed when hidden). */
  visibility?: 'visible' | 'restored' | 'hidden';
  sortDiagnostic?: {
    entityId: string;
    before: PpSortCapture;
    after: PpSortCapture;
    outcome: SavePpFormResponse['status'];
  };
}

export interface PpSortCapture {
  at: number;
  available: boolean;
  truncated: boolean;
  rows: Array<{ face: string; name: string; catalogueId: string; sort: string }>;
}

/** What the user confirmed on the summary screen. The background re-plans and stops when it differs. */
export interface PpCopyPlan {
  sourceCode: string;
  targetCode: string;
  sourceRecordId: string;
  sourceLabel: string;
  sourceTitle: string;
  baseSetId: string;
  /** The new attribute set name, `AS>PP0945_<title>`. */
  setName: string;
  /** The new record title, `PP_<title>`. The copied translations (customer labels) are kept as they are. */
  optionTitle: string;
  /** The new PP title, without `PP_`. */
  title: string;
}
export interface PpCopyStep {
  step: 'check' | 'set' | 'duplicate' | 'save' | 'read-back';
  state: 'done' | 'failed' | 'not-run';
  detail: string;
}
export interface PpCopyCheck { field: string; expected: string; actual: string; pass: boolean }
export interface CopyPpResponse {
  source: 'magento-pp-copy';
  requestId: string;
  status: 'off' | 'refused' | 'failed' | 'done';
  reason: string;
  steps: PpCopyStep[];
  /** What exists in Magento after this run, so a stopped copy says what to finish by hand. */
  created: { setId?: string; recordId?: string };
  readBack?: PpCopyCheck[];
  /** Set when the copy exists on the source set and its Save was not confirmed: what "Finish this copy" may finish. */
  rescue?: PpCopyRescue;
  /** Duplicate was followed, the copy's id is unknown and no Save was confirmed: the shop warning, shown in red, with no Finish. */
  shopWarning?: string;
}
/**
 * A stopped copy: record `recordId` (Duplicate's copy) still on the source set, and the run's new set `setId`.
 * `saved`: Save was pressed but not confirmed, so the copy may already be on the new set.
 */
export interface PpCopyRescue { plan: PpCopyPlan; recordId: string; setId: string; saved?: boolean }
/**
 * Finish a stopped copy: only the Save step, for that exact record, after the user's confirmation and
 * a fresh list read proving the record is still the untouched copy on the source set. Never deletes.
 */
export interface FinishPpCopyRequest { type: 'FINISH_PP_COPY'; requestId: string; rescue: PpCopyRescue; confirm: boolean }
export interface FinishPpCopyResponse {
  source: 'magento-pp-copy-finish';
  requestId: string;
  status: 'off' | 'refused' | 'failed' | 'done';
  reason: string;
  readBack?: PpCopyCheck[];
}
/**
 * Copy the ticked PPs, one single copy after another, after one confirmation of the whole list. The
 * background answers once the pre-check passed or failed; the dashboard then reads the progress.
 */
export interface CopyPpBatchRequest {
  type: 'COPY_PP_BATCH';
  requestId: string;
  plans: PpCopyPlan[];
  confirm: boolean;
}
/** The current or last batch copy, for the progress and the end result. */
export interface ReadPpCopyBatchRequest { type: 'READ_PP_COPY_BATCH' }
export interface PpCopyBatchRow {
  sourceCode: string;
  targetCode: string;
  /** 'unknown': the dashboard lost the batch (extension restart) while this row was copying. */
  state: 'not-started' | 'running' | 'done' | 'failed' | 'unknown';
  /** The single copy's own answer: done, or where it stopped and what may exist in Magento. */
  detail: string;
  created: { setId?: string; recordId?: string };
  /** Pre-check problems; any problem in any row means nothing starts. */
  problems?: string[];
  /** The copy is on the source set and its Save was not confirmed; the card offers "Finish this copy". */
  rescue?: PpCopyRescue;
  /** A copy may be on the source set and its id is unknown: the red warning, with no Finish. */
  shopWarning?: string;
}
export interface CopyPpBatchResponse {
  source: 'magento-pp-copy-batch';
  requestId: string;
  status: 'off' | 'none' | 'refused' | 'running' | 'failed' | 'done';
  reason: string;
  rows: PpCopyBatchRow[];
}

/**
 * One PP of a Run: copy it to its new code (or use the copy a past Run left), then remove and add rows
 * on the copy's form and press one Save. The background checks every field again before it acts.
 */
export interface PpBatchPlan {
  /** The copy the user confirmed. */
  copy: PpCopyPlan;
  /** A copy an earlier Run made and did not update: no copy runs, only the update and the Save. */
  copied?: { recordId: string };
  /** The Notion page, its title and its New and Pendências lines as read when the user confirmed. */
  pageId: string;
  name: string;
  newLines: string[];
  pendencias: string[];
  /** The page's last_edited_time when its New lines were read; unchanged at the Run, the body is not read again. */
  lastEditedAt?: string;
  /** When the page body was read (Notion rounds last_edited_time to the minute, so a read close to it is read again). */
  bodyReadAt?: string;
  /** A copy that already holds the New options: the Run only checks it (proof), nothing is written. Needs `copied`. */
  checkOnly?: true;
  /** Rows the copy keeps, rows to add (in Notion order) and rows to remove. */
  keep: PpApplyPlanRow[];
  add: PpApplyPlanRow[];
  remove: PpApplyPlanRow[];
}
/** Run the confirmed PPs one after another, after one confirmation of the whole list. */
export interface RunPpBatchRequest { type: 'RUN_PP_BATCH'; requestId: string; plans: PpBatchPlan[]; confirm: boolean }
/** The current or last Run, for its progress and its end summary. */
export interface ReadPpBatchRequest { type: 'READ_PP_BATCH' }
/** Stop the Run once the PP it is on has finished. */
export interface StopPpBatchRequest { type: 'STOP_PP_BATCH'; requestId: string }
export interface PpBatchRow {
  sourceCode: string;
  targetCode: string;
  state: 'ready' | 'running' | 'done' | 'skipped' | 'error';
  /** The step running now, or where the row ended. */
  step: 'check' | 'copy' | 'update' | 'save' | 'proof' | '';
  /** What happened, in plain words. */
  detail: string;
  /** What this row left in Magento, in plain words (for an Error: what is left to check or finish). */
  left: string;
  created: { setId?: string; recordId?: string };
  /** The copy is stuck on the source set (the copy card's "Finish this copy"). */
  rescue?: PpCopyRescue;
  shopWarning?: string;
  /** Milliseconds per step of this PP. */
  timings?: Partial<Record<'check' | 'copy' | 'update' | 'save' | 'proof', number>>;
  /** The proof checks: the source unchanged, the new record right after Save, and in the final pass. */
  proof?: { source?: 'same' | 'changed' | 'unread'; afterSave?: PpProofResult; final?: PpProofResult };
}
/** ok covers only what was checked; values the tool cannot know are listed in notChecked, never counted as ok. */
export interface PpProofResult { ok: boolean; problems: string[]; notChecked?: string[] }
/** The Run log, kept in the browser for the last Runs: the only record of what a Run wrote. */
export interface ReadPpRunLogRequest { type: 'READ_PP_RUN_LOG' }
export interface PpRunLog {
  runId: string; host: string; startedAt: number; endedAt?: number; status: PpBatchResponse['status']; reason: string;
  pps: Array<PpBatchRow & { sourceRecordId: string; pageId: string; sourceHash?: string; sourceRecord?: unknown; sourceAfterHash?: string; removal?: PpRemovalLog; addition?: PpAdditionLog;
    pageState?: Partial<Record<'update' | 'save', PpPageState>>;
    /** The pause before this PP started, in ms, to spare the server (none before the first PP). */
    pausedBeforeMs?: number;
    /** A copy whose read back failed: each failed check, with a short part of what was expected and what was read. */
    readBack?: Array<{ field: string; expected: string; actual: string }> }>;
  finalPass?: { at: number; checked: number; ok: number; reason: string };
  /** What the proof cannot see. */
  limits: string;
}
export interface PpRunLogResponse { source: 'pp-run-log'; logs: PpRunLog[] }
/**
 * The helper page during a step: shown, brought back, or still hidden (then nothing was written), and how late
 * its timers ran (a hidden page runs them about once a second; more than 0.5 s counts as late).
 */
export interface PpPageState { visibility?: 'visible' | 'restored' | 'hidden'; maxLateMs?: number; late?: number; hidden?: boolean }
/** The add step of one PP: every planned row with its outcome, its grid row (from 0), its times and the page's reason. */
export interface PpAdditionLog {
  planned: number; added: number; ms: number;
  rows: Array<{ face: string; catalogueId: string; technique: string; outcome: string; row?: number; settleMs?: number; ms?: number; reason?: string }>;
}
/** The remove step of one PP: every planned row with its outcome, its grid row (from 0), its times and what proved it. */
export interface PpRemovalLog {
  planned: number; removed: number; ms: number; timers?: { maxLateMs: number; late: number; hidden: boolean };
  rows: Array<{ face: string; catalogueId: string; outcome: string; row?: number; settleMs?: number; proofMs?: number; proof?: string; reason?: string }>;
}
export interface PpBatchResponse {
  source: 'pp-batch';
  requestId: string;
  /** interrupted: the extension restarted during the Run (read from the saved Run state). */
  status: 'off' | 'none' | 'refused' | 'running' | 'stopped' | 'done' | 'interrupted';
  reason: string;
  rows: PpBatchRow[];
  /** When the Run started and ended (ms). */
  startedAt?: number;
  endedAt?: number;
}
