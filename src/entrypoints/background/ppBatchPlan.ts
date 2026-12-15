// The keep, add and remove rows of one PP of a Run, from its Notion New table against a Magento form
// or list record. The dashboard uses them for the list and the confirmation; the Run computes them again
// from fresh reads before it changes anything, so both always agree on what a PP needs.
import type { PpApplyPlanRow, PpCopyPlan, PpListRecord, PpProofResult, ScanPpDraftResponse } from '../../core/messages';
import { ppMigrationDefinition, ppMigrationNewTable } from '../../dashboard/sections/ui/ppMigrationModel';
import { ppFaceRows, ppOptionRows, ppStoreValues, ppText, ppUnclaimedRows, ppUpdatePlan } from '../../dashboard/sections/ui/ppPreviewModel';
import { ppCopySetIds, ppCopySetName } from './ppCopyPlan';

/** At most this many PPs in one Run (user decision 2026-12-10: 5; 2026-12-15: 10, then 25 after two clean Runs, a later decision). */
export const PP_BATCH_CAP = 10;
/** The pause between two PPs of a Run, to spread the load on the Magento server (user decision 2026-12-15). */
export const PP_RUN_PAUSE_MS = 15_000;
export const PP_BATCH_OFF_REASON = 'Run is switched off in this version: it needs both Copy PP and PP Apply/Save on. Nothing was changed in Magento.';
export const ppBatchCapReason = (count: number): string => `${count} PPs are ticked. One Run takes at most ${PP_BATCH_CAP}. Nothing was started.`;

export interface PpBatchRows { keep: PpApplyPlanRow[]; add: PpApplyPlanRow[]; remove: PpApplyPlanRow[]; problem: string }

/** What one PP needs: the rows it keeps, adds (Notion order) and removes; or why it cannot run. */
export function ppBatchRows(page: { pageId: string; code: string; name: string }, newLines: readonly string[], form: ScanPpDraftResponse): PpBatchRows {
  const none = (problem: string): PpBatchRows => ({ keep: [], add: [], remove: [], problem });
  const definition = ppMigrationDefinition({ pageId: page.pageId, code: page.code, name: page.name, reviewStatus: 'Validado' }, [...newLines]);
  const table = ppMigrationNewTable(definition);
  if (table.problem) return none(table.problem);
  const plan = ppUpdatePlan({ status: 'found', code: page.code, checkedAt: '', reason: '', definition }, form);
  if (!plan) return none('The Magento options could not be compared with the New table.');
  // Each review row is named (face, option, why), so the Run's row and its log say which one.
  if (plan.review) return none(`${plan.review} option(s) need a review: no exact Magento label or face. ` +
    plan.rows.filter(row => row.action === 'review').map(row => `${row.face}: "${row.technique}" (${row.note})`).join('; ') + '.');
  if (plan.rows.some(row => !/^[1-9]\d{0,15}$/.test(row.catalogueId))) return none('An option has no Magento catalogue id.');
  const row = (item: PpApplyPlanRow): PpApplyPlanRow => ({ face: item.face, magentoFace: item.magentoFace, technique: item.technique, catalogueId: item.catalogueId });
  // A Magento row is removed by its face and catalogue id only (its name may be blank, as in PP42); one with no id is never guessed.
  const unclaimed = ppUnclaimedRows(plan.rows, ppOptionRows(form));
  const unknown = unclaimed.filter(option => !/^[1-9]\d{0,15}$/.test(option.catalogueId));
  if (unknown.length) return none(`${unknown.length} Magento option(s) to remove have no catalogue id, so they cannot be identified: ${unknown.map(option => `${option.face} row ${option.position + 1}`).join(', ')}. Check them by hand.`);
  return {
    keep: plan.rows.filter(item => item.action === 'present').map(row),
    add: plan.rows.filter(item => item.action === 'add').map(row),
    remove: unclaimed.map(option =>
      ({ face: option.face, magentoFace: option.face, technique: option.label || option.catalogueId, catalogueId: option.catalogueId })),
    problem: '',
  };
}

const keyOf = (row: { magentoFace: string; catalogueId: string }): string => `${row.magentoFace.replace(/\s+/g, ' ').trim().toLowerCase()}|${row.catalogueId}`;
const sorted = (rows: ReadonlyArray<{ magentoFace: string; catalogueId: string }>): string => rows.map(keyOf).sort().join('\n');

/** The same rows: keep and remove in any order, add in the same (Notion) order. */
export function ppSameBatchRows(a: Pick<PpBatchRows, 'keep' | 'add' | 'remove'>, b: Pick<PpBatchRows, 'keep' | 'add' | 'remove'>): boolean {
  return sorted(a.keep) === sorted(b.keep) && sorted(a.remove) === sorted(b.remove) && a.add.map(keyOf).join('\n') === b.add.map(keyOf).join('\n');
}

