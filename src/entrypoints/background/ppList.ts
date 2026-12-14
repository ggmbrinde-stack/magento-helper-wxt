// PP read from Magento's own Options Grid list, from a Magento admin tab the user already has open.
//
// One injected, read-only function GETs the grid's list through the page's own `mui/index/render`
// address, found in that page's JSON at run time. The address and its session key stay inside the
// page: they are never stored, logged or sent back, and the rows lose their action links (which
// carry keys) before they leave the page. No form, tab or grid state is touched; nothing is posted.
import type { PpDraftCollection, PpDraftRow, PpDraftTranslation, PpDraftValue, PpListRecord, PpListResponse, ScanPpDraftResponse } from '../../core/messages';
import { PP_ADMIN_HOSTS as HOSTS } from '../../shared/ppHosts';
import { ppBusinessCode, protectedPpCodeIn, PROTECTED_PP_CODE_LIST, PROTECTED_PP_CODES, PROTECTED_PP_ENTITY_IDS } from '../../page/features/pp-scan/protected';

/** An explicit page size, so the user's saved grid page size never decides what is read. */
export const PP_LIST_PAGE_SIZE = 1000;
export const PP_LIST_MAX_PAGES = 5;
const READ_TIMEOUT = 60_000, MAX_TABS = 5;
export const PP_LIST_NAMESPACE = 'toogas_attributesetcustomoptions_attributesetcustomoptions_listing';
export const PP_EDIT_ROUTE = '/toogas_attributesetcustomoptions/attributesetcustomoptions/edit/attributesetcustomoptions_id/';
const SIGN_IN = 'Magento did not return the PP list. Sign in to Magento in that tab, then retry.';

/** One list page, classified inside the page: only a well-formed list carries its rows, nothing else crosses. */
export interface PpListPage { status: number; contentType: string; redirected: boolean; parseError?: boolean; json?: { items: unknown[]; totalRecords: number } }
export interface PpListPageRead {
  /** `blocked`: a request threw before Magento answered (no reply at all), unlike a sign-in page. */
  state: 'no-key' | 'read' | 'blocked' | 'error';
  pages: PpListPage[];
  catalogue?: { state: 'ok' | 'no-source' | 'http' | 'blocked' | 'parse' | 'identity' | 'missing'; entityId?: string; options?: unknown; sets?: string[]; setsCapped?: boolean };
}

/**
 * Runs in the Magento admin tab's isolated content-script world, so page scripts cannot patch the
 * fetch, JSON or DOM parsing it uses. Self-contained: no imports, because `chrome.scripting`
 * serializes it. GET only, same origin only, no redirects followed.
 */
