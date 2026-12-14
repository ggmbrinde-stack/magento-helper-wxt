import {
  getDatabase, loadSettings, queryDatabasePage, listBlockChildrenPage, NotionApiError,
} from '../shared/notion/client';
import {
  PP_CATALOG_DATABASE, ppTableRow, type PpCatalogDefinition, type PpCatalogResponse,
  type PpCatalogIndexPage, type PpMigrationDetail,
} from '../shared/ppCatalog';

const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : {};

function text(value: unknown): string | null {
  if (!Array.isArray(value)) return null;
  const parts = value.map(item => {
    const part = record(item);
    return typeof part.plain_text === 'string' ? part.plain_text : record(part.text).content;
  });
  return parts.every(part => typeof part === 'string') ? parts.join('') : null;
}

/**
 * A table cell's rich-text parts are formatting runs of one text, so they are joined as written: a
 * separator would split one label into pieces. Lines in a cell arrive as "\n" inside the text.
 */
function cellText(value: unknown): string | null {
  if (!Array.isArray(value)) return null;
  const parts = value.map(segment => text([segment]));
  return parts.every(part => typeof part === 'string') ? parts.join('') : null;
}

/**
 * Page body reads keep to about 2.5 requests a second, under Notion's average limit of 3 a second
 * (the Migration list read about 250 a minute, REA 2026-12-10). Every body read takes the next slot.
 */
const NOTION_GAP_MS = 400;
let nextNotionSlot = 0;
async function paced<T>(call: () => Promise<T>): Promise<T> {
  const now = Date.now(), at = Math.max(now, nextNotionSlot);
  nextNotionSlot = at + NOTION_GAP_MS;
  if (at > now) await new Promise(resolve => setTimeout(resolve, at - now));
  return call();
}

/** Summaries only. The dashboard schedules bounded pages after an explicit click. */
export async function loadPpCatalogIndexPage(cursor?: unknown): Promise<PpCatalogIndexPage> {
  const failure = (status: PpCatalogIndexPage['status'], reason: string): PpCatalogIndexPage =>
    ({ status, rows: [], hasMore: false, nextCursor: null, checkedAt: new Date().toISOString(), reason });
  if (cursor !== undefined && (typeof cursor !== 'string' || !cursor || cursor.length > 512)) {
    return failure('invalid', 'The catalogue cursor is invalid. Reload the catalogue.');
  }
  try {
    const { notionToken } = await loadSettings();
    if (!notionToken) return failure('auth', 'Configure the existing Notion integration in Settings.');
    const properties = record(record(await getDatabase(notionToken, PP_CATALOG_DATABASE)).properties);
    if (record(properties['Código PP']).type !== 'rich_text' || record(properties.PP).type !== 'title') {
      return failure('unavailable', 'Catalogue schema incompatible: Código PP must be rich text and PP must be title.');
    }
    const page = await queryDatabasePage(notionToken, PP_CATALOG_DATABASE, undefined, 100, cursor as string | undefined);
    if (page.results.length > 100) return failure('unavailable', 'The catalogue page exceeded the supported page size.');
    return { status: 'page', rows: page.results.map(value => {
      const row = record(value), props = record(row.properties), review = record(props.Estado);
      const reviewName = record(review[review.type === 'status' ? 'status' : 'select']).name;
      return { pageId: typeof row.id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(row.id) ? row.id : null,
        code: text(record(props['Código PP']).rich_text), name: text(record(props.PP).title),
        reviewStatus: typeof reviewName === 'string' ? reviewName : null, options: labels(props['Opções de personalização']),
        lastEditedAt: typeof row.last_edited_time === 'string' ? row.last_edited_time : null };
    }), hasMore: page.hasMore, nextCursor: page.nextCursor, checkedAt: new Date().toISOString(),
    reason: 'Summary page read. Uniqueness and completeness depend on the remaining pages.' };
  } catch (error) {
    if (error instanceof NotionApiError) {
      if (error.status === 401) return failure('auth', 'Notion authentication failed. Check Settings.');
      if (error.status === 403 || error.status === 404) return failure('access', 'The integration cannot access PP Catalog V2.');
      if (error.status === 400 || error.code === 'invalid_response') return failure('unavailable', 'Catalogue API or schema response is incompatible.');
    }
    return failure('network', 'The catalogue read failed. Loaded rows remain incomplete; retry explicitly.');
  }
}

function labels(value: unknown): string[] | null {
  const prop = record(value);
  if (prop.type !== 'multi_select' || !Array.isArray(prop.multi_select)) return null;
  const values = prop.multi_select.map(item => record(item).name);
  return values.every(item => typeof item === 'string') ? values as string[] : null;
}

