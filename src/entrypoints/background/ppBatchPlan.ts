// The keep, add and remove rows of one PP of a Run, from its Notion New table against a Magento form
// or list record. The dashboard uses them for the list and the confirmation; the Run computes them again
// from fresh reads before it changes anything, so both always agree on what a PP needs.
import type { PpApplyPlanRow, PpCopyPlan, PpListRecord, ScanPpDraftResponse } from '../../core/messages';
import { ppMigrationDefinition, ppMigrationNewTable } from '../../dashboard/sections/ui/ppMigrationModel';
import { ppOptionRows, ppUnclaimedRows, ppUpdatePlan } from '../../dashboard/sections/ui/ppPreviewModel';
import { ppCopySetIds, ppCopySetName } from './ppCopyPlan';

/** At most this many PPs in one Run (user decision 2026-12-10, to start with). */
export const PP_BATCH_CAP = 5;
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
  if (plan.review) return none(`${plan.review} option(s) need a review: no exact Magento label or face.`);
  if (plan.rows.some(row => !/^[1-9]\d{0,15}$/.test(row.catalogueId))) return none('An option has no Magento catalogue id.');
  const row = (item: PpApplyPlanRow): PpApplyPlanRow => ({ face: item.face, magentoFace: item.magentoFace, technique: item.technique, catalogueId: item.catalogueId });
  return {
    keep: plan.rows.filter(item => item.action === 'present').map(row),
    add: plan.rows.filter(item => item.action === 'add').map(row),
    remove: ppUnclaimedRows(plan.rows, ppOptionRows(form)).map(option =>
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
export function ppCopiedProblem(records: readonly PpListRecord[], plan: PpCopyPlan, recordId: string,
  sourceForm: ScanPpDraftResponse, copyForm: ScanPpDraftResponse): string {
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
  if (ppOptionKeys(copyForm) !== ppOptionKeys(sourceForm)) return `The options of PP${plan.targetCode} are no longer the options of PP${plan.sourceCode}: someone changed them. Check it by hand.`;
  return '';
}