/** A form that holds exactly the planned rows: nothing to add, nothing to remove, and the kept rows are keep plus add. */
export function ppBatchDone(rows: PpBatchRows, planned: Pick<PpBatchRows, 'keep' | 'add'>): boolean {
  return !rows.problem && !rows.add.length && !rows.remove.length && sorted(rows.keep) === sorted([...planned.keep, ...planned.add]);
}

/** The faces and catalogue ids of a form, to tell whether a copy still holds its source's options. */
export function ppOptionKeys(form: ScanPpDraftResponse): string {
  return ppOptionRows(form).map(option => keyOf({ magentoFace: option.face, catalogueId: option.catalogueId })).sort().join('\n');
}

const text = (value: unknown): string => typeof value === 'string' ? value : '';

/** The copy plan of a copy an earlier Run made, rebuilt from the source and the copy records. */
export function ppCopiedPlan(source: PpListRecord, copy: PpListRecord, sourceCode: string): PpCopyPlan {
  const optionTitle = text(copy.fields.option_title);
  return { sourceCode, targetCode: copy.code ?? '', sourceRecordId: source.entityId, sourceLabel: source.label,
    sourceTitle: text(source.fields.option_title), baseSetId: ppCopySetIds(source.fields.attribute_set_id)[0] ?? '',
    setName: copy.label, optionTitle, title: optionTitle.replace(/^PP_/, '') };
}

/**
 * Why an earlier copy cannot take an update-only Run, or '' when it can: the copy is the only record
 * on its own set made by Copy PP from this code, its title is the plan's, and its options are still the
 * source's old options. (Its set's product count is not read here.)
 */
/** `options`: 'source' (a copy still to update must hold the source's options) or 'any' (a copy only checked). */
export function ppCopiedProblem(records: readonly PpListRecord[], plan: PpCopyPlan, recordId: string,
  sourceForm: ScanPpDraftResponse, copyForm: ScanPpDraftResponse, options: 'source' | 'any' = 'source'): string {
  const copy = records.find(record => record.entityId === recordId);
  if (!copy || copy.code !== plan.targetCode) return `PP${plan.targetCode} is no longer record ${recordId}.`;
  if (copy.label !== plan.setName || !copy.label.endsWith(`(PP${plan.sourceCode})`)) return `Record ${recordId} is not on the set Copy PP made from PP${plan.sourceCode}.`;
  if (text(copy.fields.option_title) !== plan.optionTitle) return `Record ${recordId} has another title now.`;
  // The set name Copy PP gives, rebuilt from the record itself: "AS>PP<new>_<title> (PP<old>)".
  if (!plan.optionTitle.startsWith('PP_') || copy.label !== ppCopySetName(plan.targetCode, plan.optionTitle.slice(3), plan.sourceCode)) {
    return `Record ${recordId} is not on a set named the way Copy PP names it.`;
  }
  const sets = ppCopySetIds(copy.fields.attribute_set_id);
  if (sets.length !== 1) return `Record ${recordId} links ${sets.length} attribute sets.`;
  const others = records.filter(record => record.entityId !== recordId && ppCopySetIds(record.fields.attribute_set_id).includes(sets[0]!));
  if (others.length) return `Set ${sets[0]} also holds record ${others.map(record => record.entityId).join(', ')}.`;
  if (options === 'source' && ppOptionKeys(copyForm) !== ppOptionKeys(sourceForm)) return `The options of PP${plan.targetCode} are no longer the options of PP${plan.sourceCode}: someone changed them. Check it by hand.`;
  return '';
}

/**
 * A short look at where two long values first differ (the options are one long JSON text): up to 160 characters
 * each, from shortly before the first difference. Short values are kept whole.
 */
export function ppShortDiff(expected: string, actual: string, size = 160): { expected: string; actual: string } {
  if (expected.length <= size && actual.length <= size) return { expected, actual };
  let at = 0;
  while (at < expected.length && at < actual.length && expected[at] === actual[at]) at++;
  const from = Math.max(0, at - 40);
  const cut = (value: string): string => (from ? '...' : '') + value.slice(from, from + size) + (value.length > from + size ? '...' : '');
  return { expected: cut(expected), actual: cut(actual) };
}

/** What the proof checks and what it cannot see, written into every Run log. */
export const PP_PROOF_LIMITS = 'Checked on the saved record as the Options Grid lists it: the catalogue ids per face against Notion New, '
  + 'the order of the added options, the faces and the kept options (price, names, per-store names and the other listed row fields) '
  + 'and the record fields with their per-store titles against the source PP; the stored title of each added option against the catalogue label. '
  + 'The records have no per-row sku or type. Not checked (listed per PP under notChecked): the other per-store titles and the price of added '
  + 'options, because the catalogue gives one label and no price; fields the Options Grid does not list; how the shop shows the options.';

const norm = (value: string): string => value.replace(/\s+/g, ' ').trim().toLowerCase();
/** Record fields that differ on purpose between the source and its copy. */
const OWN_FIELD = /^(option_title|attribute_set_id|attribute_set_name|attributesetcustomoptions_id|entity_id|id|created_at|updated_at|options)$/;

