import type { PpListRecord, ScanPpDraftResponse } from '../../../core/messages';
import type { PpCatalogDefinition, PpCatalogIndexRow, PpMigrationDetail } from '../../../shared/ppCatalog';
import { PROTECTED_PP_CODE_LIST, ppBusinessCode } from '../../../page/features/pp-scan/protected';
import { ppListCode, ppListMatch, ppListProtected } from '../../../entrypoints/background/ppList';
import { ppCopiedTo, ppCopyLeftoverSets } from '../../../entrypoints/background/ppCopyPlan';
import { PP_UNSAFE_ROW_PROBLEM, ppLocationTables, ppOptionRows, ppTitleWithoutCode, ppUnclaimedRows, ppUpdatePlan } from './ppPreviewModel';

/**
 * Migration list (part 1, read only). A v2 page is ready when its Estado is Validado and its
 * "Pendências técnicas" toggle has no open point. Ready rows with exactly one Magento record get a
 * suggested new code; the diff compares the page's New table with that record's saved options.
 */

/** New codes start here, so they never look like an old code (v2 codes run up to 967). */
export const PP_MIGRATION_CODE_START = 1000;
/** Magento labels carry four digits (`AS>PP0042_...`). */
export const PP_MIGRATION_CODE_MAX = 9999;
export const PP_MIGRATION_READY_STATUS = 'Validado';

export type PpPendingState = 'none' | 'open' | 'unclear' | 'unknown';

const NONE_LINE = /^sem pend[eê]ncias t[eé]cnicas\s*([.:]?)\s*(.*)$/i;
/** Words that turn "none" into "none, except...": such a line is an open point. */
const EXCEPTION = /(?:^|[^\p{L}])(exceto|excepto|salvo|menos|mas|por[eé]m|contudo|ainda|falta|except)(?![\p{L}])/iu;
/**
 * The only explanations accepted after "Sem pendências técnicas:", compared without case, accents,
 * extra spaces or a trailing full stop. Add a sentence here only when the team uses it for "none".
 */
export const PP_NONE_EXPLANATIONS: readonly string[] = ['opções New confirmadas pelo responsável',
  'as opções New seguem as regras confirmadas pelo responsável'];
const plain = (value: string): string => value.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
  .replace(/\s+/g, ' ').replace(/[\s.]+$/, '').trim();
const ACCEPTED = new Set(PP_NONE_EXPLANATIONS.map(plain));

/**
 * Each line of the toggle is one of: the "none" line (the bare phrase "Sem pendências técnicas",
 * with an optional "." or ":", or the phrase, ":" and a known explanation), an unclear "none" line
 * (the phrase followed by anything else: shown, checked by hand), or an open point (any other line,
 * and "Sem pendências técnicas, exceto X"). Open points win, then unclear lines. No lines, or an
 * unread toggle, is unknown.
 */
export function ppPendencias(lines: string[] | null | undefined): { state: PpPendingState; open: string[] } {
  if (!lines || !lines.length) return { state: 'unknown', open: [] };
  const open: string[] = [], unclear: string[] = [];
  for (const line of lines) {
    const match = NONE_LINE.exec(line.trim());
    if (!match) { open.push(line); continue; }
    const mark = match[1] ?? '', rest = (match[2] ?? '').replace(/[.\s]+$/, '');
    if (!rest) continue;
    if (EXCEPTION.test(rest)) open.push(line);
    else if (!(mark === ':' && ACCEPTED.has(plain(rest)))) unclear.push(line);
  }
  return open.length ? { state: 'open', open } : unclear.length ? { state: 'unclear', open: unclear } : { state: 'none', open: [] };
}

/** A definition the shared table and plan helpers accept, built from an index row and its New column. */
export function ppMigrationDefinition(row: PpCatalogIndexRow, lines: string[]): PpCatalogDefinition {
  return { pageId: row.pageId ?? '00000000-0000-0000-0000-000000000000', code: row.code ?? '', name: row.name ?? '',
    reviewStatus: row.reviewStatus, faces: null, options: row.options ?? null, techniques: null, faceCount: null,
    locationCount: null, body: lines, warnings: [], lastEditedAt: null };
}

