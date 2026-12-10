// Copy PP to a new code: the pure decisions (plan, new record by id diff, read back), shared by the
// dashboard summary screen and the background handler, which re-plans from a fresh list read.
// No chrome calls and no page functions here, so the dashboard bundle stays small.
import type { CopyPpBatchResponse, CopyPpResponse, PpCopyCheck, PpCopyPlan, PpDraftValue, PpListRecord, PpListResponse } from '../../core/messages';
import { ppBusinessCode, protectedPpCodeIn, PROTECTED_PP_CODE_LIST } from '../../page/features/pp-scan/protected';
import { ppListMatch, ppListProtected } from './ppList';

export const PP_COPY_OFF_REASON = 'Copy PP is switched off in this version (plan only). Nothing was changed in Magento.';

/** The record's attribute set ids, from an array, one id, or a comma list. */
export function ppCopySetIds(value: PpDraftValue | undefined): string[] {
  const raw = Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : typeof value === 'number' ? [value] : [];
  return raw.map(id => String(id).trim()).filter(id => /^[1-9]\d{0,15}$/.test(id));
}

const text = (value: unknown): string => typeof value === 'string' ? value : typeof value === 'number' ? String(value) : '';

/** The title to prefill: the source title without `PP_`. */
export const ppCopyPrefill = (record: PpListRecord): string => text(record.fields.option_title).replace(/^PP_/, '').trim();

/**
 * The new set name: `AS>PP<new code, 4 digits>_<title> (PP<old code>)`, e.g. `AS>PP1000_Caneca (PP42)`. The
 * leading `AS>PP<4 digits>` still gives the new code; the suffix records which PP it was copied from. The
 * title is at most 200 characters, so the name stays within 219.
 */
export const ppCopySetName = (targetCode: string, title: string, sourceCode: string): string =>
  `AS>PP${targetCode.padStart(4, '0')}_${title} (PP${sourceCode})`;

/** The old code a copy's set name ends with: `AS>PP1000_Caneca (PP42)` gives `42`; any other name gives null. */
export function ppCopyFromCode(label: unknown): string | null {
  const match = typeof label === 'string' ? /^AS>PP\d{4}_.* \(PP(\d{1,4})\)$/.exec(label) : null;
  const code = match ? String(Number(match[1])) : null;
  return code && code !== '0' ? code : null;
}

/** The new codes of the copies already made from `code`: records whose set name ends in "(PP<code>)". */
export function ppCopiedTo(records: readonly PpListRecord[], code: string): string[] {
  return [...new Set(records.filter(record => ppCopyFromCode(record.label) === code).map(record => record.code ?? `record ${record.entityId}`))];
}

/**
 * A title that still carries a PP code: `PP` plus digits anywhere ("PP42 - Caneca", "PP_42", "Caneca_PP_3"),
 * a leading number alone or before a separator ("42", "42 - Caneca", "0042_Caneca"), or the row's own old
 * code before a word ("42 Caneca" for PP42). A leading number before a word ("2 cores", "500 ml Garrafa") is fine.
 */
export function ppTitleHasCode(title: string, oldCode?: string | null): boolean {
  if (/(?:^|[^a-z])PP[\s_-]*\d/i.test(title)) return true;
  if (/^\s*\d+\s*(?:$|[-–—_:|])/.test(title)) return true;
  const lead = /^\s*(\d+)/.exec(title);
  return !!lead && !!oldCode && Number(lead[1]) === Number(oldCode);
}
export const PP_TITLE_CODE_PROBLEM = 'Title has a code. Remove it.';

/**
 * Every check that must pass before anything is written: the list read is ok, the source has one
 * record with one attribute set, the target code is free in the list, neither code is protected,
 * and the title is usable. The attribute set name is checked once more in the add form itself.
 * Only the title and the attribute set change; the copied translations stay as they are.
 */
