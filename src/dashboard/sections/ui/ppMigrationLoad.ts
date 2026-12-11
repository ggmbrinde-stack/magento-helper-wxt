// The Migration list read, shared by the Run list and the Migration list in Details. Read only.
// It keeps the Notion load down: the Magento list is read first, page bodies are read only for
// Validado pages with exactly one Magento record (the only ones a Run can use), and an unchanged page
// (same last edited time) comes from this session's cache instead of Notion. The background paces the
// body reads under Notion's rate limit.
import type { PpListResponse } from '../../../core/messages';
import { PpMigrationDetailSchema, type PpCatalogIndexRow, type PpMigrationDetail } from '../../../shared/ppCatalog';
import { isPpListResponse, ppListMatch, ppListProtected, ppListSnapshot } from '../../../entrypoints/background/ppList';
import { PROTECTED_PP_CODE_LIST, ppBusinessCode } from '../../../page/features/pp-scan/protected';
import { loadPpIndex } from './ppPreviewModel';
import { PP_MIGRATION_PAGE_CAP, PP_MIGRATION_READY_STATUS, ppMigrationList, type PpMigrationList } from './ppMigrationModel';

export interface PpMigrationLoaded {
  list: PpMigrationList;
  notionAt: string | undefined;
  magento: { readAt: number; host: string | undefined; setCodes: boolean; setsCapped: boolean; labels: boolean } | null;
  /** Validado pages left unread by the page cap. */
  unread: number;
  /** Validado pages not read because they have no single Magento record. */
  skipped: number;
  /** Bodies read from Notion this time, and bodies taken from the cache. */
  read: number; cached: number;
  magentoReason: string;
  index: PpCatalogIndexRow[];
  details: Map<string, PpMigrationDetail>;
  /** The Magento list as read, for the Run plans. */
  magentoList: PpListResponse | null;
}
export type PpMigrationLoad = { kind: 'idle' } | { kind: 'error'; text: string } | { kind: 'done'; loaded: PpMigrationLoaded };

const CACHE_KEY = 'ppMigrationDetails', CACHE_CAP = 400;
type Cache = Record<string, { at: string; detail: PpMigrationDetail }>;
async function readCache(): Promise<Cache> {
  try { const stored = await chrome.storage.session.get(CACHE_KEY); const value = stored?.[CACHE_KEY]; return value && typeof value === 'object' ? value as Cache : {}; }
  catch { return {}; }
}
async function writeCache(cache: Cache): Promise<void> {
  const entries = Object.entries(cache).slice(-CACHE_CAP);
  try { await chrome.storage.session.set({ [CACHE_KEY]: Object.fromEntries(entries) }); } catch { /* the cache is only a saving */ }
}

export async function loadPpMigration(progress: (text: string) => void, stopped: () => boolean): Promise<PpMigrationLoad> {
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

  // Lowest old codes first, so a capped run always reads the same pages.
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
  const wanted = validado.filter(usable), skipped = new Set(validado.filter(row => !usable(row)).map(row => row.pageId));
  const pages = wanted.slice(0, PP_MIGRATION_PAGE_CAP);
  const unread = new Set(wanted.slice(PP_MIGRATION_PAGE_CAP).map(row => row.pageId));
  const details = new Map<string, PpMigrationDetail>();
  const cache = await readCache();
  let read = 0, cached = 0;
  for (const [at, row] of pages.entries()) {
    if (stopped()) return { kind: 'idle' };
    const hit = row.lastEditedAt ? cache[row.pageId] : undefined;
    if (hit && hit.at === row.lastEditedAt && hit.detail.status === 'found') { details.set(row.pageId, hit.detail); cached++; continue; }
    progress(`Reading pages ${at + 1} of ${pages.length}...`);
    let detail: PpMigrationDetail | null = null;
    try {
      const parsed = PpMigrationDetailSchema.safeParse(await chrome.runtime.sendMessage({ type: 'FETCH_PP_MIGRATION_DETAIL', pageId: row.pageId }));
      detail = parsed.success ? parsed.data : null;
    } catch { detail = null; }
    read++;
    details.set(row.pageId, detail ?? { status: 'unavailable', pageId: row.pageId, checkedAt: new Date().toISOString(),
      reason: 'The reply could not be read.', newLines: null, pendencias: null, partial: false });
    if (detail?.status === 'found' && row.lastEditedAt) { delete cache[row.pageId]; cache[row.pageId] = { at: row.lastEditedAt, detail }; }
    // Without a token or access every page fails the same way; stop and say so once.
    if (detail && (detail.status === 'auth' || detail.status === 'access')) return { kind: 'error', text: detail.reason };
  }
  await writeCache(cache);
  if (stopped()) return { kind: 'idle' };

  const entries = magentoOk?.catalogue?.entries ?? null, readAt = magentoOk?.readAt ?? Date.now();
  const result = ppMigrationList({ index: index.rows, details,
    magento: magentoOk ? { records: magentoOk.records ?? [], setCodes: magentoOk.catalogue?.setCodes ?? null, labels: !!entries,
      copySets: magentoOk.catalogue?.copySets ?? null } : null,
    snapshot: record => ppListSnapshot(record, entries, readAt), unread });
  return { kind: 'done', loaded: { list: result, notionAt: index.checkedAt, unread: unread.size, skipped: skipped.size, read, cached,
    magento: magentoOk ? { readAt: magentoOk.readAt ?? readAt, host: magentoOk.host, setCodes: !!magentoOk.catalogue?.setCodes, labels: !!entries,
      setsCapped: magentoOk.catalogue?.setCodesCapped === true } : null,
    magentoReason: magentoOk ? '' : list?.reason ?? 'Open a Magento admin tab, then read again.',
    index: index.rows, details, magentoList: magentoOk } };
}