/** The New table's locations, or why they cannot be used. */
export function ppMigrationNewTable(definition: PpCatalogDefinition | null): { rows: Array<{ face: string; options: string[] }>; problem: string | null } {
  if (!definition) return { rows: [], problem: 'The page has no New column.' };
  const found = ppLocationTables(definition);
  if (!found.used) return { rows: [], problem: 'The New column has no "Face / local" table.' };
  if (found.unsafe.length) return { rows: [], problem: `${PP_UNSAFE_ROW_PROBLEM}: ${found.unsafe.join(' / ')}` };
  if (!found.rows.length) return { rows: [], problem: 'The New table has no rows.' };
  const empty = found.rows.filter(row => !row.options.length).map(row => row.face);
  if (empty.length) return { rows: found.rows, problem: `No options for ${empty.join(', ')}.` };
  return { rows: found.rows, problem: null };
}

/**
 * The lowest free codes from the start, one per old code, in the order of the old codes, so the
 * same inputs always give the same codes. `used` holds every code taken anywhere (Magento records,
 * attribute set names, every v2 page); protected codes are never offered. Null when none is left.
 */
export function ppSuggestCodes(oldCodes: string[], used: Iterable<string>, start: number = PP_MIGRATION_CODE_START,
  taken: (code: string) => boolean = () => false): Map<string, string | null> {
  const used_ = new Set<string>([...PROTECTED_PP_CODE_LIST]);
  for (const code of used) { const value = ppBusinessCode(code); if (value) used_.add(value); }
  const order = [...new Set(oldCodes)].sort((a, b) => Number(a) - Number(b));
  const out = new Map<string, string | null>();
  let next = Math.max(1, Math.floor(start));
  for (const code of order) {
    while (next <= PP_MIGRATION_CODE_MAX && (used_.has(String(next)) || taken(String(next)))) next++;
    if (next > PP_MIGRATION_CODE_MAX) { out.set(code, null); continue; }
    out.set(code, String(next));
    used_.add(String(next));
    next++;
  }
  return out;
}

export interface PpMigrationFace { face: string; magentoFace: string; added: string[]; same: string[]; review: string[]; removed: string[] }
export interface PpMigrationDiff { faces: PpMigrationFace[]; added: number; same: number; review: number; removed: number }

/** New table against the record's saved options: added, the same, removed, or to review (no exact label or face). */
export function ppMigrationDiff(definition: PpCatalogDefinition, snapshot: ScanPpDraftResponse): PpMigrationDiff | null {
  const plan = ppUpdatePlan({ status: 'found', code: definition.code, checkedAt: '', reason: '', definition }, snapshot);
  if (!plan) return null;
  const faces: PpMigrationFace[] = [];
  const faceOf = (face: string, magentoFace: string): PpMigrationFace => {
    let entry = faces.find(item => item.magentoFace === magentoFace && (magentoFace !== '(not found)' || item.face === face));
    if (!entry) { entry = { face, magentoFace, added: [], same: [], review: [], removed: [] }; faces.push(entry); }
    return entry;
  };
  for (const row of plan.rows) {
    const entry = faceOf(row.face, row.magentoFace);
    (row.action === 'add' ? entry.added : row.action === 'present' ? entry.same : entry.review).push(row.technique);
  }
  for (const option of ppUnclaimedRows(plan.rows, ppOptionRows(snapshot))) {
    faceOf(option.face, option.face).removed.push(option.label || `(id ${option.catalogueId})`);
  }
  const total = (key: 'added' | 'same' | 'review' | 'removed'): number => faces.reduce((sum, face) => sum + face[key].length, 0);
  return { faces, added: total('added'), same: total('same'), review: total('review'), removed: total('removed') };
}

/** unread: a page a Run could use whose body is not read yet; never ready. */
export type PpMigrationState = 'ready' | 'open' | 'check' | 'unread';
export const PP_NOT_READ_YET = 'Not read yet';

export interface PpMigrationRow {
  pageId: string; code: string; name: string; shortOptions: string[] | null;
  state: PpMigrationState;
  /** Why the row is not ready, or what to check by hand. */
  reason: string;
  pending: string[];
  magento: { status: 'one' | 'none' | 'duplicate' | 'protected' | 'unread'; text: string; record?: PpListRecord };
  suggested: string | null;
  newProblem: string | null;
  diff: PpMigrationDiff | null;
  /** New codes of copies already made from this code (set names ending in "(PP<code>)"). */
  copiedTo: string[];
  /** New codes of sets a stopped copy of this code left with no record ("(PP<code>)" set, no record). */
  unfinished?: string[];
}