function count(value: unknown): number | null {
  const prop = record(value);
  return prop.type === 'number' && typeof prop.number === 'number' && Number.isFinite(prop.number)
    ? prop.number : null;
}

/**
 * Media blocks hold a file or a link, not body text, so having no text line is expected and does
 * not make the body partial. Unsupported blocks, unreadable rich text and the caps still do.
 */
const MEDIA_BLOCKS: readonly string[] = ['image', 'file', 'pdf', 'video', 'audio', 'embed', 'bookmark'];

/** Only the selected page's body, with explicit coverage limits and no inference. */
async function readBody(token: string, pageId: string): Promise<{ lines: string[]; partial: boolean }> {
  const lines: string[] = [];
  let requests = 0;
  let blocks = 0;
  let characters = 0;
  let partial = false;
  const visit = async (id: string, depth: number): Promise<void> => {
    let cursor: string | undefined;
    do {
      if (requests >= 8 || blocks >= 400 || characters >= 12000) { partial = true; return; }
      const page = await listBlockChildrenPage(token, id, cursor);
      requests++;
      for (const raw of page.results) {
        if (++blocks > 400 || characters >= 12000) { partial = true; return; }
        const block = record(raw);
        const value = record(block[String(block.type)]);
        let line = text(value.rich_text);
        if (typeof block.type !== 'string' || ('rich_text' in value && line === null)) partial = true;
        // Only known containers, dividers and media blocks can legitimately omit readable text.
        if (block.type === 'unsupported' || (line === null && block.type !== 'table_row' &&
          !['table', 'column_list', 'column', 'divider', ...MEDIA_BLOCKS].includes(String(block.type)))) partial = true;
        if (block.type === 'table_row' && !Array.isArray(value.cells)) partial = true;
        if (block.type === 'table_row' && Array.isArray(value.cells)) {
          const cells = value.cells.map(cellText);
          if (cells.some(cell => cell === null)) partial = true;
          line = ppTableRow(cells.map(cell => cell ?? '[Unreadable cell]'));
        }
        if (line) {
          const remaining = 12000 - characters;
          lines.push(line.slice(0, remaining));
          characters += Math.min(line.length, remaining);
          if (line.length > remaining) partial = true;
        }
        if (block.has_children === true) {
          if (depth >= 3 || typeof block.id !== 'string' || !/^[0-9a-f-]{36}$/i.test(block.id)) partial = true;
          else await visit(block.id, depth + 1);
        }
      }
      if (!page.hasMore) return;
      if (!page.nextCursor || page.nextCursor === cursor) { partial = true; return; }
      cursor = page.nextCursor;
    } while (true);
  };
  await visit(pageId, 0);
  return { lines, partial };
}

/** A Run's fresh check of one page: its Estado and page id, in one paced request. Read only. */
export interface PpReviewState {
  status: 'found' | 'not-found' | 'multiple' | 'auth' | 'access' | 'network';
  pageId: string | null;
  reviewStatus: string | null;
  reason: string;
  /** Notion's last_edited_time of the page, so a Run can tell the page is unchanged. */
  lastEditedAt?: string | null;
}
export async function loadPpReviewState(code: unknown): Promise<PpReviewState> {
  const out = (status: PpReviewState['status'], reason: string, pageId: string | null = null, reviewStatus: string | null = null): PpReviewState =>
    ({ status, pageId, reviewStatus, reason });
  if (typeof code !== 'string' || !code.trim() || code.length > 128) return out('not-found', 'The PP code is empty.');
  try {
    const { notionToken } = await loadSettings();
    if (!notionToken) return out('auth', 'Configure the Notion integration in Settings.');
    const page = await paced(() => queryDatabasePage(notionToken, PP_CATALOG_DATABASE, { property: 'Código PP', rich_text: { equals: code } }, 2));
    if (page.results.length > 1 || page.hasMore) return out('multiple', `Two Notion pages have the code ${code}.`);
    const row = record(page.results[0]);
    if (typeof row.id !== 'string') return out('not-found', `No Notion page has the code ${code}.`);
    const review = record(record(row.properties).Estado);
    const name = record(review[review.type === 'status' ? 'status' : 'select']).name;
    return { ...out('found', '', row.id, typeof name === 'string' ? name : null), lastEditedAt: typeof row.last_edited_time === 'string' ? row.last_edited_time : null };
  } catch (error) {
    if (error instanceof NotionApiError && error.status === 401) return out('auth', 'Notion sign-in failed. Check Settings.');
    if (error instanceof NotionApiError && (error.status === 403 || error.status === 404)) return out('access', 'The integration cannot read PP Catalog V2.');
    return out('network', 'Notion could not be read.');
  }
}