export async function readPpListInPage(args: { pageSize: number; maxPages: number; catalogue: boolean; entityId?: string }): Promise<PpListPageRead> {
  const out: PpListPageRead = { state: 'no-key', pages: [] };
  const form = 'toogas_attributesetcustomoptions_attributesetcustomoptions_form';
  const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
  try {
    const renderIn = (root: ParentNode): URL | null => {
      for (const node of Array.from(root.querySelectorAll('script[type="text/x-magento-init"]'))) {
        const text = node.textContent || '';
        if (text.indexOf('update_url') === -1) continue;
        for (const hit of text.matchAll(/"update_url"\s*:\s*"((?:[^"\\]|\\.)*)"/g)) {
          let value: unknown;
          try { value = JSON.parse('"' + hit[1] + '"'); } catch { continue; }
          if (typeof value !== 'string') continue;
          let url: URL;
          try { url = new URL(value, location.href); } catch { continue; }
          if (url.origin !== location.origin || !/\/mui\/index\/render\/key\/[A-Za-z0-9]+\/?$/.test(url.pathname)) continue;
          return url;
        }
      }
      return null;
    };
    let render = renderIn(document);
    // Only the PP Options Grid page is fetched again: replaying any other admin address could repeat an action.
    if (!render && /^\/[^/]+\/toogas_attributesetcustomoptions\/attributesetcustomoptions\/index(?:\/|$)/.test(location.pathname)) {
      // Magento's mage/apply removes the x-magento-init scripts after load (REA 2026-12-07), so read this page's own HTML once more.
      const response = await fetch(location.href, { method: 'GET', credentials: 'same-origin', redirect: 'manual', cache: 'no-store', headers: { Accept: 'text/html' } })
        .catch(() => null);
      if (response && response.status === 200 && !response.redirected && response.type !== 'opaqueredirect' &&
        (response.headers.get('content-type') || '').indexOf('html') !== -1) render = renderIn(new DOMParser().parseFromString(await response.text(), 'text/html'));
    }
    if (!render) return out;
    out.state = 'read';
    const headers = { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' };
    const items: unknown[] = [];
    for (let current = 1; current <= args.maxPages; current += 1) {
      const url = new URL(render.href);
      url.search = '';
      url.searchParams.set('namespace', 'toogas_attributesetcustomoptions_attributesetcustomoptions_listing');
      url.searchParams.set('sorting[field]', 'attributesetcustomoptions_id');
      url.searchParams.set('sorting[direction]', 'asc');
      url.searchParams.set('filters[placeholder]', 'true');
      // One record only: the grid's id range filter. A grid that ignores it answers with every record.
      if (args.entityId) { url.searchParams.set('filters[attributesetcustomoptions_id][from]', args.entityId); url.searchParams.set('filters[attributesetcustomoptions_id][to]', args.entityId); }
      url.searchParams.set('paging[pageSize]', String(args.pageSize));
      url.searchParams.set('paging[current]', String(current));
      url.searchParams.set('isAjax', 'true');
      let response: Response;
      try { response = await fetch(url.href, { method: 'GET', credentials: 'same-origin', redirect: 'manual', cache: 'no-store', headers }); }
      catch { out.state = 'blocked'; break; }
      const page: PpListPage = { status: response.status, contentType: response.headers.get('content-type') || '',
        redirected: response.redirected || response.type === 'opaqueredirect' };
      let parsed: unknown;
      try { parsed = JSON.parse(await response.text()); } catch { page.parseError = true; }
      // Any other reply (a login page, `ajaxExpired` with its redirect address) stays in the page.
      if (isObject(parsed) && Array.isArray(parsed.items) && typeof parsed.totalRecords === 'number') page.json = { items: parsed.items, totalRecords: parsed.totalRecords };
      out.pages.push(page);
      const json = page.json;
      if (!json || page.status !== 200) break;
      items.push(...json.items);
      if (items.length >= json.totalRecords || !json.items.length) break;
    }
    if (args.catalogue && out.state === 'read') {
      out.catalogue = { state: 'no-source' };
      // Any PP record's edit page carries the technique catalogue; PP429 and PP601 (by entity or label) are never used.
      const source = items.find((item): item is Record<string, unknown> => isObject(item) &&
        /^AS>PP\d{4}/.test(String(item.attribute_set_name)) && !/^AS>PP0*(?:429|601)(?!\d)/.test(String(item.attribute_set_name)) &&
        !['429', '601'].includes(String(item.attributesetcustomoptions_id)) &&
        isObject(item.actions) && isObject(item.actions.edit) && typeof item.actions.edit.href === 'string');
      if (source) {
        const id = String(source.attributesetcustomoptions_id);
        const edit = new URL(String(((source.actions as Record<string, unknown>).edit as Record<string, unknown>).href), location.href);
        if (edit.origin === location.origin && edit.pathname.indexOf('/toogas_attributesetcustomoptions/attributesetcustomoptions/edit/attributesetcustomoptions_id/' + id + '/') !== -1) {
          out.catalogue.entityId = id;
          const response = await fetch(edit.href, { method: 'GET', credentials: 'same-origin', redirect: 'manual', cache: 'no-store', headers: { Accept: 'text/html' } })
            .catch(() => null);
          if (!response) out.catalogue.state = 'blocked';
          else if (response.status !== 200 || response.redirected || response.type === 'opaqueredirect' || (response.headers.get('content-type') || '').indexOf('html') === -1) {
            out.catalogue.state = 'http';
          } else {
            const html = new DOMParser().parseFromString(await response.text(), 'text/html');
            out.catalogue.state = 'missing';
            for (const node of Array.from(html.querySelectorAll('script[type="text/x-magento-init"]'))) {
              let json: unknown;
              try { json = JSON.parse(node.textContent || ''); } catch { out.catalogue.state = 'parse'; continue; }
              const app = isObject(json) && isObject(json['*']) ? json['*']['Magento_Ui/js/core/app'] : undefined;
              const root = isObject(app) && isObject(app.components) ? app.components[form] : undefined;
              if (!isObject(root) || !isObject(root.children)) continue;
              // The form's own record: `config.data` is the record itself, not keyed by id.
              const provider = root.children.attributesetcustomoptions_form_data_source;
              const data = isObject(provider) && isObject(provider.config) ? provider.config.data : undefined;
              if (!isObject(data) || String(data.attributesetcustomoptions_id) !== id) { out.catalogue.state = 'identity'; break; }
              // The name_option field sits under sub_options_items > children > record > children.
              const find = (node: unknown, depth: number): unknown => {
                if (!isObject(node) || depth > 12) return undefined;
                const items = node.sub_options_items;
                const record = isObject(items) && isObject(items.children) ? items.children.record : undefined;
                const field = isObject(record) && isObject(record.children) ? record.children.name_option : undefined;
                if (isObject(field) && isObject(field.config) && Array.isArray(field.config.options)) return field.config.options;
                for (const key of Object.keys(node)) {
                  const found = find(node[key], depth + 1);
                  if (found) return found;
                }
                return undefined;
              };
              const options = find(root.children, 0);
              if (options) { out.catalogue.state = 'ok'; out.catalogue.options = options; }
              // The record's attribute set field lists every attribute set; their names show which codes are taken.
              const setField = (node: unknown, depth: number): unknown => {
                if (!isObject(node) || depth > 12) return undefined;
                const field = node.attribute_set_id;
                if (isObject(field) && isObject(field.config) && Array.isArray(field.config.options)) return field.config.options;
                for (const key of Object.keys(node)) {
                  const found = setField(node[key], depth + 1);
                  if (found) return found;
                }
                return undefined;
              };
              const names: string[] = [];
              let capped = false;
              const walk = (list: unknown): void => {
                if (!Array.isArray(list)) return;
                for (const item of list) {
                  if (!isObject(item)) continue;
                  if (names.length >= 5000) { capped = true; return; }
                  if (Array.isArray(item.value)) walk(item.value);
                  else if (typeof item.label === 'string') names.push(item.label.slice(0, 300));
                  walk(item.optgroup);
                }
              };
              walk(setField(root.children, 0));
              if (names.length) out.catalogue.sets = names;
              if (capped) out.catalogue.setsCapped = true;
              break;
            }
          }
        }
      }
    }
    // Action links carry session keys; they never leave the page.
    for (const item of items) if (isObject(item)) { delete item.actions; delete item.orig_data; }
    return out;
  } catch {
    return { state: 'error', pages: [] };
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const fail = (status: PpListResponse['status'], reason: string, host?: string): PpListResponse =>
  ({ source: 'magento-options-list', status, reason, ...(host ? { host } : {}) });

/**
 * The strict reply check. Only status 200 JSON with an `items` array and a numeric `totalRecords`
 * counts as data; anything else (a login page, a redirect, `{error:true}`) means "sign in", never
 * "0 PPs". Every row of `totalRecords` must have arrived.
 */
export function ppListReply(read: unknown): { status: 'ok'; total: number; items: unknown[] } | { status: PpListResponse['status']; reason: string } {
  if (!isRecord(read) || !Array.isArray(read.pages)) return { status: 'unavailable', reason: 'The Magento list could not be read safely. Retry.' };
  if (read.state === 'no-key') return { status: 'no-key', reason: 'This Magento page did not give the PP list address.' };
  if (read.state === 'blocked') return { status: 'blocked', reason: 'The Magento list request was blocked before Magento answered. This is not a sign-in reply; retry, and report it if it repeats.' };
  if (read.state !== 'read' || !read.pages.length) return { status: 'unavailable', reason: 'The Magento list could not be read safely. Retry.' };
  const items: unknown[] = [];
  let total: number | null = null;
  for (const page of read.pages as PpListPage[]) {
    const json = isRecord(page) ? page.json : undefined;
    if (!isRecord(page) || page.status !== 200 || page.redirected || page.parseError || !/json/i.test(String(page.contentType)) ||
      !isRecord(json) || !Array.isArray(json.items) || typeof json.totalRecords !== 'number' ||
      !Number.isInteger(json.totalRecords) || json.totalRecords < 0) return { status: 'signed-out', reason: SIGN_IN };
    if (total !== null && total !== json.totalRecords) return { status: 'incomplete', reason: 'The Magento list changed while it was read. Retry.' };
    total = json.totalRecords;
    items.push(...json.items);
  }
  if (!total) return { status: 'invalid', reason: 'Magento returned an empty PP list. No PP is assumed missing; retry.' };
  if (items.length !== total) return { status: 'incomplete', reason: `Magento returned ${items.length} of ${total} rows. Preview is blocked; retry.` };
  return { status: 'ok', total, items };
}

/** The form fields kept from each list row, as the edit form names them. */
const FIELDS = ['option_title', 'attribute_set_id', 'option_type', 'is_required', 'sort_order', 'description', 'info_message',
  'placeholder', 'price', 'max_characters', 'allowed_extensions', 'translations', 'store_view'];

/** A set name Copy PP makes: `AS>PP1000_Caneca (PP42)`. */
export const PP_COPY_SET_NAME = /^AS>PP\d{4}_.* \(PP(\d{1,4})\)$/;

/** `AS>PP0042_<title>` → `42`. Only a label that starts with `AS>PP` and four digits has a code. */
export function ppListCode(label: unknown): string | null {
  const match = typeof label === 'string' ? /^AS>PP(\d{4})/.exec(label) : null;
  const code = match ? String(Number(match[1])) : null;
  return code && code !== '0' ? code : null;
}

const draftValue = (value: unknown): PpDraftValue => {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return value as PpDraftValue;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  try { return JSON.parse(JSON.stringify(value) ?? 'null') as PpDraftValue; } catch { return null; }
};

export function ppListRecords(items: unknown[]): { records: PpListRecord[]; skipped: number; repeated: boolean } {
  const records: PpListRecord[] = [], seen = new Set<string>();
  let skipped = 0, repeated = false;
  for (const item of items) {
    const id = isRecord(item) ? item.attributesetcustomoptions_id : undefined;
    const entityId = typeof id === 'number' || typeof id === 'string' ? String(id) : '';
    if (!isRecord(item) || !/^[1-9]\d{0,15}$/.test(entityId)) { skipped++; continue; }
    if (seen.has(entityId)) { repeated = true; continue; }
    seen.add(entityId);
    const label = typeof item.attribute_set_name === 'string' ? item.attribute_set_name.slice(0, 300) : '';
    const fields: Record<string, PpDraftValue> = {};
    for (const field of FIELDS) if (field in item) fields[field] = draftValue(item[field]);
    records.push({ entityId, label, code: ppListCode(label), fields, options: typeof item.options === 'string' ? item.options : null });
  }
  return { records, skipped, repeated };
}

/** Labels and catalogue entries the dashboard can show: digit ids, short non-empty labels, no repeats. */
export function ppListCatalogue(raw: unknown): Array<{ id: string; label: string }> | null {
  if (!Array.isArray(raw)) return null;
  const entries: Array<{ id: string; label: string }> = [];
  for (const option of raw) {
    if (!isRecord(option)) continue;
    const id = String(option.value ?? '').trim(), label = typeof option.label === 'string' ? option.label.trim() : '';
    if (!/^\d{1,16}$/.test(id) || !label || label.length > 200 || entries.some(entry => entry.id === id)) continue;
    entries.push({ id, label });
    if (entries.length >= 400) break;
  }
  return entries.length ? entries : null;
}

/** Turns one injected read into the dashboard reply. Pure, so the whole decision is testable. */
export function ppListResponse(read: unknown, readAt: number, tabHost: string): PpListResponse {
  const host = HOSTS.has(tabHost) ? tabHost : undefined;
  const reply = ppListReply(read);
  if (reply.status !== 'ok' || !('items' in reply)) return fail(reply.status, 'reason' in reply ? reply.reason : SIGN_IN, host);
  if (!host) return fail('invalid', 'The Magento tab is not on a supported host.');
  const { records, skipped, repeated } = ppListRecords(reply.items);
  if (repeated) return fail('incomplete', 'Some Magento rows came twice across list pages. Preview is blocked; retry.', host);
  const response: PpListResponse = { source: 'magento-options-list', status: 'ok', host, readAt, totalRecords: reply.total, records, skipped,
    reason: `Read ${records.length} Magento records from the Options Grid list.${skipped ? ` ${skipped} row(s) without an entity id were left out.` : ''}` };
  const catalogue = isRecord(read) && isRecord(read.catalogue) ? read.catalogue : undefined;
  if (catalogue) {
    const entries = catalogue.state === 'ok' ? ppListCatalogue(catalogue.options) : null;
    const setCodes = Array.isArray(catalogue.sets) ? [...new Set(catalogue.sets.map(ppListCode).filter((code): code is string => !!code))] : undefined;
    const copySets = Array.isArray(catalogue.sets) ? [...new Set(catalogue.sets.filter((name): name is string => typeof name === 'string' && PP_COPY_SET_NAME.test(name)))] : undefined;
    const entityId = typeof catalogue.entityId === 'string' && /^[1-9]\d{0,15}$/.test(catalogue.entityId) ? catalogue.entityId : undefined;
    response.catalogue = entries
      ? { status: 'ok', reason: `${entries.length} technique labels read from record ${entityId}.`, entityId, entries, ...(setCodes ? { setCodes } : {}), ...(setCodes && catalogue.setsCapped === true ? { setCodesCapped: true } : {}),
        ...(copySets ? { copySets } : {}) }
      : { status: 'unavailable', ...(entityId ? { entityId } : {}), reason: catalogue.state === 'no-source' ? 'No PP record offered an edit page for the technique labels.'
        : catalogue.state === 'blocked' ? 'The edit page request for the technique labels was blocked before Magento answered.'
        : catalogue.state === 'http' ? 'The edit page for the technique labels did not load. Sign in to Magento, then retry.'
        : catalogue.state === 'identity' ? 'The edit page named a different record. Technique labels were not used.'
        : 'The technique labels were not found in the edit page.' };
  }
  return response;
}

/** The dashboard's own check of a READ_PP_LIST reply, before any of it is shown or used. */
export function isPpListResponse(value: unknown): value is PpListResponse {
  if (!isRecord(value) || value.source !== 'magento-options-list' || typeof value.reason !== 'string' ||
    !['ok', 'signed-out', 'blocked', 'incomplete', 'no-admin-tab', 'no-key', 'invalid', 'unavailable'].includes(String(value.status))) return false;
  if (value.status !== 'ok') return true;
  const catalogue = value.catalogue;
  return typeof value.host === 'string' && typeof value.readAt === 'number' && Number.isFinite(value.readAt) &&
    typeof value.totalRecords === 'number' && Array.isArray(value.records) && value.records.length === value.totalRecords - Number(value.skipped ?? 0) &&
    value.records.every(record => isRecord(record) && typeof record.entityId === 'string' && /^[1-9]\d{0,15}$/.test(record.entityId) &&
      typeof record.label === 'string' && (record.code === null || (typeof record.code === 'string' && /^[1-9]\d{0,3}$/.test(record.code))) &&
      isRecord(record.fields) && (record.options === null || typeof record.options === 'string')) &&
    (catalogue === undefined || (isRecord(catalogue) && ['ok', 'unavailable'].includes(String(catalogue.status)) && typeof catalogue.reason === 'string' &&
      (catalogue.entries === undefined || (Array.isArray(catalogue.entries) && catalogue.entries.every(entry => isRecord(entry) &&
        typeof entry.id === 'string' && /^\d{1,16}$/.test(entry.id) && typeof entry.label === 'string' && entry.label.length > 0 && entry.label.length <= 200))) &&
      (catalogue.setCodes === undefined || (Array.isArray(catalogue.setCodes) && catalogue.setCodes.every(code => typeof code === 'string' && /^[1-9]\d{0,3}$/.test(code)))) &&
      (catalogue.setCodesCapped === undefined || catalogue.setCodesCapped === true) &&
      (catalogue.copySets === undefined || (Array.isArray(catalogue.copySets) && catalogue.copySets.every(name => typeof name === 'string' && PP_COPY_SET_NAME.test(name))))));
}

/** Exactly one record per code, or the code stops at "needs review". */
export function ppListMatch(records: PpListRecord[], code: unknown): { status: 'one' | 'none' | 'duplicate' | 'invalid'; records: PpListRecord[] } {
  const wanted = ppBusinessCode(code);
  if (!wanted) return { status: 'invalid', records: [] };
  const hits = records.filter(record => record.code === wanted);
  return { status: hits.length === 1 ? 'one' : hits.length ? 'duplicate' : 'none', records: hits };
}

/** A protected code named by the record's code, entity id, label, title or title translations. */
export function ppListProtected(record: PpListRecord): string | null {
  if (record.code && PROTECTED_PP_CODE_LIST.includes(record.code)) return record.code;
  if (PROTECTED_PP_ENTITY_IDS.includes(record.entityId)) return record.entityId;
  return protectedPpCodeIn(record.label) ?? protectedPpCodeIn(record.fields.option_title) ?? protectedPpCodeIn(record.fields.translations);
}

export function ppListRefusal(code: string): string {
  return `Refused: PP${code} is protected. ${PROTECTED_PP_CODES[code] ?? ''} No preview is offered for it.`.replace(/\s+/g, ' ');
}

const MAX_ROWS = 100;
const translation = (value: PpDraftValue): PpDraftTranslation => {
  const result: PpDraftTranslation = { raw: value };
  if (typeof value !== 'string' || !/^\s*[[{]/.test(value)) return result;
  try { result.parsed = draftValue(JSON.parse(value)); } catch { result.parseError = 'Invalid translation JSON.'; }
  return result;
};
const collection = (source: unknown, fields: string[], translated: string[], identity: string[]): PpDraftCollection => {
  if (source === undefined || source === null) return { state: 'missing', rows: [], truncated: false, identifierGaps: 0, skippedPositions: [] };
  if (typeof source !== 'object') return { state: 'invalid', rows: [], truncated: false, identifierGaps: 0, skippedPositions: [] };
  const entries = Object.values(source as Record<string, unknown>);
  const rows: PpDraftRow[] = [], skippedPositions: number[] = [];
  let identifierGaps = 0;
  entries.slice(0, MAX_ROWS).forEach((entry, position) => {
    if (!isRecord(entry)) { skippedPositions.push(position); return; }
    const values: Record<string, PpDraftValue> = {}, translations: Record<string, PpDraftTranslation> = {};
    for (const field of fields) if (field in entry) values[field] = draftValue(entry[field]);
    if (!Object.keys(values).length) { skippedPositions.push(position); return; }
    if (identity.some(field => entry[field] === undefined || entry[field] === null || entry[field] === '')) identifierGaps++;
    for (const field of translated) if (field in entry) translations[field] = translation(values[field] ?? null);
    rows.push({ position, values, translations });
  });
  return { state: 'available', rows, truncated: entries.length > MAX_ROWS, identifierGaps, skippedPositions };
};

/**
 * One list record in the shape the form read produces, so the plan and the result cards work
 * unchanged. The rows are the saved record as the grid lists it, not an edit form.
 */
export function ppListSnapshot(record: PpListRecord, catalogue: Array<{ id: string; label: string }> | null, readAt: number): ScanPpDraftResponse {
  const setId = record.fields.attribute_set_id;
  const setIds = Array.isArray(setId) ? setId : typeof setId === 'string' && setId.includes(',') ? setId.split(',').map(id => id.trim()) : setId === undefined ? [] : [setId];
  const general: Record<string, PpDraftValue> = { ...record.fields };
  const snapshot: ScanPpDraftResponse = {
    version: 1, status: 'ok', entityId: record.entityId, providerEntityId: record.entityId, routePath: PP_EDIT_ROUTE + record.entityId,
    scannedAt: readAt, general, providerAttributeSetId: setIds.length === 1 ? setIds[0]! : draftValue(setId ?? null),
    generalAttributeSetId: setIds as PpDraftValue[],
    locations: { state: 'missing', rows: [], truncated: false, identifierGaps: 0, skippedPositions: [] },
    items: { state: 'missing', rows: [], truncated: false, identifierGaps: 0, skippedPositions: [] },
    warnings: ['Read from the Magento Options Grid list (saved data), not from an edit form.'],
  };
  if (typeof record.fields.translations === 'string') snapshot.generalTranslations = translation(record.fields.translations);
  let parsed: unknown;
  if (!record.options || !record.options.trim()) snapshot.warnings.push('This record has no options in the Magento list.');
  else {
    try { parsed = JSON.parse(record.options); } catch { snapshot.warnings.push('The options of this record are not valid JSON. Needs review.'); }
  }
  if (record.options && parsed === undefined) {
    snapshot.locations.state = 'invalid'; snapshot.items.state = 'invalid';
  } else if (isRecord(parsed)) {
    const faces = isRecord(parsed.sub_options) ? parsed.sub_options.sub_options : undefined;
    const items = isRecord(parsed.sub_options_items) ? parsed.sub_options_items.sub_options_items : undefined;
    snapshot.locations = collection(faces, ['record_id', 'key_id', 'name', 'description', 'img', 'price', 'sort', 'store_view', 'visible', 'is_visible', 'hidden', 'disabled', 'delete'],
      ['name', 'description'], ['record_id', 'key_id']);
    snapshot.items = collection(items, ['record_id', 'parent', 'name', 'name_option', 'price', 'sort', 'store_view', 'visible', 'is_visible', 'hidden', 'disabled', 'delete'],
      ['name'], ['record_id', 'parent']);
  } else if (parsed !== undefined) {
    snapshot.locations.state = 'invalid'; snapshot.items.state = 'invalid';
    snapshot.warnings.push('The options of this record have an unexpected shape. Needs review.');
  }
  if (catalogue) {
    snapshot.catalogue = catalogue;
    const labels: Record<string, string> = {};
    let unknown = 0;
    snapshot.items.rows.forEach(row => {
      const id = String(row.values.name_option ?? '');
      const key = String(row.values.record_id ?? row.position);
      if (!id || key.length > 16) return;
      const entry = catalogue.find(item => item.id === id);
      if (!entry) unknown++;
      labels[key] = entry ? entry.label : `(unknown id ${id.slice(0, 16)})`;
    });
    if (Object.keys(labels).length) snapshot.itemLabels = labels;
    if (unknown) snapshot.warnings.push(`${unknown} technique id(s) are not in the label catalogue. Needs review.`);
    if (unknown) snapshot.status = 'partial';
  } else snapshot.warnings.push('Technique labels are unavailable, so catalogue ids are shown instead.');
  const flags: Array<[boolean, string]> = [
    [snapshot.locations.state !== 'available', `Location collection is ${snapshot.locations.state}.`],
    [snapshot.items.state !== 'available', `Item collection is ${snapshot.items.state}.`],
    [!!snapshot.generalTranslations?.parseError, 'The title translations are not valid JSON.'],
    [[...snapshot.locations.rows, ...snapshot.items.rows].some(row => Object.values(row.translations).some(value => !!value.parseError)), 'One or more row translation values contain invalid JSON.'],
    [!!(snapshot.locations.identifierGaps || snapshot.items.identifierGaps), `Rows with missing or blank identity/parent fields: locations ${snapshot.locations.identifierGaps}, items ${snapshot.items.identifierGaps}.`],
    [!!(snapshot.locations.skippedPositions.length || snapshot.items.skippedPositions.length), 'Unrecognized rows were skipped.'],
    [snapshot.locations.truncated || snapshot.items.truncated, 'The record has more than 100 rows; only the first 100 are shown.'],
  ];
  for (const [hit, warning] of flags) if (hit) { snapshot.status = 'partial'; snapshot.warnings.push(warning); }
  return snapshot;
}

/** An admin tab on a supported host: its address carries a Magento admin secret key. */
const adminTab = (tab: chrome.tabs.Tab): boolean => adminAddress(tab) && tab.status === 'complete' && !tab.pendingUrl && !tab.discarded;
const adminAddress = (tab: chrome.tabs.Tab): boolean => {
  try {
    const url = new URL(tab.url ?? '');
    return url.protocol === 'https:' && HOSTS.has(url.hostname) && !url.port && /\/key\/[A-Za-z0-9]+(?:\/|$)/.test(url.pathname) &&
      Number.isSafeInteger(tab.id) && tab.id! >= 0;
  } catch { return false; }
};

const ASLEEP_REASON = 'Your Magento tab is asleep or still loading. Click it (refresh if needed), then retry.';
const timed = <T>(promise: Promise<T>): Promise<T> => new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error('Read timed out')), READ_TIMEOUT);
  promise.then(value => { clearTimeout(timer); resolve(value); }, error => { clearTimeout(timer); reject(error); });
});

