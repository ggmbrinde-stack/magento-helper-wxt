// The Migration list read, shared by the Run list and the Migration list in Details. Read only.
// It keeps the Notion load down: the Magento list is read first, page bodies are read only for
// Validado pages with exactly one Magento record (the only ones a Run can use), in old-code order and
// only until enough PPs for the next Run are found; "Read more" goes on from there. An unchanged page
// (same last edited time) comes from a cache kept in this browser instead of Notion. The background
// paces the body reads under Notion's rate limit.
import type { PpListResponse } from '../../../core/messages';
import { PpMigrationDetailSchema, type PpCatalogIndexRow, type PpMigrationDetail } from '../../../shared/ppCatalog';
import { isPpListResponse, ppListMatch, ppListProtected, ppListSnapshot } from '../../../entrypoints/background/ppList';
import { PROTECTED_PP_CODE_LIST, ppBusinessCode } from '../../../page/features/pp-scan/protected';
import { loadPpIndex } from './ppPreviewModel';
import { PP_MIGRATION_READY_STATUS, ppMigrationList, type PpMigrationList } from './ppMigrationModel';
import { ppRunRows } from './ppRunModel';

/** Page bodies are read until this many PPs a Run can still act on (copy or update) are found. */
export const PP_MIGRATION_READ_TARGET = 25;

export interface PpMigrationLoaded {
  list: PpMigrationList;
  notionAt: string | undefined;
  magento: { readAt: number; host: string | undefined; setCodes: boolean; setsCapped: boolean; labels: boolean } | null;
  /** Validado pages not read because they have no single Magento record. */
  skipped: number;
  /** Bodies read from Notion, and bodies taken from the cache, over this list's reads. */
  read: number; cached: number;
  magentoReason: string;
  index: PpCatalogIndexRow[];
  details: Map<string, PpMigrationDetail>;
  /** The Magento list as read, for the Run plans. */
  magentoList: PpListResponse | null;
  /** The pages a Run can use, in read order (lowest old code first). */
  order: string[];
  /** Of those, the pages whose body is not read yet. */
  unread: number;
}
export type PpMigrationLoad = { kind: 'idle' } | { kind: 'error'; text: string } | { kind: 'done'; loaded: PpMigrationLoaded };

/** `target`: ready PPs to find (0 reads only the picked pages); `pick`: pages read first, whatever the target. */
export interface PpMigrationReadOptions { target?: number; pick?: (row: PpCatalogIndexRow) => boolean }

// In chrome.storage.local, so it survives a new build and a browser restart; entries for pages no
// longer in the index are dropped, and the cap is above the number of v2 pages.
const CACHE_KEY = 'ppMigrationDetailCache', CACHE_CAP = 2000;
// Notion rounds last_edited_time down to the minute, so an edit in the minute of the body read keeps the
// same time. A cached body is trusted only when it was read 2 minutes or more after that time (as in the Run).
const RECENT_MS = 120_000;
type Cache = Record<string, { at: string; detail: PpMigrationDetail }>;
/** Only entries that still match the body format are kept, so a format change can never serve a bad entry. */
async function readCache(): Promise<Cache> {
  let value: unknown;
  try { value = (await chrome.storage.local.get(CACHE_KEY))?.[CACHE_KEY]; } catch { return {}; }
  if (!value || typeof value !== 'object') return {};
  const cache: Cache = {};
  for (const [pageId, entry] of Object.entries(value as Record<string, unknown>)) {
    const at = (entry as { at?: unknown } | null)?.at, detail = PpMigrationDetailSchema.safeParse((entry as { detail?: unknown } | null)?.detail);
    if (typeof at === 'string' && detail.success && detail.data.pageId === pageId) cache[pageId] = { at, detail: detail.data };
  }
  return cache;
}
async function writeCache(cache: Cache, pages: ReadonlySet<string>): Promise<void> {
  const entries = Object.entries(cache).filter(([pageId]) => pages.has(pageId)).slice(-CACHE_CAP);
  try { await chrome.storage.local.set({ [CACHE_KEY]: Object.fromEntries(entries) }); } catch { /* the cache is only a saving */ }
}
/** The cached body, only when the page is unchanged since a body read that Notion's minute rounding cannot hide. */
export function ppCachedDetail(hit: { at: string; detail: PpMigrationDetail } | undefined, lastEditedAt: string | null | undefined): PpMigrationDetail | null {
  if (!hit || !lastEditedAt || hit.at !== lastEditedAt || hit.detail.status !== 'found') return null;
  return Date.parse(hit.detail.checkedAt) - Date.parse(lastEditedAt) >= RECENT_MS ? hit.detail : null;
}