export function ppCopyPlan(list: PpListResponse | null, sourceCode: unknown, targetCode: unknown,
  titleInput: unknown): { plan?: PpCopyPlan; problems: string[] } {
  const problems: string[] = [];
  const source = ppBusinessCode(sourceCode), target = ppBusinessCode(targetCode);
  if (!source) problems.push('Enter the source PP code as digits.');
  if (!target || Number(target) < 1 || Number(target) > 9999) problems.push('Enter the new PP code as digits, 1 to 9999.');
  if (source && target && source === target) problems.push('The new code must differ from the source code.');
  for (const code of [source, target]) if (code && PROTECTED_PP_CODE_LIST.includes(code)) problems.push(`Refused: PP${code} is protected and is never copied from or to.`);
  const title = text(titleInput).replace(/\s+/g, ' ').trim();
  if (!title) problems.push('Enter the new title.');
  else if (title.length > 200) problems.push('The new title is longer than 200 characters.');
  else if (protectedPpCodeIn(title)) problems.push('Refused: the new title names a protected PP.');
  else if (/^PP_/i.test(title)) problems.push('Enter the title without "PP_": it is added for you.');
  else if (ppTitleHasCode(title, source)) problems.push(PP_TITLE_CODE_PROBLEM);
  if (!list || list.status !== 'ok' || !list.records) {
    problems.push(list ? `The Magento list is not usable (${list.status}): ${list.reason}` : 'Read the Magento list first.');
    return { problems };
  }
  if (!source || !target) return { problems };
  const from = ppListMatch(list.records, source);
  const record = from.records[0];
  if (from.status === 'none') problems.push(`PP${source} has no Magento record.`);
  else if (from.status !== 'one' || !record) problems.push(`PP${source} has ${from.records.length} Magento records. Copy needs exactly one.`);
  else {
    const hit = ppListProtected(record);
    if (hit) problems.push(`Refused: the source record names protected PP${hit}.`);
    if (ppCopySetIds(record.fields.attribute_set_id).length !== 1) problems.push(`Record ${record.entityId} links ${ppCopySetIds(record.fields.attribute_set_id).length} attribute sets. Copy needs exactly one.`);
    const copied = ppCopiedTo(list.records, source);
    if (copied.length) problems.push(`Refused: PP${source} was already copied to PP${copied.join(', PP')}.`);
  }
  const taken = ppListMatch(list.records, target);
  if (taken.status !== 'none') problems.push(`PP${target} already has a Magento record (${taken.records.map(item => item.entityId).join(', ')}). Pick a free code.`);
  if (problems.length || !record) return { problems };
  return { problems, plan: {
    sourceCode: source, targetCode: target, sourceRecordId: record.entityId, sourceLabel: record.label,
    sourceTitle: text(record.fields.option_title), baseSetId: ppCopySetIds(record.fields.attribute_set_id)[0]!,
    setName: ppCopySetName(target, title, source), optionTitle: `PP_${title}`, title,
  } };
}

/** The most rows one batch copies; the panel and the background both refuse more. */
export const PP_COPY_BATCH_CAP = 10;
export const ppCopyBatchCapReason = (rows: number): string => `${rows} rows are in the batch. A batch copies at most ${PP_COPY_BATCH_CAP}. Nothing was started.`;

/**
 * A batch, checked as a whole before anything runs: every row passes the single copy's checks, no new
 * code is used twice, and no new code is another row's source. Any problem in any row blocks all rows.
 */
export function ppCopyBatchPlan(list: PpListResponse | null,
  rows: ReadonlyArray<{ sourceCode: unknown; targetCode: unknown; title: unknown }>): { plans?: PpCopyPlan[]; problems: string[][] } {
  const checked = rows.map(row => ppCopyPlan(list, row.sourceCode, row.targetCode, row.title));
  const sources = rows.map(row => ppBusinessCode(row.sourceCode)), targets = rows.map(row => ppBusinessCode(row.targetCode));
  checked.forEach((result, i) => {
    const from = sources[i], target = targets[i];
    if (from && sources.some((code, j) => j !== i && code === from)) result.problems.push(`PP${from} is the source of more than one row.`);
    if (!target) return;
    if (targets.some((code, j) => j !== i && code === target)) result.problems.push(`PP${target} is the new code of more than one row.`);
    if (sources.some((code, j) => j !== i && code === target)) result.problems.push(`PP${target} is the source of another row.`);
  });
  const problems = checked.map(result => result.problems);
  if (!rows.length || problems.some(list => list.length)) return { problems };
  return { problems, plans: checked.map(result => result.plan!) };
}

/**
 * The dashboard lost the batch (the extension restarted): the row that was copying may have written
 * part of its copy, so it becomes unknown with what to look for; nothing else changes and nothing retries.
 */
export function ppCopyBatchLost(batch: CopyPpBatchResponse): CopyPpBatchResponse {
  const rows = batch.rows.map(row => row.state !== 'running' ? row : { ...row, state: 'unknown' as const,
    detail: `Unknown: the batch status was lost while this row was copying. Check the Options Grid for a copy of PP${row.sourceCode} and Stores > Attribute Set for a set named AS>PP${row.targetCode.padStart(4, '0')}_...` });
  return { ...batch, status: 'failed', rows,
    reason: 'The batch status was lost (the extension may have restarted). The rows not started were not copied. Check Magento before retrying.' };
}