/**
 * The proof of one PP, from two list reads of saved data: the new record holds exactly the New table
 * (ids per face), the added options in Notion order, and everything else as the source had it.
 */
export function ppProof(page: { pageId: string; code: string; name: string }, newLines: readonly string[], plan: Pick<PpBatchRows, 'keep' | 'add'>,
  source: ScanPpDraftResponse, saved: ScanPpDraftResponse): PpProofResult {
  const problems: string[] = [];
  const rows = ppBatchRows(page, newLines, saved);
  if (rows.problem) problems.push(rows.problem);
  else if (!ppBatchDone(rows, plan)) problems.push('The catalogue ids per face are not exactly the Notion New table.');
  const options = ppOptionRows(saved);
  for (const face of new Set(plan.add.map(row => norm(row.magentoFace)))) {
    const wanted = plan.add.filter(row => norm(row.magentoFace) === face).map(row => row.catalogueId);
    const got = options.filter(option => norm(option.face) === face && wanted.includes(option.catalogueId))
      .sort((a, b) => Number(a.sort) - Number(b.sort)).map(option => option.catalogueId);
    if (got.join(',') !== wanted.join(',')) problems.push(`The added options on ${face} are not in the Notion order.`);
  }
  const face = (row: ReturnType<typeof ppFaceRows>[number]): string => JSON.stringify([row.name, row.sort, row.price, row.translations]);
  if (ppFaceRows(saved).map(face).sort().join('\n') !== ppFaceRows(source).map(face).sort().join('\n')) {
    problems.push('The faces (names, per-store names, sort or price) differ from the source PP.');
  }
  // Kept options: every listed field as the source had it, except the row's own id, parent link and sort.
  const items = (form: ScanPpDraftResponse): Map<string, string> => {
    const faces = new Map(ppFaceRows(form).map(row => [row.keyId, row.name]));
    return new Map(form.items.rows.map(row => {
      const values = Object.entries(row.values).filter(([key]) => !['record_id', 'parent', 'sort'].includes(key)).sort();
      return [`${norm(faces.get(ppText(row.values.parent)) ?? '')}|${ppText(row.values.name_option ?? row.values.name)}`, JSON.stringify([values, row.translations])];
    }));
  };
  const before = items(source), after = items(saved);
  for (const row of plan.keep) {
    const key = `${norm(row.magentoFace)}|${row.catalogueId}`;
    if (before.get(key) !== after.get(key)) problems.push(`The kept option ${row.technique} on ${row.magentoFace} changed (price, names or another field).`);
  }
  const general = (form: ScanPpDraftResponse): string => JSON.stringify(Object.entries(form.general).filter(([key]) => !OWN_FIELD.test(key)).sort());
  if (general(saved) !== general(source)) problems.push('The record fields or per-store titles differ from the source PP.');
  // Added options: the tool sets only the catalogue id, face and store view; Magento fills the rest from the catalogue.
  // The catalogue list gives one label per id and no price, so only the stored admin title can be checked.
  // Magento stores the item's admin name as its catalogue id (live r19: 993 "15"; every record REA read; the add lane
  // writes the id too), so the id or the catalogue label passes; any other title is a problem.
  const notChecked: string[] = [];
  const faceNames = new Map(ppFaceRows(saved).map(row => [row.keyId, norm(row.name)]));
  for (const row of plan.add) {
    const item = saved.items.rows.find(entry => faceNames.get(ppText(entry.values.parent)) === norm(row.magentoFace) && ppText(entry.values.name_option) === row.catalogueId);
    const where = `${row.technique} on ${row.magentoFace}`;
    if (!item) continue; // already a problem above: the ids per face are not the New table
    const titles = ppStoreValues(item.translations?.name?.parsed ?? item.values.name);
    const admin = titles['0'] ?? (typeof item.values.name === 'string' && !item.values.name.trim().startsWith('{') ? item.values.name.trim() : undefined);
    if (admin === undefined || admin === '') notChecked.push(`Title of added ${where}: Magento lists none.`);
    else if (admin.trim() !== row.catalogueId && norm(admin) !== norm(row.technique)) problems.push(`The added ${where} is stored with the title "${admin}", neither its catalogue id ${row.catalogueId} nor its catalogue label.`);
    const others = Object.entries(titles).filter(([store]) => store !== '0');
    notChecked.push(`Per-store titles of added ${where}: ${others.length ? others.map(([store, text]) => `${store} "${text}"`).join(', ') : 'none listed'} (the catalogue gives one label).`);
    notChecked.push(`Price of added ${where}: ${ppText(item.values.price) || 'empty'} (the catalogue gives no price).`);
  }
  return { ok: !problems.length, problems, ...(notChecked.length ? { notChecked } : {}) };
}

/** "proven", or "proven, N values not checked" when the proof listed values it cannot know. */
export const ppProvenText = (proof: PpProofResult | undefined): string =>
  proof?.notChecked?.length ? `proven, ${proof.notChecked.length} values not checked (see the log)` : 'proven';

/** A short fingerprint of a record as listed, to prove it did not change. */
export async function ppRecordHash(record: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(record));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}