/** User-triggered reference lookup. Uses the existing worker-only credential path. */
export async function loadPpCatalog(code: unknown): Promise<PpCatalogResponse> {
  const rawCode = typeof code === 'string' ? code : '';
  const result = (status: PpCatalogResponse['status'], reason: string, definition?: PpCatalogDefinition): PpCatalogResponse => ({
    status, code: rawCode, checkedAt: new Date().toISOString(), reason,
    ...(definition ? { definition } : {}),
  });
  if (typeof code !== 'string' || !code.trim() || code.length > 128) {
    return result('invalid', 'Enter the exact business PP text (1 to 128 characters).');
  }
  let definition: PpCatalogDefinition | undefined;
  try {
    const { notionToken } = await loadSettings();
    if (!notionToken) return result('auth', 'Configure the existing Notion integration token in Settings first.');
    const database = record(await getDatabase(notionToken, PP_CATALOG_DATABASE));
    const properties = record(database.properties);
    const codeSchema = record(properties['Código PP']);
    if (codeSchema.type !== 'rich_text' || record(properties.PP).type !== 'title') {
      return result('unavailable', 'The catalogue schema is unavailable or incompatible: Código PP must be rich text and PP must be the title.');
    }
    const page = await queryDatabasePage(notionToken, PP_CATALOG_DATABASE,
      { property: 'Código PP', rich_text: { equals: code } }, 2);
    if (page.results.length > 1) return result('multiple', 'Multiple catalogue records matched. No reference was selected.');
    if (page.hasMore) return result('partial', 'The exact lookup was incomplete. A unique match cannot be established.');
    const candidate = page.results[0];
    if (!candidate) return result('not-found', 'No catalogue record matched this exact text. No aliases were tried.');
    const row = record(candidate);
    const props = record(row.properties);
    const matchedCode = text(record(props['Código PP']).rich_text);
    const name = text(record(props.PP).title);
    if (matchedCode !== code || name === null || typeof row.id !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(row.id)) {
      return result('partial', 'The returned identity or title could not be verified exactly. No reference was selected.');
    }
    const review = record(props.Estado);
    const reviewName = record(review[review.type === 'status' ? 'status' : 'select']).name;
    definition = {
      pageId: row.id, code, name,
      reviewStatus: typeof reviewName === 'string' ? reviewName : null,
      faces: labels(props.Faces), options: labels(props['Opções de personalização']),
      techniques: labels(props['Técnicas']),
      faceCount: count(props['Número de faces']), locationCount: count(props['Número de locais possíveis']),
      body: [],
      warnings: [
        'Global faces, techniques and options do not establish assignments to each location.',
        'Missing, blank or unclear fields are unknown, never instructions to remove or overwrite Magento data.',
      ],
      lastEditedAt: typeof row.last_edited_time === 'string' ? row.last_edited_time : null,
    };
    const body = await readBody(notionToken, row.id);
    definition.body = body.lines;
    if (!body.lines.length) definition.warnings.push('No readable body text was available; location-specific details remain unknown.');
    if (body.partial) definition.warnings.push('Body coverage is incomplete: unreadable content or a coverage limit was encountered.');
    return result(body.partial ? 'partial' : 'found', body.partial
      ? 'Reference loaded with incomplete body coverage.' : 'Reference loaded from Notion. Review its status and uncertainties.', definition);
  } catch (error) {
    if (error instanceof NotionApiError) {
      if (error.status === 401) return result('auth', 'Notion authentication failed. Check the existing integration in Settings.', definition);
      if (error.status === 403 || error.status === 404) return result('access', 'The integration cannot access the copied catalogue or its page body. Connector access does not grant extension access.', definition);
      if (error.status === 400 || error.code === 'invalid_response') return result('unavailable', 'The catalogue API or schema is incompatible with the existing client.', definition);
    }
    return result('network', 'The Notion lookup could not complete. Retry explicitly; no Magento data was changed.', definition);
  }
}

const PAGE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BLOCK_ID = /^[0-9a-f-]{36}$/i;
/** Requests for one page: the page, its column lists, the New column, its table and its toggle. */
const MIGRATION_REQUESTS = 12;

/**
 * Migration list: the New column of one v2 page, read only. Converted pages put "New (proposta)"
 * and "Old (original)" side by side in a top-level column list; older copies of both sit inside
 * the "Histórico de apresentação" toggle, which is never opened. Only the New column's lines, its
 * table rows and the first "Pendências técnicas" toggle are read.
 */