export interface PpMigrationInput {
  /** Every v2 page from the index read (all Estados). */
  index: PpCatalogIndexRow[];
  /** The New column reads, by page id, for the Validado pages. */
  details: Map<string, PpMigrationDetail>;
  /** The Magento list and the codes its attribute set names hold; null when Magento was not read. */
  /** `labels: false`: the technique labels were not read, so nothing is compared. */
  magento: { records: PpListRecord[]; setCodes: string[] | null; labels?: boolean; copySets?: string[] | null } | null;
  /** The record snapshot the diff reads, from the shared list snapshot. */
  snapshot: (record: PpListRecord) => ScanPpDraftResponse;
  start?: number;
}

export interface PpMigrationList {
  rows: PpMigrationRow[];
  validado: number; ready: number;
  /** Rows whose page body is not read yet (not counted as not ready). */
  unread: number;
  notReady: Array<{ reason: string; count: number }>;
}

const PROTECTED_REASON = 'Protected';

/** The whole list, pure. Rows stay in old-code order. */
export function ppMigrationList(input: PpMigrationInput): PpMigrationList {
  const codeCount = new Map<string, number>();
  for (const row of input.index) {
    const code = ppBusinessCode(row.code ?? '');
    if (code) codeCount.set(code, (codeCount.get(code) ?? 0) + 1);
  }
  const validado = input.index.filter(row => row.reviewStatus === PP_MIGRATION_READY_STATUS);
  const rows: PpMigrationRow[] = validado.map(row => {
    const code = ppBusinessCode(row.code ?? '') ?? '';
    const detail = row.pageId ? input.details.get(row.pageId) : undefined;
    const base = { pageId: row.pageId ?? '', code: code || (row.code ?? ''), name: row.name ?? '', shortOptions: row.options ?? null,
      pending: [] as string[], suggested: null, newProblem: null as string | null, diff: null as PpMigrationDiff | null,
      copiedTo: input.magento && code ? ppCopiedTo(input.magento.records, code) : [],
      unfinished: input.magento && code ? ppCopyLeftoverSets(input.magento.records, input.magento.copySets, code).map(name => ppListCode(name) ?? name) : [] };
    let magento: PpMigrationRow['magento'] = { status: 'unread', text: 'Not read' };
    if (input.magento && code) {
      // The same match and protection check the copy uses, so the list and the copy agree.
      const match = ppListMatch(input.magento.records, code);
      const hit = match.status === 'one' ? ppListProtected(match.records[0]!) : null;
      magento = PROTECTED_PP_CODE_LIST.includes(code) || hit ? { status: 'protected', text: hit && hit !== code ? `Protected (PP${hit})` : 'Protected' }
        : match.status === 'one' ? { status: 'one', text: `Record ${match.records[0]!.entityId}`, record: match.records[0]! }
        : match.status === 'duplicate' ? { status: 'duplicate', text: `${match.records.length} records` }
        : { status: 'none', text: 'Not in Magento' };
    }
    const definition = detail?.status === 'found' && detail.newLines ? ppMigrationDefinition(row, detail.newLines) : null;
    const table = detail?.status === 'found' ? ppMigrationNewTable(definition) : { rows: [], problem: null };
    const newProblem = table.problem ?? (detail?.partial ? 'Part of the New column could not be read.' : null);
    const diff = definition && !table.problem && magento.status === 'one' && input.magento?.labels !== false ? ppMigrationDiff(definition, input.snapshot(magento.record!)) : null;
    const done = (state: PpMigrationState, reason: string, pending: string[] = []): PpMigrationRow =>
      ({ ...base, state, reason, pending, magento, newProblem, diff });
    if (!code) return done('check', 'No usable code');
    if ((codeCount.get(code) ?? 0) > 1) return done('check', 'Code on two pages');
    // With Magento read, a page without one usable record is not opened (it cannot run anyway).
    if (!detail) return input.magento && magento.status !== 'one' ? done('check', `Not read: ${magento.text}`) : done('unread', PP_NOT_READ_YET);
    // The full error stays available as a detail line.
    if (detail.status !== 'found') return done('check', 'Read failed', [detail.reason]);
    if (table.problem?.startsWith(PP_UNSAFE_ROW_PROBLEM)) return done('check', PP_UNSAFE_ROW_PROBLEM);
    const pending = ppPendencias(detail.pendencias);
    if (pending.state === 'open') return done('open', 'Open points', pending.open);
    if (pending.state === 'unclear') return done('check', 'Unclear Pendências line', pending.open);
    if (pending.state === 'unknown') return done('check', detail.pendencias === null ? 'Pendências unreadable' : 'Pendências empty');
    return done('ready', '');
  });
  // Codes go only to ready rows that Part 2 could copy: exactly one Magento record, not protected.
  const copyable = rows.filter(row => row.state === 'ready' && row.magento.status === 'one' && !row.copiedTo.length && !row.unfinished?.length);
  // Record codes are checked with the same ppListMatch the copy uses, so a code it would call taken is never offered.
  const records = input.magento?.records ?? [];
  const used = [...codeCount.keys(), ...(input.magento?.setCodes ?? [])];
  const codes = input.magento ? ppSuggestCodes(copyable.map(row => row.code), used, input.start, code => ppListMatch(records, code).status !== 'none')
    : new Map<string, string | null>();
  for (const row of copyable) row.suggested = codes.get(row.code) ?? null;
  const reasons = new Map<string, number>();
  for (const row of rows) if (row.state !== 'ready' && row.state !== 'unread') {
    reasons.set(row.reason, (reasons.get(row.reason) ?? 0) + 1);
  }
  // A code that is not digits sorts last; Infinity - Infinity is NaN, which falls through to the page id.
  const order = (code: string): number => /^\d+$/.test(code) ? Number(code) : Infinity;
  rows.sort((a, b) => order(a.code) - order(b.code) || a.pageId.localeCompare(b.pageId));
  return { rows, validado: validado.length, ready: rows.filter(row => row.state === 'ready').length,
    unread: rows.filter(row => row.state === 'unread').length,
    notReady: [...reasons].map(([reason, count]) => ({ reason, count })) };
}