/** Background: find an open Magento admin tab and run the read there. Never a background fetch. */
/** `labelsFor`: the host whose labels the dashboard already holds; another host reads its own. */
export async function readPpList(catalogue: boolean, labelsFor?: string, entityId?: string): Promise<PpListResponse> {
  try {
    const found = (await timed(chrome.tabs.query({ url: [...HOSTS].map(host => `https://${host}/*`) }))).filter(adminAddress);
    // A sleeping (discarded, status 'unloaded') or still loading admin tab is never injected into.
    const tabs = found.filter(adminTab);
    // The PP Options Grid (index route) first, then PP edit tabs, so many edit tabs cannot hide the grid within MAX_TABS.
    const rank = (tab: chrome.tabs.Tab): number => /\/toogas_attributesetcustomoptions\/attributesetcustomoptions\/index(?:\/|$)/.test(tab.url!) ? 0 : /toogas_attributesetcustomoptions/.test(tab.url!) ? 1 : 2;
    tabs.sort((a, b) => rank(a) - rank(b));
    if (!tabs.length && found.length) return fail('unavailable', ASLEEP_REASON);
    if (!tabs.length) return fail('no-admin-tab', 'Open any Magento admin page (for example the Options Grid) and sign in, then retry.');
    let asleep = false, timedOut = false;
    for (const tab of tabs.slice(0, MAX_TABS)) {
      const host = new URL(tab.url!).hostname;
      let injection;
      try {
        // The default (isolated) world: page scripts cannot reach the functions this read uses.
        [injection] = await timed(chrome.scripting.executeScript({
          target: { tabId: tab.id!, frameIds: [0] }, func: readPpListInPage,
          args: [entityId ? { pageSize: 20, maxPages: 1, catalogue: false, entityId }
            : { pageSize: PP_LIST_PAGE_SIZE, maxPages: PP_LIST_MAX_PAGES, catalogue: catalogue && host !== labelsFor }],
        }));
      } catch (error) { if (error instanceof Error && error.message === 'Read timed out') timedOut = true; else asleep = true; continue; }
      const read = injection?.result as PpListPageRead | undefined;
      if (read?.state === 'no-key') continue;
      return ppListResponse(read, Date.now(), host);
    }
    if (asleep) return fail('unavailable', ASLEEP_REASON);
    if (timedOut) return fail('unavailable', 'The Magento tab did not answer in time (the read timed out). Retry, or refresh the tab first.');
    return fail('no-key', 'No open Magento admin page gave the PP list address. Open the PP Options Grid in Magento and check you are signed in, then retry.');
  } catch {
    return fail('unavailable', 'The Magento list could not be read safely. Retry.');
  }
}

/**
 * One record, read again: the grid filtered on its id (one small request). When the grid does not
 * honour the filter, the full list is read instead. Read only, like the list.
 */
export async function readPpRecord(entityId: string, read: typeof readPpList = readPpList): Promise<{ status: PpListResponse['status']; record?: PpListRecord; host?: string; reason: string }> {
  if (!/^[1-9]\d{0,15}$/.test(entityId)) return { status: 'invalid', reason: 'The record id is not valid.' };
  // Any odd answer to the filtered read falls back to the full list, which alone decides "signed out".
  let list = await read(false, undefined, entityId);
  if (list.status !== 'ok' || list.records?.length !== 1 || list.records[0]!.entityId !== entityId) list = await read(false);
  if (list.status !== 'ok' || !list.records) return { status: list.status, reason: list.reason, host: list.host };
  const record = list.records.find(item => item.entityId === entityId);
  return record ? { status: 'ok', record, host: list.host, reason: '' } : { status: 'ok', host: list.host, reason: `Record ${entityId} is not in the Magento list.` };
}