export async function loadPpMigration(progress: (text: string) => void, stopped: () => boolean,
  options: PpMigrationReadOptions = {}): Promise<PpMigrationLoad> {
  progress('Reading Notion...');
  const index = await loadPpIndex(cursor => chrome.runtime.sendMessage({ type: 'FETCH_PP_CATALOG_INDEX_PAGE', ...(cursor ? { cursor } : {}) }),
    rows => progress(`Reading Notion... ${rows.length} pages`), stopped);
  if (stopped()) return { kind: 'idle' };
  if (index.coverage !== 'complete') return { kind: 'error', text: index.reason };

  progress('Reading Magento...');
  let list: PpListResponse | null = null;
  try { const raw: unknown = await chrome.runtime.sendMessage({ type: 'READ_PP_LIST', catalogue: true }); list = isPpListResponse(raw) ? raw : null; } catch { list = null; }
  if (stopped()) return { kind: 'idle' };
  const magentoOk = list?.status === 'ok' && list.records ? list : null;

  // Lowest old codes first.
  const validado = index.rows.filter((row): row is PpCatalogIndexRow & { pageId: string } => row.reviewStatus === PP_MIGRATION_READY_STATUS && !!row.pageId)
    .sort((a, b) => (Number(a.code) || Infinity) - (Number(b.code) || Infinity) || a.pageId.localeCompare(b.pageId));
  // With Magento read, only pages a Run can use are opened: one record, not protected.
  const usable = (row: PpCatalogIndexRow): boolean => {
    if (!magentoOk?.records) return true;
    const code = ppBusinessCode(row.code ?? '');
    if (!code || PROTECTED_PP_CODE_LIST.includes(code)) return false;
    const match = ppListMatch(magentoOk.records, code);
    return match.status === 'one' && !ppListProtected(match.records[0]!);
  };
  const order = validado.filter(usable).map(row => row.pageId);
  const base: PpMigrationLoaded = build({ index: index.rows, details: new Map(), magentoList: magentoOk, notionAt: index.checkedAt,
    magentoReason: magentoOk ? '' : list?.reason ?? 'Open a Magento admin tab, then read again.', order,
    skipped: validado.length - order.length, read: 0, cached: 0 });
  return readPpMigrationPages(base, progress, stopped, { target: PP_MIGRATION_READ_TARGET, ...options });
}

type State = Pick<PpMigrationLoaded, 'index' | 'details' | 'magentoList' | 'notionAt' | 'magentoReason' | 'order' | 'skipped' | 'read' | 'cached'>;

/**
 * Reads more page bodies of a loaded list: the picked pages first, then the next pages in order until
 * `target` more PPs a Run can act on are found. A Stop keeps what was read. The index and the Magento
 * list are not read again: the Run checks each PP again before it changes anything.
 */
export async function readPpMigrationPages(loaded: PpMigrationLoaded, progress: (text: string) => void, stopped: () => boolean,
  options: PpMigrationReadOptions = {}): Promise<PpMigrationLoad> {
  const target = options.target ?? PP_MIGRATION_READ_TARGET;
  const state: State = { ...loaded, details: new Map(loaded.details) };
  const byId = new Map(state.index.filter(row => row.pageId).map(row => [row.pageId!, row]));
  const todo = state.order.filter(pageId => !state.details.has(pageId)).map(pageId => byId.get(pageId)!);
  const first = options.pick ? todo.filter(options.pick) : [];
  const queue = [...first, ...todo.filter(row => !first.includes(row))];
  // One page's row alone (with the pages sharing its code), as the Run list would show it.
  const runnable = (row: PpCatalogIndexRow): boolean => {
    const code = ppBusinessCode(row.code ?? '');
    const one = build({ ...state, index: state.index.filter(item => ppBusinessCode(item.code ?? '') === code),
      details: new Map([[row.pageId!, state.details.get(row.pageId!)!]]) });
    return state.magentoList ? ppRunRows(one).rows.some(item => item.status === 'new' || item.status === 'update')
      : one.list.rows.some(item => item.pageId === row.pageId && item.state === 'ready');
  };
  const pages = new Set(byId.keys());
  const cache = await readCache();
  let found = 0, fresh = 0;
  // The cache is saved as the read goes, so a Stop or an error keeps the bodies read so far.
  for (const [at, row] of queue.entries()) {
    if (at >= first.length && found >= target) break;
    if (stopped()) break;
    const pageId = row.pageId!;
    const hit = ppCachedDetail(cache[pageId], row.lastEditedAt);
    if (hit) { state.details.set(pageId, hit); state.cached++; }
    else {
      progress(at < first.length ? `Reading page ${at + 1} of ${first.length}...` : `Reading pages... ${found} of ${target} ready PP(s) found`);
      let detail: PpMigrationDetail | null = null;
      try {
        const parsed = PpMigrationDetailSchema.safeParse(await chrome.runtime.sendMessage({ type: 'FETCH_PP_MIGRATION_DETAIL', pageId }));
        detail = parsed.success ? parsed.data : null;
      } catch { detail = null; }
      state.read++; fresh++;
      state.details.set(pageId, detail ?? { status: 'unavailable', pageId, checkedAt: new Date().toISOString(),
        reason: 'The reply could not be read.', newLines: null, pendencias: null, partial: false });
      if (detail?.status === 'found' && row.lastEditedAt) { delete cache[pageId]; cache[pageId] = { at: row.lastEditedAt, detail }; }
      if (fresh % 25 === 0) await writeCache(cache, pages);
      // Without a token or access every page fails the same way; stop and say so once.
      if (detail && (detail.status === 'auth' || detail.status === 'access')) { await writeCache(cache, pages); return { kind: 'error', text: detail.reason }; }
    }
    if (runnable(row)) found++;
  }
  await writeCache(cache, pages);
  return { kind: 'done', loaded: build(state) };
}

function build(state: State): PpMigrationLoaded {
  const magentoOk = state.magentoList;
  const entries = magentoOk?.catalogue?.entries ?? null, readAt = magentoOk?.readAt ?? Date.now();
  const list = ppMigrationList({ index: state.index, details: state.details,
    magento: magentoOk ? { records: magentoOk.records ?? [], setCodes: magentoOk.catalogue?.setCodes ?? null, labels: !!entries,
      copySets: magentoOk.catalogue?.copySets ?? null } : null,
    snapshot: record => ppListSnapshot(record, entries, readAt) });
  return { ...state, list, unread: state.order.filter(pageId => !state.details.has(pageId)).length,
    magento: magentoOk ? { readAt: magentoOk.readAt ?? readAt, host: magentoOk.host, setCodes: !!magentoOk.catalogue?.setCodes, labels: !!entries,
      setsCapped: magentoOk.catalogue?.setCodesCapped === true } : null };
}