const ppCopiedText = (row: PpMigrationRow): string => `Already copied -> ${row.copiedTo.join(', ')}`;
const ppUnfinishedText = (row: PpMigrationRow): string => `Unfinished copy -> ${row.unfinished!.join(', ')}`;

/** Why a ready row gets no suggested code. */
export function ppNoCodeReason(row: PpMigrationRow, magentoRead: boolean): string {
  if (row.state !== 'ready') return '';
  if (!magentoRead) return 'No code (Magento not read)';
  if (row.magento.status === 'protected') return PROTECTED_REASON;
  if (row.copiedTo.length) return ppCopiedText(row);
  if (row.unfinished?.length) return ppUnfinishedText(row);
  if (row.magento.status !== 'one') return 'No code (needs 1 record)';
  return row.suggested ? '' : `No free code up to ${PP_MIGRATION_CODE_MAX}`;
}

/** A row for the copy card: old code, suggested new code, title from the v2 page title without its code. */
export interface PpMigrationSend { sourceCode: string; targetCode: string; title: string }

/** Why a row cannot be sent to the copy card, in a few words; empty when it can. */
export function ppSendBlock(row: PpMigrationRow): string {
  if (row.state === 'unread') return PP_NOT_READ_YET;
  if (row.state !== 'ready') return 'Not ready';
  if (row.magento.status === 'protected') return 'Protected';
  if (row.copiedTo.length) return ppCopiedText(row);
  if (row.unfinished?.length) return ppUnfinishedText(row);
  if (row.magento.status !== 'one') return 'Needs 1 record';
  return row.suggested ? '' : 'No code';
}

/** The picked rows that can be sent, in list order, one per old code. */
export function ppMigrationSendRows(rows: PpMigrationRow[], picked: ReadonlySet<string>): PpMigrationSend[] {
  const out: PpMigrationSend[] = [];
  for (const row of rows) {
    if (!picked.has(row.pageId) || ppSendBlock(row) || out.some(item => item.sourceCode === row.code)) continue;
    out.push({ sourceCode: row.code, targetCode: row.suggested!, title: ppTitleWithoutCode(row.name, row.code).trim() });
  }
  return out;
}