export async function loadPpMigrationDetail(pageId: unknown): Promise<PpMigrationDetail> {
  const id = typeof pageId === 'string' && PAGE_ID.test(pageId) ? pageId : '';
  const result = (status: PpMigrationDetail['status'], reason: string, found?: Pick<PpMigrationDetail, 'newLines' | 'pendencias' | 'partial'>): PpMigrationDetail =>
    ({ status, pageId: id, checkedAt: new Date().toISOString(), reason, newLines: null, pendencias: null, partial: false, ...found });
  if (!id) return result('invalid', 'The Notion page id is invalid.');
  try {
    const { notionToken } = await loadSettings();
    if (!notionToken) return result('auth', 'Configure the existing Notion integration in Settings.');
    let requests = 0, partial = false;
    const children = async (blockId: string): Promise<{ blocks: Record<string, unknown>[]; complete: boolean }> => {
      const blocks: Record<string, unknown>[] = [];
      let cursor: string | undefined;
      do {
        if (requests >= MIGRATION_REQUESTS) return { blocks, complete: false };
        const page = await paced(() => listBlockChildrenPage(notionToken, blockId, cursor));
        requests++;
        blocks.push(...page.results.map(record));
        if (!page.hasMore) return { blocks, complete: true };
        if (!page.nextCursor || page.nextCursor === cursor) return { blocks, complete: false };
        cursor = page.nextCursor;
      } while (true);
    };
    const lineOf = (block: Record<string, unknown>): string | null => text(record(block[String(block.type)]).rich_text);
    const opens = (block: Record<string, unknown>): block is Record<string, unknown> & { id: string } =>
      block.has_children === true && typeof block.id === 'string' && BLOCK_ID.test(block.id);

    const top = await children(id);
    if (!top.complete) partial = true;
    let column: Record<string, unknown>[] | null = null;
    find: for (const list of top.blocks) {
      if (list.type !== 'column_list' || !opens(list)) continue;
      const columns = await children(list.id);
      if (!columns.complete) partial = true;
      for (const item of columns.blocks) {
        if (item.type !== 'column' || !opens(item)) continue;
        const inside = await children(item.id);
        const heading = inside.blocks.find(block => /^heading_[123]$/.test(String(block.type)));
        if (heading && /^new\b/i.test((lineOf(heading) ?? '').trim())) {
          if (!inside.complete) partial = true;
          column = inside.blocks;
          break find;
        }
      }
    }
    if (!column) return result('found', partial ? 'The New column was not found in the part of the page that was read.' : 'The page has no New column.', { newLines: null, pendencias: null, partial });

    const newLines: string[] = [];
    let pendencias: string[] | null = null, pendingSeen = false;
    for (const block of column) {
      const type = String(block.type);
      if (type === 'table') {
        if (!opens(block)) { partial = true; continue; }
        const rows = await children(block.id);
        if (!rows.complete) partial = true;
        for (const row of rows.blocks) {
          const cells = row.type === 'table_row' && Array.isArray(record(row.table_row).cells)
            ? (record(row.table_row).cells as unknown[]).map(cellText) : null;
          if (!cells || cells.some(cell => cell === null)) { partial = true; continue; }
          newLines.push(ppTableRow(cells as string[]));
        }
        continue;
      }
      const line = lineOf(block);
      if (type === 'toggle' && !pendingSeen && /^pend[eê]ncias t[eé]cnicas/i.test((line ?? '').trim())) {
        pendingSeen = true;
        if (!opens(block)) { pendencias = []; continue; }
        const items = await children(block.id);
        const lines = items.blocks.map(item => opens(item) ? null : lineOf(item));
        // A nested item or an unreadable one would hide a point, so the toggle then counts as unread.
        pendencias = items.complete && lines.every(item => typeof item === 'string')
          ? (lines as string[]).map(item => item.trim()).filter(Boolean) : null;
        continue;
      }
      if (line) newLines.push(line);
    }
    return result('found', 'New column read.', { newLines, pendencias, partial });
  } catch (error) {
    if (error instanceof NotionApiError) {
      if (error.status === 401) return result('auth', 'Notion authentication failed. Check Settings.');
      if (error.status === 403 || error.status === 404) return result('access', 'The integration cannot access this PP Catalog V2 page.');
      if (error.status === 400 || error.code === 'invalid_response') return result('unavailable', 'The Notion page response is incompatible.');
    }
    return result('network', 'The Notion page read failed. Retry explicitly.');
  }
}