/** Two plans are the same copy when every field the user confirmed is equal. */
export function ppCopySamePlan(a: PpCopyPlan, b: PpCopyPlan): boolean {
  const key = (plan: PpCopyPlan): string => JSON.stringify([plan.sourceCode, plan.targetCode, plan.sourceRecordId, plan.sourceLabel,
    plan.sourceTitle, plan.baseSetId, plan.setName, plan.optionTitle, plan.title]);
  return key(a) === key(b);
}

/** The id Magento names in "You saved the attribute set custom option 968", or null. */
export function ppCopyMessageId(messages: readonly string[]): string | null {
  for (const message of messages) {
    const hit = /custom option\s+(\d{1,16})\b/i.exec(message);
    if (hit) return hit[1]!;
  }
  return null;
}

/**
 * The record a Duplicate made: the only id in the list after that was not there before, carrying the
 * source label and the source title plus " - Copy". Never guessed from the highest id alone.
 */
export function ppCopyNewRecord(before: readonly string[], after: readonly PpListRecord[], plan: PpCopyPlan,
  messageId: string | null): { record?: PpListRecord; reason: string } {
  const known = new Set(before);
  const added = after.filter(record => !known.has(record.entityId));
  if (!added.length) return { reason: 'No new record appeared in the Magento list after Duplicate.' };
  if (added.length > 1) return { reason: `${added.length} new records appeared (${added.map(record => record.entityId).join(', ')}); someone else may be editing. Not guessed.` };
  const record = added[0]!;
  if (messageId && messageId !== record.entityId) return { reason: `Magento named record ${messageId}, but the list shows ${record.entityId} as new. Not guessed.` };
  if (record.label !== plan.sourceLabel) return { reason: `New record ${record.entityId} is not linked to the source set. Not guessed.` };
  if (text(record.fields.option_title) !== `${plan.sourceTitle} - Copy`) return { reason: `New record ${record.entityId} does not carry the source title plus " - Copy". Not guessed.` };
  return { record, reason: `Duplicate made record ${record.entityId}.` };
}

/** Field by field, the saved copy against the plan, and the source record left as it was. */
export function ppCopyReadBack(after: readonly PpListRecord[], plan: PpCopyPlan, recordId: string, setId: string,
  source: PpListRecord): PpCopyCheck[] {
  const copy = after.find(record => record.entityId === recordId);
  const now = after.find(record => record.entityId === source.entityId);
  const check = (field: string, expected: string, actual: string): PpCopyCheck => ({ field, expected, actual, pass: expected === actual });
  return [
    check('Record found', recordId, copy ? copy.entityId : '(missing)'),
    check('Attribute set name', plan.setName, copy?.label ?? ''),
    check('Attribute set id', setId, ppCopySetIds(copy?.fields.attribute_set_id).join(', ')),
    check('Title (PT)', plan.optionTitle, text(copy?.fields.option_title)),
    check('Translations (kept from the source)', JSON.stringify(source.fields.translations ?? null), JSON.stringify(copy?.fields.translations ?? null)),
    check('Faces and techniques', source.options ?? '', copy?.options ?? ''),
    check('Source record unchanged', JSON.stringify([source.label, source.fields, source.options]),
      now ? JSON.stringify([now.label, now.fields, now.options]) : '(missing)'),
  ];
}

/** What a stopped copy leaves behind, in plain words, so the user can finish or remove it by hand. */
export function ppCopyLeftovers(created: CopyPpResponse['created'], plan: PpCopyPlan,
  tried: { set?: boolean; duplicate?: boolean; copyId?: string } = {}): string {
  const parts: string[] = [];
  if (created.setId) parts.push(`attribute set ${created.setId} (${plan.setName}) was created`);
  // A pressed Save or a followed Duplicate may have written even when its answer was lost.
  else if (tried.set) parts.push(`a new attribute set (${plan.setName}) may have been created: look for it in Stores > Attribute Set`);
  if (created.recordId) parts.push(`record ${created.recordId} was created; check whether it is still linked to the source set ${plan.baseSetId}, because then the source's products show its options twice until you relink or remove it`);
  else if (tried.duplicate) parts.push(`a copy of PP${plan.sourceCode} may have been created${tried.copyId ? ` as record ${tried.copyId}` : ''}: check the Options Grid for a record titled "${plan.sourceTitle} - Copy", still linked to the source set ${plan.baseSetId}`);
  return parts.length ? ` In Magento: ${parts.join('; ')}. Nothing was undone.` : ' Nothing was created in Magento.';
}
