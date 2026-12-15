import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { h, options, render } from 'preact';
import type { CopyPpResponse, PpBatchPlan, PpBatchResponse, PpListRecord, PpListResponse, PpRunLog, SavePpFormResponse, ScanPpDraftResponse } from '../src/core/messages';
import type { PpCatalogIndexRow, PpMigrationDetail } from '../src/shared/ppCatalog';
import { ppListSnapshot } from '../src/entrypoints/background/ppList';
import { ppTableRow } from '../src/shared/ppCatalog';
import { ppCopyBatchPlan } from '../src/entrypoints/background/ppCopyPlan';
import { PP_BATCH_CAP, PP_RUN_PAUSE_MS, ppBatchRows, ppProof, ppShortDiff } from '../src/entrypoints/background/ppBatchPlan';
import { PP_RUN_WINDOW, ppRunPause, ppBatchForgetForTest, ppBatchSettled, ppBatchStatus, ppBatchStatusSaved, runPpBatch, stopPpBatch, type PpBatchDeps } from '../src/entrypoints/background/ppBatch';
import { PpRun, ppRunTiming } from '../src/dashboard/sections/ui/PpRun';
import { finishPpCopy, runPpCopy, startPpCopyBatch } from '../src/entrypoints/background/ppCopy';
import { applyPpPlan, savePpForm } from '../src/entrypoints/background/ppFreshForm';
import { PP_RUN_BUSY, ppRunBusy } from '../src/entrypoints/background/ppRunLock';

// Page 558 style fixtures: two pocket faces; Magento holds T2 and A7, the New table wants T1 and A6 on both.
const NONE = 'Sem pendências técnicas: opções New confirmadas pelo responsável.';
const T1 = 'Transfer - Até 126 cm2 - 1 Cor (aprox. 11,2x11,2cm - MOCHILA)';
const T2 = 'Transfer - Até 126 cm2 - 2 Cores (aprox. 11,2x11,2cm - MOCHILA)';
const A6 = 'DTF - Até A6 (10,5x14,8 cm)';
const A7 = 'DTF - Até A7 (7,4x10,5cm - BOLSO | MANGA | ESTOJOS)';
const entries = [{ id: '101', label: T1 }, { id: '102', label: T2 }, { id: '103', label: A6 }, { id: '104', label: A7 }];
const NEW = ['New (proposta)', 'Para revisão.', 'Face / local | Opções propostas | Nota', `Bolso Esquerdo\nBolso Direito | ${T1}\n${A6} | Juntos.`];
const OLD: Array<[string, string]> = [['f1', '102'], ['f2', '104']];
const pageId = (code: string): string => `00000000-0000-4000-8000-${code.padStart(12, '0')}`;
const READ_AT = 1_800_000_000_000;

function record(code: string, entityId: string, set: string, items: Array<[string, string]> = OLD, label = `AS>PP${code.padStart(4, '0')}_AVENTAL`,
  title = 'AVENTAL'): PpListRecord {
  return { entityId, label, code, fields: { option_title: title, attribute_set_id: set },
    options: JSON.stringify({
      sub_options: { sub_options: [{ record_id: '1', key_id: 'f1', name: 'Bolso Esquerdo' }, { record_id: '2', key_id: 'f2', name: 'Bolso Direito' }] },
      sub_options_items: { sub_options_items: items.map(([parent, option], at) => ({ record_id: String(10 + at), parent, name_option: option })) },
    }) };
}
const magento = (records: PpListRecord[], copySets: string[] = []): PpListResponse => ({ source: 'magento-options-list', status: 'ok', reason: 'ok',
  host: 'bestofgifts.pt', readAt: READ_AT, totalRecords: records.length, skipped: 0, records, catalogue: { status: 'ok', reason: 'ok', entries, setCodes: [], copySets } });
const snap = (item: PpListRecord): ScanPpDraftResponse => ppListSnapshot(item, entries, READ_AT);
/** Five more sources, for a Run of 10 and one of 11. */
const EXTRA = (): PpListRecord[] => ['35', '36', '37', '38', '39'].map((code, at) => record(code, String(707 + at), String(507 + at)));
const TEN = ['558', '30', '31', '32', '33', '34', '35', '36', '37', '38'];
const sources = (): PpListRecord[] => [record('558', '700', '500'), record('30', '702', '502'), record('31', '703', '503'), record('32', '704', '504'),
  record('33', '705', '505'), record('34', '706', '506')];

/** A plan as the Run list builds it: the copy check and the rows from the same Magento list. */
function plan(list: PpListResponse, source: string, target: string): PpBatchPlan {
  const checked = ppCopyBatchPlan(list, [{ sourceCode: source, targetCode: target, title: 'AVENTAL' }], []);
  assert.ok(checked.plans, `plan for PP${source}: ${JSON.stringify(checked.problems)}`);
  const src = list.records!.find(item => item.code === source)!;
  const rows = ppBatchRows({ pageId: pageId(source), code: source, name: `${source} - AVENTAL` }, NEW, snap(src));
  assert.equal(rows.problem, '');
  return { copy: checked.plans[0]!, pageId: pageId(source), name: `${source} - AVENTAL`, newLines: NEW, pendencias: [NONE], keep: rows.keep, add: rows.add, remove: rows.remove };
}

interface World { list: PpListRecord[]; calls: string[]; deps: PpBatchDeps; saved: PpBatchResponse[]; logs: PpRunLog[]; pauses: Array<{ ms: number; reason: string }> }
/** A copy as it is after the update: T1 and A6 on both faces, nothing else. */
const NEW_ITEMS: Array<[string, string]> = [['f1', '101'], ['f1', '103'], ['f2', '101'], ['f2', '103']];
const updated = (copy: PpListRecord, items = NEW_ITEMS): PpListRecord => record(copy.code!, copy.entityId, '0', items, copy.label, String(copy.fields.option_title));
/** Stub lanes that log every call. `over` replaces any of them for one test. */
function world(over: Partial<PpBatchDeps> = {}): World {
  const w: World = { list: sources(), calls: [], deps: undefined!, saved: [], logs: [], pauses: [] };
  let next = 9000;
  w.deps = {
    list: async () => { w.calls.push('list'); return magento(w.list); },
    record: async id => { w.calls.push(`record ${id}`); const found = w.list.find(item => item.entityId === id);
      return { status: 'ok', ...(found ? { record: JSON.parse(JSON.stringify(found)) as PpListRecord } : {}), reason: found ? '' : `Record ${id} is not in the Magento list.` }; },
    window: { open: async () => { w.calls.push('window'); }, front: async () => {}, close: async () => { w.calls.push('close window'); } },
    // The pause between PPs answers at once here; what it would wait and the panel text at that moment are kept.
    pause: async ms => { w.pauses.push({ ms, reason: ppBatchStatus().reason }); return ms; },
    store: {
      save: async state => { w.saved.push(JSON.parse(JSON.stringify(state)) as PpBatchResponse); },
      load: async () => w.saved.at(-1) ?? null,
      saveLog: async log => { w.logs = [...w.logs.filter(item => item.runId !== log.runId), JSON.parse(JSON.stringify(log)) as PpRunLog]; },
      logs: async () => w.logs,
    },
    review: async code => { w.calls.push(`review ${code}`); return { status: 'found', pageId: pageId(code), reviewStatus: 'Validado', reason: '' }; },
    detail: async id => { w.calls.push('detail'); return { status: 'found', pageId: id, checkedAt: '', reason: '', newLines: NEW, pendencias: [NONE], partial: false } as PpMigrationDetail; },
    helper: async () => ({ status: 'idle' }),
    copyRunning: () => false,
    copy: async (_id, copy) => {
      w.calls.push(`copy ${copy.sourceCode}->${copy.targetCode}`);
      const recordId = String(next++);
      // The copy now exists on its own new set, with the source's options.
      w.list.push(record(copy.targetCode, recordId, `6${recordId}`, OLD, copy.setName, copy.optionTitle));
      return { source: 'magento-pp-copy', requestId: '', status: 'done', reason: 'Copied.', steps: [], created: { setId: `6${recordId}`, recordId } } as CopyPpResponse;
    },
    open: async (_host, recordId) => { w.calls.push(`open ${recordId}`); return { tabId: 77, reason: '' }; },
    update: async (_id, tabId, entityId, _code, add, remove, check) => {
      w.calls.push(`update ${entityId} +${add.length} -${remove.length}`);
      // The planned checks: the copy's form before (the source's options) and after (exactly the New rows).
      const copy = w.list.find(item => item.entityId === entityId)!;
      assert.equal(check(snap(copy), false), '', 'the copy holds what was confirmed');
      assert.notEqual(check(snap(copy), true), '', 'an unchanged form is not "done"');
      assert.equal(check(snap(updated(copy)), true), '', 'the form after the change holds exactly the plan');
      assert.equal(tabId, 77);
      return { ok: true, reason: '4 added.' };
    },
    // Save reads the record again: the copy now holds exactly the New rows.
    save: async (_id, entityId) => {
      w.calls.push(`save ${entityId}`);
      const at = w.list.findIndex(item => item.entityId === entityId);
      w.list[at] = updated(w.list[at]!);
      return { source: 'pp-save', requestId: '', entityId, status: 'saved', reason: 'Saved and read back.', keptOpen: false, snapshot: snap(w.list[at]!) } as SavePpFormResponse;
    },
    discard: async tabId => { w.calls.push(`discard ${tabId}`); },
    ...over,
  };
  return w;
}
const ON = { writes: true, copy: true };
async function run(w: World, plans: unknown[], confirm: unknown = true) {
  const first = await runPpBatch('run-1', plans, confirm, undefined, ON, w.deps);
  await ppBatchSettled();
  return { first, last: ppBatchStatus() };
}

test('Run: two PPs end to end, one confirmation; each is checked, copied, updated and saved in turn; the summary names the new codes', async () => {
  const w = world(), list = magento(w.list);
  const { first, last } = await run(w, [plan(list, '558', '1000'), plan(list, '30', '1001')]);
  assert.equal(first.status, 'running');
  // The list once per Run; per PP only the source record (before and after) and the new record.
  assert.deepEqual(w.calls, ['window', 'list', 'review 558', 'detail', 'record 700', 'copy 558->1000', 'open 9000', 'update 9000 +4 -2', 'save 9000', 'record 9000', 'record 700',
    'review 30', 'detail', 'record 702', 'copy 30->1001', 'open 9001', 'update 9001 +4 -2', 'save 9001', 'record 9001', 'record 702', 'list', 'close window']);
  assert.equal(last.status, 'done');
  assert.deepEqual(last.rows[0]!.proof?.final?.problems, []);
  assert.equal(last.reason, 'Run finished: 2 done, 0 skipped, 0 with an error. Final check: all 2 new PP(s) match Notion New (24 values not checked: see the log).');
  assert.deepEqual(last.rows.map(row => [row.proof?.source, row.proof?.afterSave?.ok, row.proof?.final?.ok]), [['same', true, true], ['same', true, true]]);
  assert.deepEqual(Object.keys(last.rows[0]!.timings ?? {}), ['check', 'copy', 'update', 'save', 'proof']);
  assert.deepEqual(last.rows.map(row => [row.sourceCode, row.targetCode, row.state, row.left]), [
    ['558', '1000', 'done', 'PP1000 is record 9000 with the New options.'], ['30', '1001', 'done', 'PP1001 is record 9001 with the New options.']]);
});

test('Run: nothing starts without the confirmation, with a flag off, over the limit, twice the same code, or while a Run is going', async () => {
  const w = world(), list = magento(w.list);
  const one = plan(list, '558', '1000');
  assert.equal((await runPpBatch('run-2', [one], false, undefined, ON, w.deps)).status, 'refused');
  assert.equal((await runPpBatch('run-2', [one], 'yes', undefined, ON, w.deps)).status, 'refused');
  assert.equal((await runPpBatch('run-2', [one], true, undefined, { writes: false, copy: true }, w.deps)).status, 'off');
  assert.equal((await runPpBatch('run-2', [one], true, undefined, { writes: true, copy: false }, w.deps)).status, 'off');
  // User decision 2026-12-15: at most 10 PPs in one Run.
  const big = magento([...w.list, ...EXTRA()]);
  const eleven = [...TEN, '39'].map((code, at) => plan(big, code, String(1000 + at)));
  assert.equal(eleven.length, PP_BATCH_CAP + 1);
  const capped = await runPpBatch('run-2', eleven, true, undefined, ON, w.deps);
  assert.deepEqual([capped.status, capped.reason], ['refused', '11 PPs are ticked. One Run takes at most 10. Nothing was started.']);
  assert.equal((await runPpBatch('run-2', [one, { ...plan(list, '30', '1001'), copy: { ...plan(list, '30', '1001').copy, targetCode: '1000' } }], true, undefined, ON, w.deps)).status, 'refused');
  assert.equal((await runPpBatch('run-2', [{ ...one, add: [{ face: 'x' }] }], true, undefined, ON, w.deps)).status, 'refused', 'a malformed plan');
  assert.deepEqual(w.calls, [], 'nothing was read or written');
  // A Run that is going blocks a second one.
  let release!: () => void;
  const slow = world({ review: async code => { await new Promise<void>(resolve => { release = resolve; }); return { status: 'found', pageId: pageId(code), reviewStatus: 'Validado', reason: '' }; } });
  assert.equal((await runPpBatch('run-3', [one], true, undefined, ON, slow.deps)).status, 'running');
  assert.equal((await runPpBatch('run-4', [one], true, undefined, ON, w.deps)).status, 'refused');
  while (!release) await new Promise(resolve => setTimeout(resolve, 1));
  release(); await ppBatchSettled();
});

test('Run: a PP whose fresh check fails is skipped (nothing written) and the Run goes on', async () => {
  const w = world({ review: async code => ({ status: 'found', pageId: pageId(code), reviewStatus: code === '558' ? 'A rever' : 'Validado', reason: '' }) });
  const list = magento(w.list);
  const { last } = await run(w, [plan(list, '558', '1000'), plan(list, '30', '1001')]);
  assert.equal(last.status, 'done');
  assert.deepEqual(last.rows.map(row => [row.state, row.detail, row.left]), [
    ['skipped', 'The Notion page of PP558 is no longer Validado (it is A rever).', 'Nothing was changed for this PP.'],
    ['done', 'Saved, read back and proven, 12 values not checked (see the log).', 'PP1001 is record 9000 with the New options.']]);
  assert.ok(!w.calls.includes('copy 558->1000'), 'the skipped PP was never copied');
  assert.equal(last.reason, 'Run finished: 1 done, 1 skipped, 0 with an error. Final check: all 1 new PP(s) match Notion New (12 values not checked: see the log).');
});

// Reviewer (r12): the Run gives its Save a check of the form read right before the press: exactly the plan, or no press.
test('Run Save: the check given to Save accepts exactly the planned form and refuses the old one', async () => {
  const w = world(), checks: Array<(form: any) => string> = [];
  const save = w.deps.save;
  w.deps.save = async (...args) => { checks.push((args[6] as { check?: (form: any) => string }).check!); return save(...args); };
  const list = magento(w.list), copy = record('1000', '9000', '6000', OLD, 'AS>PP1000_AVENTAL (PP558)', 'PP_AVENTAL');
  await run(w, [plan(list, '558', '1000')]);
  assert.equal(checks.length, 1);
  assert.equal(checks[0]!(snap(updated(copy))), '', 'the New rows pass');
  assert.match(checks[0]!(snap(copy)), /planned options right before Save/, 'the old rows are refused');
});

// Live r13: the log had no row of the failed removal. The update step's per-row answer goes into the log.
test('Run log: a failed or timed-out update keeps every planned removal with its grid row, times and proof', async () => {
  const w = world();
  const removal = { planned: 2, removed: 1, ms: 9_000, rows: [{ face: 'Frente', catalogueId: '75', outcome: 'removed', row: 3, settleMs: 900, proofMs: 120, proof: 'list' },
    { face: 'Costas', catalogueId: '76', outcome: 'failed', row: 20, settleMs: 800, proofMs: 3_300, reason: 'Magento did not remove the row.' }] };
  w.deps.update = async () => ({ ok: false, reason: 'The form change did not finish in time (1 removed, 1 of 2 stayed: ...). Nothing was saved.', removal });
  const list = magento(w.list);
  await run(w, [plan(list, '558', '1000')]);
  assert.deepEqual(w.logs[0]!.pps[0]!.removal, removal);
  assert.equal(typeof w.logs[0]!.pps[0]!.timings?.update, 'number');
});

// Design review (14 Dec): per step, the log says whether the helper page was shown and how late its timers ran.
test('Run log: the update and Save steps keep the helper page\'s visibility and timer lateness', async () => {
  const w = world(), update = w.deps.update, save = w.deps.save;
  w.deps.update = async (...args) => ({ ...await update(...args), page: { visibility: 'restored' as const, maxLateMs: 1_200, late: 3, hidden: true } });
  w.deps.save = async (...args) => ({ ...await save(...args), visibility: 'visible' as const });
  const list = magento(w.list);
  const { last } = await run(w, [plan(list, '558', '1000')]);
  assert.equal(last.rows[0]!.state, 'done');
  assert.deepEqual(w.logs[0]!.pps[0]!.pageState, { update: { visibility: 'restored', maxLateMs: 1_200, late: 3, hidden: true }, save: { visibility: 'visible' } });
});

// Live r15: the copy's read back failed and the log did not name the field. Every failed check is kept, short.
test('Run log: a copy whose read back fails keeps each failed check with a short expected and actual', async () => {
  const w = world();
  const long = (tail: string) => '{"sub_options_items":' + 'x'.repeat(400) + tail + '}';
  w.deps.copy = async () => ({ ...failed('PP1000 was saved, but 1 field(s) differ in the read back. Check record 9000 in Magento.', { setId: '6000', recordId: '9000' }),
    readBack: [{ field: 'Record found', expected: '9000', actual: '9000', pass: true },
      { field: 'Faces and techniques', expected: long('"sort":"1"'), actual: long('"sort":"2"'), pass: false }] });
  const list = magento(w.list);
  const { last } = await run(w, [plan(list, '558', '1000')]);
  assert.deepEqual([last.rows[0]!.state, last.rows[0]!.step], ['error', 'copy']);
  const logged = w.logs[0]!.pps[0]!.readBack!;
  assert.deepEqual(logged.map(check => check.field), ['Faces and techniques']);
  assert.ok(logged[0]!.expected.length <= 166 && logged[0]!.actual.length <= 166, 'short');
  assert.match(logged[0]!.expected, /"sort":"1"\}$/); assert.match(logged[0]!.actual, /"sort":"2"\}$/);
  assert.equal(ppShortDiff('a', 'b').expected, 'a', 'short values are kept whole');
});

// Live r17: the add rows of a PP go into its Run log entry, as the removals do.
test('Run log: a failed add keeps every add row with its outcome and reason', async () => {
  const w = world();
  const addition = { planned: 2, added: 1, ms: 5_500, rows: [
    { face: 'Face 1', catalogueId: '77', technique: 'CO2', outcome: 'added', row: 16, settleMs: 800, ms: 2_100 },
    { face: 'Face 2', catalogueId: '77', technique: 'CO2', outcome: 'failed', settleMs: 300, ms: 3_400, reason: 'Magento did not add an item row.' }] };
  w.deps.update = async () => ({ ok: false, reason: 'Not every row could be added to the form (...). Nothing was saved.', addition });
  const list = magento(w.list);
  const { last } = await run(w, [plan(list, '558', '1000')]);
  assert.deepEqual([last.rows[0]!.state, last.rows[0]!.step], ['error', 'update']);
  assert.deepEqual(w.logs[0]!.pps[0]!.addition, addition);
});

// User decision 2026-12-10: once a PP has started writing, any failure stops the Run. The PPs after it are untouched.
const failed = (reason: string, created: CopyPpResponse['created'] = {}, status: CopyPpResponse['status'] = 'failed'): CopyPpResponse =>
  ({ source: 'magento-pp-copy', requestId: '', status, reason, steps: [], created });
const STOPS: Array<{ name: string; over: (w: World) => void; step: string; detail: RegExp; left: RegExp; discarded: boolean }> = [
  { name: 'a copy that refuses before writing', over: w => { w.deps.copy = async () => failed('PP1000 already has a Magento record.', {}, 'refused'); },
    step: 'copy', detail: /PP1000 already has a Magento record\./, left: /^Nothing was made: the copy refused before writing\.$/, discarded: false },
  { name: 'a copy that fails after its set was made', over: w => { w.deps.copy = async () => failed('The copy did not open.', { setId: '6001' }); },
    step: 'copy', detail: /The copy did not open\./, left: /^Set 6001 was made, with no record\. Check it in Magento\.$/, discarded: false },
  { name: 'an update whose form is not exactly as planned', over: w => { w.deps.update = async () => ({ ok: false, reason: 'The form does not hold exactly the planned options after the change. Nothing was saved.' }); },
    step: 'update', detail: /not hold exactly the planned options/, left: /^PP1000 exists \(record 9000\) with the old options\. Read the list again: it shows as "update only: PP1000 already exists"\.$/, discarded: true },
  { name: 'a helper that cannot open the copy', over: w => { w.deps.open = async () => ({ reason: 'Record 9000 could not be opened.' }); },
    step: 'update', detail: /Record 9000 could not be opened\./, left: /^PP1000 exists \(record 9000\) with the old options\./, discarded: false },
  { name: 'a Save Magento rejects', over: w => { w.deps.save = async (_id, entityId) => ({ source: 'pp-save', requestId: '', entityId, status: 'rejected', reason: 'Magento did not save.', magentoMessage: 'Required field.', keptOpen: false } as SavePpFormResponse); },
    step: 'save', detail: /Magento did not save\. Magento said: Required field\./, left: /^PP1000 exists \(record 9000\) with the old options\./, discarded: true },
  // B1: "saved" proves the added rows; the whole record read again must also be exactly the plan.
  { name: 'a Save whose read-back still holds a removed row', over: w => { const save = w.deps.save; w.deps.save = async (...args) => {
      const reply = await save(...args), copy = w.list.find(item => item.entityId === args[1])!;
      return { ...reply, snapshot: snap(updated(copy, [...NEW_ITEMS, ['f2', '104']])) }; }; },
    step: 'save', detail: /Magento saved PP1000, but the record read again is not exactly the planned options\./,
    left: /^PP1000 \(record 9000\) was saved; its options are not proven to be the New table\./, discarded: false },
  { name: 'a Save with no read-back', over: w => { const save = w.deps.save; w.deps.save = async (...args) => ({ ...await save(...args), snapshot: undefined }); },
    step: 'save', detail: /^Magento saved PP1000, but the record could not be read again, so its options could not be proven\.$/, left: /not proven to be the New table/, discarded: false },
  // Live r11: the read-back of the reloaded form had no technique list. That is "not proven", never a mismatch claim.
  { name: 'a Save whose read-back has no technique list', over: w => { const save = w.deps.save; w.deps.save = async (...args) => {
      const reply = await save(...args); return { ...reply, snapshot: { ...reply.snapshot!, catalogue: undefined } }; }; },
    step: 'save', detail: /^Magento saved PP1000, but the record read again did not show Magento's technique list, so its options could not be proven\.$/,
    left: /^PP1000 \(record 9000\) was saved; its options are not proven to be the New table\./, discarded: false },
];
for (const c of STOPS) {
  test(`Run stops on ${c.name}; it says the step and what is left, and the PPs after are untouched`, async () => {
    const w = world(); c.over(w);
    const list = magento(w.list);
    const { last } = await run(w, [plan(list, '558', '1000'), plan(list, '30', '1001'), plan(list, '31', '1002')]);
    assert.equal(last.status, 'stopped');
    assert.equal(last.reason, `The Run stopped because PP558 failed at the ${c.step} step.`);
    assert.deepEqual(w.pauses, [], 'a failure stops at once, with no pause');
    const [a, b, d] = last.rows;
    assert.deepEqual([a!.state, a!.step], ['error', c.step]);
    assert.match(a!.detail, c.detail); assert.match(a!.left, c.left);
    // Live r12: the failed update step had no time in the log. The step that fails keeps its time.
    assert.equal(typeof a!.timings?.[c.step as 'copy'], 'number', `the ${c.step} step keeps its time`);
    for (const later of [b!, d!]) assert.deepEqual([later.state, later.left], ['skipped', 'Nothing was changed for this PP.']);
    assert.equal(b!.detail, 'Not started: the Run stopped because PP558 failed at the ' + c.step + ' step.');
    assert.deepEqual(w.calls.filter(call => /30|31|1001|1002/.test(call)), [], 'nothing was read or written for the PPs after');
    assert.equal(w.calls.includes('discard 77'), c.discarded, 'an unsaved helper form is closed without saving');
    assert.ok(!w.calls.some(call => call.startsWith('save') && c.step !== 'save'), 'no Save after a failed update');
  });
}

test('Run stops: a copy stuck on the source set, and a Save whose outcome is unknown; the PPs after are not started', async () => {
  const stuck = world();
  stuck.deps.copy = async (_id, copy) => { stuck.calls.push(`copy ${copy.sourceCode}`); return { source: 'magento-pp-copy', requestId: '', status: 'failed', reason: 'Save did not confirm.', steps: [],
    created: { setId: '6001', recordId: '9100' }, rescue: { plan: copy, recordId: '9100', setId: '6001', saved: false } } as unknown as CopyPpResponse; };
  let list = magento(stuck.list);
  let { last } = await run(stuck, [plan(list, '558', '1000'), plan(list, '30', '1001')]);
  assert.equal(last.status, 'stopped');
  assert.equal(last.reason, 'The Run stopped because PP558 failed at the copy step.');
  assert.deepEqual([last.rows[0]!.state, last.rows[0]!.rescue?.recordId], ['error', '9100']);
  assert.match(last.rows[0]!.left, /Record 9100 is a copy still on the source set\. Finish it with "Finish this copy"/);
  assert.deepEqual([last.rows[1]!.state, last.rows[1]!.left], ['skipped', 'Nothing was changed for this PP.']);
  assert.ok(!stuck.calls.includes('copy 30'));

  const unknown = world({ save: async (_id, entityId) => ({ source: 'pp-save', requestId: '', entityId, status: 'unknown', reason: 'Save was pressed; no answer.', keptOpen: true } as SavePpFormResponse) });
  list = magento(unknown.list);
  ({ last } = await run(unknown, [plan(list, '558', '1000'), plan(list, '30', '1001')]));
  assert.equal(last.status, 'stopped');
  assert.match(last.rows[0]!.left, /PP1000 \(record 9000\): the Save's outcome is not known\. Check the record in Magento before anything else\./);
  assert.ok(!unknown.calls.includes('discard 77'), 'an unknown Save is left as it is for a person to check');
  assert.equal(last.rows[1]!.state, 'skipped');
  assert.ok(!unknown.calls.some(call => call.startsWith('copy 30')));
});

test('Run: Stop takes effect between PPs', async () => {
  const w = world(), list = magento(w.list);
  const save = w.deps.save;
  w.deps.save = async (...args) => { assert.equal(stopPpBatch('run-1').reason, 'Stopping after the PP that is running now.'); return save(...args); };
  const { last } = await run(w, [plan(list, '558', '1000'), plan(list, '30', '1001')]);
  assert.equal(last.status, 'stopped');
  assert.deepEqual(last.rows.map(row => row.state), ['done', 'skipped']);
  assert.equal(last.reason, 'The Run stopped because you pressed Stop.');
  assert.ok(!w.calls.some(call => call.startsWith('copy 30')));
});

test('Run: PP429 and PP601 are refused in a Run, whatever the plan says', async () => {
  const w = world(), list = magento(w.list);
  const good = plan(list, '558', '1000');
  const from429 = { ...good, copy: { ...good.copy, sourceCode: '429' } }, to601 = { ...plan(list, '30', '1001'), copy: { ...plan(list, '30', '1001').copy, targetCode: '601' } };
  const entity = { ...plan(list, '31', '1002') }; entity.copy = { ...entity.copy, sourceRecordId: '601' };
  const { last } = await run(w, [from429, to601, entity]);
  assert.deepEqual(last.rows.map(row => [row.state, row.detail]), Array(3).fill(['skipped', 'Refused: PP429 and PP601 are protected and never changed.']));
  assert.deepEqual(w.calls, ['window', 'list', 'close window'], 'only the one list read; nothing per PP');
});

test('Run: a helper tab with an unsaved form is never reused; the Run refuses or skips', async () => {
  const kept = world({ helper: async () => ({ status: 'unsaved-form', keptTabId: 41 }) });
  const list = magento(kept.list);
  const refused = await runPpBatch('run-5', [plan(list, '558', '1000')], true, undefined, ON, kept.deps);
  assert.equal(refused.status, 'refused');
  assert.match(refused.reason, /Helper tab 41 still holds an unsaved form\. Press Stop in Details/);
  // A form left behind during the Run: the next PP is skipped before anything is read.
  let n = 0;
  const later = world({ helper: async () => (n++ < 2 ? { status: 'idle' } : { status: 'unsaved-form', keptTabId: 42 }) });
  const { last } = await run(later, [plan(list, '558', '1000'), plan(list, '30', '1001')]);
  assert.deepEqual(last.rows.map(row => row.state), ['done', 'skipped']);
  assert.equal(last.rows[1]!.detail, 'A helper tab still holds a form. Close it in Details first.');
  assert.ok(!later.calls.includes('review 30'));
});

test('Run: a copy an earlier Run left is updated only, after its own checks; a copy changed by hand is skipped', async () => {
  const w = world(), list = magento(w.list);
  const confirmed = plan(list, '558', '1000');
  // The earlier Run copied PP558 to PP1000 and stopped before the update.
  w.list.push(record('1000', '9500', '6500', OLD, confirmed.copy.setName, confirmed.copy.optionTitle));
  const update: PpBatchPlan = { ...confirmed, copied: { recordId: '9500' } };
  const { last } = await run(w, [update]);
  assert.equal(last.rows[0]!.state, 'done');
  assert.deepEqual(w.calls, ['window', 'list', 'review 558', 'detail', 'record 700', 'list', 'open 9500', 'update 9500 +4 -2', 'save 9500',
    'record 9500', 'record 700', 'list', 'close window'], 'no copy runs');

  const moved = world();
  moved.list.push(record('1000', '9500', '6500', [['f1', '101']], confirmed.copy.setName, confirmed.copy.optionTitle));
  const second = await run(moved, [update]);
  assert.equal(second.last.rows[0]!.state, 'skipped');
  assert.match(second.last.rows[0]!.detail, /The options of PP1000 are no longer the options of PP558: someone changed them\./);
  const shared = world();
  shared.list.push(record('1000', '9500', '6500', OLD, confirmed.copy.setName, confirmed.copy.optionTitle), record('77', '9501', '6500'));
  assert.match((await run(shared, [update])).last.rows[0]!.detail, /Set 6500 also holds record 9501\./);
  assert.ok(!moved.calls.some(call => call.startsWith('open')) && !shared.calls.some(call => call.startsWith('open')));
});

test('Run: a Notion page edited after the confirmation is skipped', async () => {
  const w = world({ detail: async id => ({ status: 'found', pageId: id, checkedAt: '', reason: '', newLines: [...NEW, 'extra'], pendencias: [NONE], partial: false }) });
  const { last } = await run(w, [plan(magento(w.list), '558', '1000')]);
  assert.deepEqual([last.rows[0]!.state, last.rows[0]!.detail], ['skipped', 'The Notion page of PP558 changed since you confirmed. Read the list again.']);
  assert.ok(!w.calls.some(call => call.startsWith('record')), 'no Magento record read for it');
});

test('Run (N2): an update-only copy must be on a set named the way Copy PP names it', async () => {
  const w = world(), list = magento(w.list);
  const confirmed = plan(list, '558', '1000');
  w.list.push(record('1000', '9500', '6500', OLD, 'Hand made (PP558)', confirmed.copy.optionTitle));
  const forged: PpBatchPlan = { ...confirmed, copy: { ...confirmed.copy, setName: 'Hand made (PP558)' }, copied: { recordId: '9500' } };
  const { last } = await run(w, [forged]);
  assert.deepEqual([last.rows[0]!.state, last.rows[0]!.detail], ['skipped', 'Record 9500 is not on a set named the way Copy PP names it.']);
  assert.ok(!w.calls.some(call => call.startsWith('open')));
});

test('Run (B2): while a Run is going, Copy PPs, Finish this copy, a single copy, Apply and Save from Details refuse', async () => {
  let release!: () => void;
  const slow = world({ review: async code => { await new Promise<void>(resolve => { release = resolve; }); return { status: 'found', pageId: pageId(code), reviewStatus: 'Validado', reason: '' }; } });
  const one = plan(magento(slow.list), '558', '1000');
  assert.equal((await runPpBatch('run-7', [one], true, undefined, ON, slow.deps)).status, 'running');
  const rows = [{ face: 'Bolso Esquerdo', magentoFace: 'Bolso Esquerdo', technique: T1, catalogueId: '101' }];
  const copy = await runPpCopy('copy-1', one.copy, true);
  const batch = await startPpCopyBatch('copy-batch-1', [one.copy], true, undefined, async () => assert.fail('never copies'));
  const finish = await finishPpCopy('finish-1', { plan: one.copy, recordId: '9100', setId: '6001', saved: false }, true, undefined, true);
  const apply = await applyPpPlan('apply-1', '700', undefined, 'exact-record', undefined, rows, 'add', { ppCode: '558', confirm: true }, true);
  const save = await savePpForm('save-1', '700', 77, rows, undefined, 'append', { ppCode: '558', confirm: true }, true);
  for (const reply of [copy, batch, finish, apply, save]) assert.equal(reply.reason, PP_RUN_BUSY);
  assert.deepEqual([copy.status, batch.status, finish.status, apply.status, save.status], ['refused', 'refused', 'refused', 'busy', 'busy']);
  assert.equal(ppRunBusy('run-7-1-save'), '', 'the Run\'s own calls pass');
  while (!release) await new Promise(resolve => setTimeout(resolve, 1));
  release(); await ppBatchSettled();
  assert.equal(ppRunBusy('apply-2'), '', 'the lock ends with the Run');
});

// The card: one list, one Run button, a confirmation that names the new codes, then the progress and the summary.
const page558 = { pageId: pageId('558'), code: '558', name: '558 - AVENTAL' };

test('Run log: run id, host, times, and per PP the codes, record ids, timings, result, proof and the full source JSON with its hash', async () => {
  const w = world(), list = magento(w.list);
  const { last } = await run(w, [plan(list, '558', '1000')]);
  assert.equal(w.logs.length, 1);
  const log = w.logs[0]!, pp = log.pps[0]!;
  assert.deepEqual([log.runId, log.host, log.status, typeof log.startedAt, typeof log.endedAt], ['run-1', 'bestofgifts.pt', 'done', 'number', 'number']);
  assert.ok(log.endedAt! >= log.startedAt);
  assert.match(log.limits, /no per-row sku or type/);
  assert.deepEqual([pp.sourceCode, pp.targetCode, pp.sourceRecordId, pp.created.recordId, pp.pageId, pp.state], ['558', '1000', '700', '9000', pageId('558'), 'done']);
  assert.deepEqual(pp.sourceRecord, record('558', '700', '500'), 'the full source record as Magento listed it');
  assert.match(pp.sourceHash!, /^[0-9a-f]{64}$/);
  assert.equal(pp.sourceAfterHash, pp.sourceHash, 'the source read again after the PP is the same');
  assert.deepEqual(Object.keys(pp.timings ?? {}), ['check', 'copy', 'update', 'save', 'proof']);
  assert.deepEqual([pp.proof?.source, pp.proof?.afterSave?.ok, pp.proof?.afterSave?.problems, pp.proof?.final?.ok], ['same', true, [], true]);
  // What the tool cannot know is listed as not checked, per added option, never as ok.
  assert.equal(pp.proof?.afterSave?.notChecked?.length, 12);
  assert.ok(pp.proof?.afterSave?.notChecked?.includes(`Price of added ${A6} on Bolso Direito: empty (the catalogue gives no price).`));
  assert.ok(pp.proof?.afterSave?.notChecked?.includes(`Title of added ${T1} on Bolso Esquerdo: Magento lists none.`));
  assert.deepEqual([log.finalPass?.checked, log.finalPass?.ok], [1, 1]);
  assert.equal(last.rows[0]!.state, 'done');
  assert.deepEqual(w.saved.at(-1)?.status, 'done', 'the saved Run state is the end state');
  assert.ok(w.saved.some(state => state.rows[0]!.state === 'running' && state.rows[0]!.step === 'save'), 'the state was saved at each step');
});

test('Run restart: a worker restart mid-Run shows "Interrupted at PP X, step Y" and what may be left; the log says the same', async () => {
  let release!: () => void;
  const w = world();
  const realSave = w.deps.save;
  w.deps.save = async (...args) => { if (!release) await new Promise<void>(resolve => { release = resolve; }); return realSave(...args); };
  const list = magento(w.list);
  await runPpBatch('run-r', [plan(list, '558', '1000'), plan(list, '30', '1001')], true, undefined, ON, w.deps);
  while (!release) await new Promise(resolve => setTimeout(resolve, 1));
  // The worker restarts: its memory is gone, only the saved state is left.
  ppBatchForgetForTest();
  const cut = await ppBatchStatusSaved(w.deps);
  assert.equal(cut.status, 'interrupted');
  assert.match(cut.reason, /^Interrupted at PP558 -> PP1000, step save \(the extension restarted\)\./);
  assert.deepEqual(cut.rows.map(row => [row.state, row.left]), [
    ['error', 'PP1000: the Save\'s outcome is not known. Check the record in Magento before anything else.'],
    ['skipped', 'Nothing was changed for this PP.']]);
  assert.equal(w.logs[0]!.status, 'interrupted');
  assert.equal(w.logs[0]!.pps[0]!.sourceRecordId, '700', 'the log keeps its own fields');
  assert.equal((await ppBatchStatusSaved(w.deps)).status, 'interrupted', 'read again: still interrupted, never "running"');
  release(); await ppBatchSettled(); ppBatchForgetForTest();
});

test('Run resume: after an interruption at the update step, the next Run carries on; the half PP goes through update only', async () => {
  const w = world(), list = magento(w.list);
  const confirmed = plan(list, '558', '1000');
  // The copy the interrupted Run made, still with the source's options.
  w.list.push(record('1000', '9500', '6500', OLD, confirmed.copy.setName, confirmed.copy.optionTitle));
  const { last } = await run(w, [{ ...confirmed, copied: { recordId: '9500' } }, plan(list, '30', '1001')]);
  assert.deepEqual(last.rows.map(row => [row.state, row.left]), [['done', 'PP1000 is record 9500 with the New options.'], ['done', 'PP1001 is record 9000 with the New options.']]);
  assert.ok(!w.calls.includes('copy 558->1000'), 'the half PP is not copied again');
});

test('Run: Magento signing out stops the Run cleanly with a plain message; nothing more is written and the PPs left can run again', async () => {
  const w = world();
  const realRecord = w.deps.record;
  w.deps.record = async id => id === '702' ? { status: 'signed-out', reason: 'Sign in to Magento.' } : realRecord(id);
  const list = magento(w.list);
  const { last } = await run(w, [plan(list, '558', '1000'), plan(list, '30', '1001'), plan(list, '31', '1002')]);
  assert.equal(last.status, 'stopped');
  assert.equal(last.reason, 'The Run stopped because Magento signed you out. Sign in to Magento, then Read list and Run again: the PPs left are ticked.');
  assert.deepEqual(last.rows.map(row => row.state), ['done', 'skipped', 'skipped']);
  assert.ok(!w.calls.some(call => /copy 3[01]/.test(call)));
  // Signed out before anything: the first list read says so.
  const out = world({ list: async () => ({ source: 'magento-options-list', status: 'signed-out', reason: 'Sign in to Magento.' }) });
  const first = await run(out, [plan(magento(sources()), '558', '1000')]);
  assert.deepEqual([first.last.status, first.last.rows[0]!.state], ['stopped', 'skipped']);
  assert.match(first.last.reason, /Magento signed you out/);
});

test('Run: a source PP whose record changed during its PP is an Error and the Run stops', async () => {
  const w = world();
  const realSave = w.deps.save;
  w.deps.save = async (...args) => { const out = await realSave(...args); w.list[0] = { ...w.list[0]!, fields: { ...w.list[0]!.fields, option_title: 'CHANGED' } }; return out; };
  const list = magento(w.list);
  const { last } = await run(w, [plan(list, '558', '1000'), plan(list, '30', '1001')]);
  assert.equal(last.status, 'stopped');
  assert.deepEqual([last.rows[0]!.state, last.rows[0]!.step, last.rows[0]!.proof?.source], ['error', 'proof', 'changed']);
  assert.equal(last.rows[0]!.detail, 'PP558\'s own record changed during the Run. It must never change.');
  assert.notEqual(w.logs[0]!.pps[0]!.sourceAfterHash, w.logs[0]!.pps[0]!.sourceHash);
  assert.equal(last.rows[1]!.state, 'skipped');
});

test('Run: a Notion page edited after the list was read is skipped on its edit time alone; unchanged, its body is not read again', async () => {
  const at = '2026-12-10T10:00:00.000Z';
  const w = world({ review: async code => ({ status: 'found', pageId: pageId(code), reviewStatus: 'Validado', reason: '', lastEditedAt: code === '558' ? '2026-12-11T09:00:00.000Z' : at }) });
  const list = magento(w.list);
  const readAt = '2026-12-10T10:05:00.000Z';
  const { last } = await run(w, [{ ...plan(list, '558', '1000'), lastEditedAt: at, bodyReadAt: readAt }, { ...plan(list, '30', '1001'), lastEditedAt: at, bodyReadAt: readAt }]);
  assert.deepEqual(last.rows.map(row => [row.state, row.detail]), [
    ['skipped', 'The Notion page of PP558 was edited after you read the list. Read the list again.'], ['done', 'Saved, read back and proven, 12 values not checked (see the log).']]);
  assert.ok(!w.calls.includes('detail'), 'no page body read');
  assert.ok(!w.calls.includes('record 700'), 'nothing read in Magento for the skipped PP');
});

test('Run (S1): a body read within 2 minutes of the page\'s edit time is read again (Notion rounds the time to the minute)', async () => {
  const at = '2026-12-10T10:00:00.000Z';
  // Edited again in the same minute as the dashboard's read: same edit time, other New lines.
  const w = world({ review: async code => ({ status: 'found', pageId: pageId(code), reviewStatus: 'Validado', reason: '', lastEditedAt: at }),
    detail: async id => { w.calls.push('detail'); return { status: 'found', pageId: id, checkedAt: '', reason: '', newLines: [...NEW, 'changed'], pendencias: [NONE], partial: false } as PpMigrationDetail; } });
  const list = magento(w.list);
  const { last } = await run(w, [{ ...plan(list, '558', '1000'), lastEditedAt: at, bodyReadAt: '2026-12-10T10:00:40.000Z' },
    { ...plan(list, '30', '1001'), lastEditedAt: at, bodyReadAt: '2026-12-10T10:01:59.000Z' }]);
  assert.deepEqual(last.rows.map(row => [row.state, row.detail]), [
    ['skipped', 'The Notion page of PP558 changed since you confirmed. Read the list again.'],
    ['skipped', 'The Notion page of PP30 changed since you confirmed. Read the list again.']]);
  assert.equal(w.calls.filter(call => call === 'detail').length, 2, 'both bodies read again');
  assert.ok(!w.calls.some(call => call.startsWith('copy')));
});

// Live r19: re-proving PP1015 (993) without a write. A copy that holds New, its added rows stored with the catalogue id
// as their name (as Magento stores every item), is proven by a check-only Run; nothing is opened, changed or saved.
test('Run (check only): a copy whose added rows store the catalogue id as their name is proven; nothing is written', async () => {
  const w = world(), list = magento(w.list);
  const first = plan(list, '558', '1000');
  const copy = record('1000', '9500', '6500', NEW_ITEMS, first.copy.setName, first.copy.optionTitle);
  const options = JSON.parse(copy.options!) as { sub_options_items: { sub_options_items: Array<Record<string, unknown>> } };
  for (const item of options.sub_options_items.sub_options_items) Object.assign(item, { name: item.name_option, sort: '1', price: '' });
  w.list.push({ ...copy, options: JSON.stringify(options) });
  const { last } = await run(w, [{ ...first, copied: { recordId: '9500' }, checkOnly: true }]);
  assert.deepEqual([last.rows[0]!.state, last.rows[0]!.proof?.afterSave?.problems], ['done', []], last.rows[0]!.detail);
  assert.match(last.rows[0]!.detail, /^Already had the New options: checked, proven.*Nothing was written\.$/);
  assert.ok(!w.calls.some(call => /^(copy|open|update|save)/.test(call)), 'nothing written');
});

test('Run (S2): a copy that already holds New is checked only (proof, no write): Done when it matches, Error (the Run goes on) when not', async () => {
  const w = world(), list = magento(w.list);
  const first = plan(list, '558', '1000'), second = plan(list, '30', '1001');
  w.list.push(record('1000', '9500', '6500', NEW_ITEMS, first.copy.setName, first.copy.optionTitle));
  // PP1001 holds New but a kept field was changed by hand: its record title differs from PP30.
  w.list.push({ ...record('1001', '9501', '6501', NEW_ITEMS, second.copy.setName, second.copy.optionTitle), fields: { option_title: second.copy.optionTitle, attribute_set_id: '6501', is_required: '1' } });
  const { last } = await run(w, [{ ...first, copied: { recordId: '9500' }, checkOnly: true }, { ...second, copied: { recordId: '9501' }, checkOnly: true }]);
  assert.deepEqual(last.rows.map(row => row.state), ['done', 'error']);
  assert.equal(last.rows[0]!.detail, 'Already had the New options: checked, proven, 12 values not checked (see the log). Nothing was written.');
  assert.match(last.rows[1]!.detail, /record fields or per-store titles differ/);
  assert.equal(last.rows[1]!.left, 'PP1001 (record 9501): the check found a problem. Nothing was written in this Run. Check the record in Magento.');
  assert.ok(!w.calls.some(call => /^(copy|open|update|save)/.test(call)), 'nothing written');
  assert.equal(last.status, 'done');
  // Check only refuses a copy that does not hold New yet.
  const old = world(), oldList = magento(old.list);
  const p = plan(oldList, '558', '1000');
  old.list.push(record('1000', '9500', '6500', OLD, p.copy.setName, p.copy.optionTitle));
  const refused = await run(old, [{ ...p, copied: { recordId: '9500' }, checkOnly: true }]);
  assert.deepEqual([refused.last.rows[0]!.state, refused.last.rows[0]!.detail], ['skipped', 'The options of PP1000 differ from what you confirmed. Read the list again.']);
  assert.equal((await runPpBatch('run-x', [{ ...p, checkOnly: true }], true, undefined, ON, old.deps)).status, 'refused', 'check only needs a copy');
});

test('Run: a check-only PP whose source record changed stops the Run (something unexpected), unlike a check-only proof mismatch', async () => {
  const w = world(), list = magento(w.list);
  const first = plan(list, '558', '1000'), second = plan(list, '30', '1001');
  w.list.push(record('1000', '9500', '6500', NEW_ITEMS, first.copy.setName, first.copy.optionTitle));
  w.list.push(record('1001', '9501', '6501', NEW_ITEMS, second.copy.setName, second.copy.optionTitle));
  // PP558's own record changes while its check runs.
  const realRecord = w.deps.record;
  let reads = 0;
  w.deps.record = async id => { if (id === '700' && ++reads === 2) w.list[0] = { ...w.list[0]!, fields: { ...w.list[0]!.fields, option_title: 'CHANGED' } }; return realRecord(id); };
  const { last } = await run(w, [{ ...first, copied: { recordId: '9500' }, checkOnly: true }, { ...second, copied: { recordId: '9501' }, checkOnly: true }]);
  assert.equal(last.status, 'stopped');
  assert.deepEqual([last.rows[0]!.state, last.rows[0]!.proof?.source, last.rows[0]!.detail], ['error', 'changed', 'PP558\'s own record changed during the Run. It must never change.']);
  assert.equal(last.rows[1]!.state, 'skipped');
  assert.ok(!w.calls.includes('record 702'), 'the next PP was not started');
  assert.ok(!w.calls.some(call => /^(copy|open|update|save)/.test(call)), 'nothing written');
});

test('Run (N1): an update-only PP re-reads the list just before writing: a record added to its set meanwhile is caught', async () => {
  const w = world(), list = magento(w.list);
  const confirmed = plan(list, '558', '1000');
  w.list.push(record('1000', '9500', '6500', OLD, confirmed.copy.setName, confirmed.copy.optionTitle));
  const realReview = w.deps.review;
  w.deps.review = async code => { w.list.push(record('77', '9777', '6500')); return realReview(code); };
  const { last } = await run(w, [{ ...confirmed, copied: { recordId: '9500' } }]);
  assert.deepEqual([last.rows[0]!.state, last.rows[0]!.detail], ['skipped', 'Set 6500 also holds record 9777.']);
  assert.ok(!w.calls.some(call => call.startsWith('open')));
});

test('Run: a new code taken meanwhile is skipped at the copy\'s own check (nothing made) and the Run goes on', async () => {
  const w = world();
  const realCopy = w.deps.copy;
  w.deps.copy = async (id, copy, ...rest) => copy.targetCode === '1000'
    ? { source: 'magento-pp-copy', requestId: id, status: 'refused', reason: 'PP1000 is already used by record 9900. Nothing was changed.', created: {},
      steps: [{ step: 'check', state: 'failed', detail: 'PP1000 is taken.' }] } as unknown as CopyPpResponse
    : realCopy(id, copy, ...rest);
  const list = magento(w.list);
  const { last } = await run(w, [plan(list, '558', '1000'), plan(list, '30', '1001')]);
  assert.equal(last.status, 'done');
  assert.deepEqual(last.rows.map(row => [row.state, row.left]), [['skipped', 'Nothing was changed for this PP.'], ['done', 'PP1001 is record 9000 with the New options.']]);
  assert.match(last.rows[0]!.detail, /^The copy's own check refused: PP1000 is already used/);
});

test('Run: the proof after Save catches a record field the Save changed; the Run stops with an Error', async () => {
  const w = world();
  const realSave = w.deps.save;
  w.deps.save = async (id, entityId, ...rest) => {
    const out = await realSave(id, entityId, ...rest);
    const at = w.list.findIndex(item => item.entityId === entityId);
    w.list[at] = { ...w.list[at]!, fields: { ...w.list[at]!.fields, is_required: '1' } };
    return out;
  };
  const list = magento(w.list);
  const { last } = await run(w, [plan(list, '558', '1000'), plan(list, '30', '1001')]);
  assert.equal(last.status, 'stopped');
  assert.deepEqual([last.rows[0]!.state, last.rows[0]!.step, last.rows[0]!.proof?.afterSave?.ok], ['error', 'proof', false]);
  assert.match(last.rows[0]!.detail, /record fields or per-store titles differ from the source PP/);
  assert.equal(last.rows[1]!.state, 'skipped');
});

test('Run final pass: a new PP that no longer matches Notion New when read again at the end is named in the summary and the log', async () => {
  const w = world();
  let lists = 0;
  w.deps.list = async () => {
    w.calls.push('list');
    // The final read: someone added a row to PP1000 meanwhile.
    if (++lists === 2) { const at = w.list.findIndex(item => item.entityId === '9000'); w.list[at] = updated(w.list[at]!, [...NEW_ITEMS, ['f1', '104']]); }
    return magento(w.list);
  };
  const list = magento(w.list);
  const { last } = await run(w, [plan(list, '558', '1000'), plan(list, '30', '1001')]);
  assert.equal(last.status, 'done');
  assert.equal(last.reason, 'Run finished: 2 done, 0 skipped, 0 with an error. Final check: 1 of 2 new PP(s) do NOT match. See the log.');
  assert.deepEqual(last.rows.map(row => row.proof?.final?.ok), [false, true]);
  assert.deepEqual(last.rows[0]!.proof?.final?.problems, ['The catalogue ids per face are not exactly the Notion New table.']);
  assert.deepEqual([w.logs[0]!.finalPass?.checked, w.logs[0]!.finalPass?.ok], [2, 1]);
});

test('Run: a copy form read without its technique list stops the PP; the row and the log name each review row (face, option, why)', async () => {
  const w = world();
  w.deps.update = async (_id, _tab, entityId, _code, _add, _remove, check) => {
    const copy = w.list.find(item => item.entityId === entityId)!;
    const reason = check(ppListSnapshot(copy, null, READ_AT), false);
    return { ok: !reason, reason: `${reason} Nothing was changed.` };
  };
  const list = magento(w.list);
  const { last } = await run(w, [plan(list, '558', '1000')]);
  const named = `Bolso Esquerdo: "${T1}" (catalogue list not read); Bolso Esquerdo: "${A6}" (catalogue list not read); ` +
    `Bolso Direito: "${T1}" (catalogue list not read); Bolso Direito: "${A6}" (catalogue list not read).`;
  assert.equal(last.rows[0]!.state, 'error');
  assert.ok(last.rows[0]!.detail.includes(`4 option(s) need a review: no exact Magento label or face. ${named}`), last.rows[0]!.detail);
  assert.ok(w.logs[0]!.pps[0]!.detail.includes(named), 'the same rows in the Run log');
});

test('ppProof: an added option is checked against its catalogue label; its price and other store titles are "not checked", never ok', () => {
  const source = record('558', '700', '500');
  const rows = ppBatchRows(page558, NEW, snap(source));
  const saved = (name: Record<string, string>): PpListRecord => {
    const item = record('1000', '9000', '6000', NEW_ITEMS), options = JSON.parse(item.options!) as { sub_options_items: { sub_options_items: Array<Record<string, unknown>> } };
    options.sub_options_items.sub_options_items[0] = { ...options.sub_options_items.sub_options_items[0]!, name, price: '2.00' };
    return { ...item, options: JSON.stringify(options) };
  };
  const right = ppProof(page558, NEW, rows, snap(source), snap(saved({ '0': T1, '2': 'Transfer EN' })));
  assert.deepEqual([right.ok, right.problems], [true, []]);
  assert.ok(right.notChecked!.includes(`Per-store titles of added ${T1} on Bolso Esquerdo: 2 "Transfer EN" (the catalogue gives one label).`));
  assert.ok(right.notChecked!.includes(`Price of added ${T1} on Bolso Esquerdo: 2.00 (the catalogue gives no price).`));
  assert.ok(!right.notChecked!.some(line => line.startsWith(`Title of added ${T1} on Bolso Esquerdo`)), 'the title was checked');
  const wrong = ppProof(page558, NEW, rows, snap(source), snap(saved({ '0': T2 })));
  assert.deepEqual([wrong.ok, wrong.problems], [false, [`The added ${T1} on Bolso Esquerdo is stored with the title "${T2}", neither its catalogue id 101 nor its catalogue label.`]]);
});

// Live r19 (15 Dec): PP63 -> PP1015 (993) saved {name "15", name_option "15"} for each added row, as Magento stores every
// item (REA read: the admin name is the catalogue id). The proof refused it as "not the catalogue label".
test('ppProof (PP63 shape): an added option stored with its catalogue id as the title is proven; another id is a problem', () => {
  const OLD63: Array<[string, string]> = [['f1', '9'], ['f2', '9']];
  const source = record('63', '63', '500', OLD63);
  const NEW63 = ['New (proposta)', 'Para revisão.', 'Face / local | Opções propostas | Nota', `Bolso Esquerdo\nBolso Direito | ${T1} | Juntos.`];
  const rows = ppBatchRows({ ...page558, code: '63', name: '63 - AVENTAL' }, NEW63, snap(source));
  assert.deepEqual([rows.problem || '', rows.keep.length, rows.remove.length, rows.add.length], ['', 0, 2, 2]);
  const saved = (name: string): PpListRecord => ({ ...record('1015', '993', '6000', [['f1', '101'], ['f2', '101']]), options: JSON.stringify({
    sub_options: { sub_options: [{ record_id: '1', key_id: 'f1', name: 'Bolso Esquerdo' }, { record_id: '2', key_id: 'f2', name: 'Bolso Direito' }] },
    sub_options_items: { sub_options_items: [['f1', '10'], ['f2', '11']].map(([parent, id]) => ({ record_id: id, parent, name_option: '101', name, sort: '1', price: '' })) } }) });
  const page = { ...page558, code: '63', name: '63 - AVENTAL' };
  const right = ppProof(page, NEW63, rows, snap(source), snap(saved('101')));
  assert.deepEqual([right.ok, right.problems], [true, []]);
  assert.ok(!right.notChecked!.some(line => line.startsWith('Title of added')), 'the title was checked');
  const wrong = ppProof(page, NEW63, rows, snap(source), snap(saved('15')));
  assert.deepEqual([wrong.ok, wrong.problems], [false, [
    `The added ${T1} on Bolso Esquerdo is stored with the title "15", neither its catalogue id 101 nor its catalogue label.`,
    `The added ${T1} on Bolso Direito is stored with the title "15", neither its catalogue id 101 nor its catalogue label.`]]);
});

test('ppProof: a kept option whose price changed, and added options out of the Notion order, are named', () => {
  const source = record('558', '700', '500', [['f1', '101'], ['f2', '104']]);
  const rows = ppBatchRows(page558, NEW, snap(source));
  assert.deepEqual([rows.keep.length, rows.add.length, rows.remove.length], [1, 3, 1]);
  const good = record('1000', '9000', '6000', NEW_ITEMS);
  assert.deepEqual(ppProof(page558, NEW, rows, snap(source), snap(good)).problems, []);
  const priced = JSON.parse(good.options!) as { sub_options_items: { sub_options_items: Array<Record<string, string>> } };
  priced.sub_options_items.sub_options_items[0]!.price = '2.50';
  assert.deepEqual(ppProof(page558, NEW, rows, snap(source), snap({ ...good, options: JSON.stringify(priced) })).problems,
    [`The kept option ${T1} on Bolso Esquerdo changed (price, names or another field).`]);
  const swapped = record('1000', '9000', '6000', [['f1', '101'], ['f1', '103'], ['f2', '103'], ['f2', '101']]);
  assert.deepEqual(ppProof(page558, NEW, rows, snap(source), snap(swapped)).problems, ['The added options on bolso direito are not in the Notion order.']);
});

test('Bordado: a plain "Bordado - Até X cm2" line plans 1º Vez then Repetição at its place; exact size only; the proof expects both', () => {
  const B60 = 'Bordado - Até 60 cm2 - Até 7,7x7,7 aprox. - BOLSO | BONE | MANGA - A7';
  const FIRST = 'Bordado - Até 60 cm2 (1º Vez) - Até 7,7x7,7 aprox. - BOLSO | BONE | MANGA';
  const AGAIN = 'Bordado - Até 60 cm2 (Repetição) - Até 7,7x7,7 aprox. - BOLSO | BONE | MANGA';
  const all = [...entries, { id: '168', label: FIRST }, { id: '169', label: AGAIN }, { id: '178', label: 'Bordado - Até 600 cm2 (1º Vez) - Até 24,5x24,5cm aprox. - A4' },
    { id: '179', label: 'Bordado - Até 600 cm2 (Repetição) - Até 24,5x24,5cm aprox. - A4' }, { id: '160', label: 'Bordado - Até 6 cm2 (1º Vez)' }];
  const lines = (cell: string): string[] => ['New (proposta)', 'Para revisão.', 'Face / local | Opções propostas | Nota', ppTableRow(['Bolso Esquerdo\nBolso Direito', cell, 'Juntos.'])];
  const NEW_B = lines(`${T1}\n${B60}\n${A6}`);
  const source = record('558', '700', '500', [['f1', '169']]);
  const form = (item: PpListRecord, catalogue = all): ScanPpDraftResponse => ppListSnapshot(item, catalogue, READ_AT);
  const rows = ppBatchRows(page558, NEW_B, form(source));
  assert.equal(rows.problem, '');
  assert.deepEqual(rows.keep.map(row => [row.magentoFace, row.catalogueId]), [['Bolso Esquerdo', '169']], 'a Repetição already on the face is kept');
  assert.deepEqual(rows.add.map(row => [row.magentoFace, row.catalogueId, row.technique]), [
    ['Bolso Esquerdo', '101', T1], ['Bolso Esquerdo', '168', FIRST], ['Bolso Esquerdo', '103', A6],
    ['Bolso Direito', '101', T1], ['Bolso Direito', '168', FIRST], ['Bolso Direito', '169', AGAIN], ['Bolso Direito', '103', A6]],
  'both options, 1º Vez first, at the line\'s place, titled with their catalogue labels');
  const both: Array<[string, string]> = [['f1', '101'], ['f1', '168'], ['f1', '169'], ['f1', '103'], ['f2', '101'], ['f2', '168'], ['f2', '169'], ['f2', '103']];
  assert.deepEqual(ppProof(page558, NEW_B, rows, form(source), form(record('1000', '9000', '6000', both))).problems, []);
  const oneOnly = ppProof(page558, NEW_B, rows, form(source), form(record('1000', '9000', '6000', both.filter(([face, id]) => !(face === 'f2' && id === '169')))));
  assert.equal(oneOnly.ok, false, 'a copy with only 1º Vez on a face fails the proof');
  // A line that names 1º Vez itself matches only that label, as before.
  assert.deepEqual(ppBatchRows(page558, lines(FIRST), form(record('558', '700', '500', []))).add.map(row => row.catalogueId), ['168', '168']);
  // Exact size: "6 cm2" never takes the 60 cm2 labels; with no "6 cm2 (Repetição)" label the line is for review.
  assert.match(ppBatchRows(page558, lines('Bordado - Até 6 cm2 - mini'), form(source)).problem, /^2 option\(s\) need a review/);
  // Repetition wording is not a plain line: the normal path, so with no exact label it is for review (Reviewer N4).
  for (const wording of [`${B60} - 2 vezes`, `${B60} (repetir)`, `${B60} - repetições`]) assert.match(ppBatchRows(page558, lines(wording), form(source)).problem, /^2 option\(s\) need a review/, wording);
  // A missing Repetição label is for review, never a single option.
  assert.match(ppBatchRows(page558, NEW_B, form(source, all.filter(entry => entry.id !== '169'))).problem, /^2 option\(s\) need a review/);
});

test('DTF UV: "Até 50 cm2" plans "Entre 11 e 25" then "Entre 26 e 50" at its place; other sizes stay exact; the proof expects both', () => {
  const UV50 = 'DTF UV - Até 50 cm2 (Até 7x7cm aprox.)', S25 = 'DTF UV - Entre 11 e 25 cm2 (Até 5x5cm aprox.)', S50 = 'DTF UV - Entre 26 e 50 cm2 (Até 7x7cm aprox.)';
  const all = [...entries, { id: '124', label: S25 }, { id: '125', label: S50 }];
  const lines = (cell: string): string[] => ['New (proposta)', 'Para revisão.', 'Face / local | Opções propostas | Nota', ppTableRow(['Bolso Esquerdo\nBolso Direito', cell, 'Juntos.'])];
  const NEW_U = lines(`${T1}\n${UV50}`);
  const form = (item: PpListRecord, catalogue = all): ScanPpDraftResponse => ppListSnapshot(item, catalogue, READ_AT);
  const source = record('558', '700', '500', []);
  const rows = ppBatchRows(page558, NEW_U, form(source));
  assert.equal(rows.problem, '');
  assert.deepEqual(rows.add.map(row => [row.magentoFace, row.catalogueId, row.technique]), [
    ['Bolso Esquerdo', '101', T1], ['Bolso Esquerdo', '124', S25], ['Bolso Esquerdo', '125', S50],
    ['Bolso Direito', '101', T1], ['Bolso Direito', '124', S25], ['Bolso Direito', '125', S50]]);
  const both: Array<[string, string]> = [['f1', '101'], ['f1', '124'], ['f1', '125'], ['f2', '101'], ['f2', '124'], ['f2', '125']];
  assert.deepEqual(ppProof(page558, NEW_U, rows, form(source), form(record('1000', '9000', '6000', both))).problems, []);
  assert.equal(ppProof(page558, NEW_U, rows, form(source), form(record('1000', '9000', '6000', both.filter(([, id]) => id !== '124')))).ok, false);
  // Only "Até 50" is mapped: another Excel size has no exact label and stays for review.
  assert.match(ppBatchRows(page558, lines('DTF UV - Até 25 cm2 (Até 5x5cm aprox.)'), form(source)).problem, /^2 option\(s\) need a review/);
});

test('Run card: read, tick, confirm the exact codes, run, and the end summary with what is left', async (t: TestContext) => {
  // @ts-expect-error - untyped transitive dependency
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<!doctype html><body><div id="root"></div></body>', { url: 'https://fixture.test/dashboard.html' });
  const globals = globalThis as Record<string, unknown>, saved: Record<string, unknown> = {};
  const keys = ['window', 'document', 'Event', 'HTMLElement', 'Node'];
  for (const key of [...keys, 'chrome']) saved[key] = globals[key];
  for (const key of keys) globals[key] = dom.window[key];
  const raf = options.requestAnimationFrame, poll = ppRunTiming.poll;
  options.requestAnimationFrame = (callback: () => void) => { setTimeout(callback, 0); };
  ppRunTiming.poll = 5;
  const root = dom.window.document.getElementById('root');
  t.after(() => { render(null, root); options.requestAnimationFrame = raf; ppRunTiming.poll = poll; for (const key of Object.keys(saved)) globals[key] = saved[key]; dom.window.close(); });
  const index: PpCatalogIndexRow[] = [{ pageId: pageId('558'), code: '558', name: '558 - AVENTAL', reviewStatus: 'Validado' },
    { pageId: pageId('30'), code: '30', name: '30 - AVENTAL', reviewStatus: 'Validado' }, { pageId: pageId('31'), code: '31', name: '31 - AVENTAL', reviewStatus: 'Validado' }];
  // PP31 was copied to PP1005 by an earlier Run that stopped before the update.
  const copied = record('1005', '9600', '6600', OLD, 'AS>PP1005_AVENTAL (PP31)', 'PP_AVENTAL');
  const done1000 = record('1000', '9000', '6000', NEW_ITEMS, 'AS>PP1000_AVENTAL (PP30)', 'PP_AVENTAL');
  let ran = false;
  const sent: Array<{ type: string; plans?: PpBatchPlan[]; confirm?: boolean }> = [];
  let status = { source: 'pp-batch', requestId: '', status: 'none', reason: '', rows: [] as unknown[] };
  globals.chrome = { runtime: { sendMessage: async (message: { type: string; pageId?: string; requestId?: string; plans?: PpBatchPlan[] }) => {
    sent.push(message);
    if (message.type === 'READ_PP_BATCH') return status;
    if (message.type === 'READ_PP_RUN_LOG') return { source: 'pp-run-log', logs: [] };
    if (message.type === 'FETCH_PP_CATALOG_INDEX_PAGE') return { status: 'page', rows: index, hasMore: false, nextCursor: null, checkedAt: '2026-12-10T10:00:00.000Z', reason: 'ok' };
    // After the Run, Magento holds PP1000: PP30's copy with the New options.
    if (message.type === 'READ_PP_LIST') return magento([...sources(), copied, ...(ran ? [done1000] : [])], ['AS>PP1005_AVENTAL (PP31)', ...(ran ? ['AS>PP1000_AVENTAL (PP30)'] : [])]);
    if (message.type === 'FETCH_PP_MIGRATION_DETAIL') return { status: 'found', pageId: message.pageId, checkedAt: '', reason: '', newLines: NEW, pendencias: [NONE], partial: false };
    if (message.type === 'RUN_PP_BATCH') {
      ran = true;
      status = { source: 'pp-batch', requestId: message.requestId!, status: 'done', reason: 'Run finished: 1 done, 0 skipped, 1 with an error.', rows: [
        { sourceCode: '30', targetCode: '1000', state: 'done', step: 'save', detail: 'Saved.', left: 'PP1000 is record 9000 with the New options.', created: {} },
        { sourceCode: '558', targetCode: '1001', state: 'error', step: 'update', detail: 'Not every row could be added.', left: 'PP1001 exists (record 9001) with the old options.', created: {} }] };
      return { ...status, status: 'running', reason: 'Running 1 of 2.' };
    }
    throw new Error('unexpected ' + message.type);
  } } };
  const flush = async (n = 10) => { for (let i = 0; i < n; i++) await new Promise(resolve => setTimeout(resolve, 0)); };
  const until = async (done: () => boolean) => { const end = Date.now() + 3000; while (!done() && Date.now() < end) await flush(1); assert.ok(done(), `condition not reached in time: ${text()}`); };
  const text = () => root.textContent as string;
  const button = (name: string) => [...root.querySelectorAll('button')].find((item: any) => item.textContent.startsWith(name)) as any;
  render(h(PpRun, { enabled: true }), root);
  await flush();
  assert.deepEqual(sent.map(item => item.type), ['READ_PP_BATCH'], 'only the Run status is read before the click');
  assert.equal(button('Run 0 PPs').disabled, true);
  button('Read list').click();
  await until(() => /PP30 -> PP1000/.test(text()));
  assert.match(text(), /PP30 -> PP1000 · keep 0, add 4, remove 2 · Ready/);
  assert.match(text(), /PP558 -> PP1001 · keep 0, add 4, remove 2 · Ready/);
  assert.match(text(), /PP31 -> PP1005 · keep 0, add 4, remove 2 · Update only: PP1005 already exists Record 9600 still has the old options\./);
  for (const box of root.querySelectorAll('input[type=checkbox]')) { box.click(); await flush(); }
  button('Run 3 PPs').click(); await flush();
  const panel = root.querySelector('[role=alert]')!.textContent as string;
  assert.match(panel, /PP30: copy to new code PP1000 \(set AS>PP1000_AVENTAL \(PP30\), title PP_AVENTAL\), change its options \(keep 0, add 4, remove 2\) and save\./);
  assert.match(panel, /PP558: copy to new code PP1001 /);
  assert.match(panel, /PP31: update only: PP1005 already exists \(record 9600\)\. No copy\. Change its options \(keep 0, add 4, remove 2\) and save\./);
  assert.equal(button('Run 3 PPs now').disabled, true, 'needs the tick');
  // A hidden helper page runs slowly and the Run writes nothing in it: the user is told before and during the Run.
  assert.match(panel, /Keep the Run window visible while it runs\./);
  const confirm = [...root.querySelectorAll('input[type=checkbox]')].find((box: any) => box.parentElement.textContent.includes('I checked this whole list')) as any;
  confirm.click(); await flush();
  button('Run 3 PPs now').click();
  await until(() => /Progress/.test(text()));
  assert.match(text(), /Progress\s*Keep the Run window visible while it runs\./);
  await until(() => /Result/.test(text()));
  assert.doesNotMatch(text(), /Keep the Run window visible/, 'not repeated once the Run ended');
  const runs = sent.filter(item => item.type === 'RUN_PP_BATCH');
  assert.equal(runs.length, 1, 'one confirmation, one Run');
  assert.equal(runs[0]!.confirm, true);
  assert.deepEqual(runs[0]!.plans!.map(item => [item.copy.sourceCode, item.copy.targetCode, item.copied?.recordId]), [['30', '1000', undefined], ['31', '1005', '9600'], ['558', '1001', undefined]]);
  assert.match(text(), /PP30 -> PP1000: Done/);
  // r12: the list read before the Run still showed PP30 as ready. It is read again when the Run ends.
  await until(() => /PP30 -> PP1000 · Done/.test(text()));
  assert.equal(sent.filter(item => item.type === 'FETCH_PP_CATALOG_INDEX_PAGE').length, 2, 'the list was read again after the Run');
  assert.doesNotMatch(text(), /PP30 -> PP1000 · keep 0, add 4, remove 2 · Ready/, 'the done PP is no longer offered as ready');
  assert.match(text(), /PP558 -> PP1001: Error\. Not every row could be added\.Left in Magento: PP1001 exists \(record 9001\) with the old options\./);
  button('Download run log').click();
  await until(() => /No Run log is kept in this browser\./.test(text()));

  // Reopened after a restart: the Run shows as interrupted, and Read list ticks the PPs it left; the plan carries the page's edit time.
  render(null, root); await flush();
  status = { ...status, status: 'interrupted', reason: 'Interrupted at PP558 -> PP1001, step update (the extension restarted).' };
  index[0] = { ...index[0]!, lastEditedAt: '2026-12-10T09:00:00.000Z' };
  render(h(PpRun, { enabled: true }), root);
  await until(() => /Interrupted at PP558/.test(text()));
  button('Read list').click();
  await until(() => /PP558 -> PP1001 · /.test(text()));
  const ticked = [...root.querySelectorAll('input[type=checkbox]')].filter((box: any) => box.checked).map((box: any) => box.getAttribute('aria-label'));
  assert.deepEqual(ticked, ['Run PP558 -> PP1001'], 'only the PP the Run left; PP30 was done');
  button('Run 1 PP').click(); await flush();
  ([...root.querySelectorAll('input[type=checkbox]')].find((box: any) => box.parentElement.textContent.includes('I checked this whole list')) as any).click(); await flush();
  button('Run 1 PP now').click();
  await until(() => sent.filter(item => item.type === 'RUN_PP_BATCH').length === 2);
  assert.equal(sent.filter(item => item.type === 'RUN_PP_BATCH')[1]!.plans![0]!.lastEditedAt, '2026-12-10T09:00:00.000Z');
});

// User request (15 Dec): the Run's helper tabs run in a maximized window, so Chrome never slows them down.
test('Run window: opened maximized and focused, and brought back maximized before each step', async () => {
  const globals = globalThis as any, previous = globals.chrome, calls: unknown[] = [];
  globals.chrome = { windows: {
    create: async (props: unknown) => { calls.push(['create', props]); return { id: 41 }; },
    update: async (id: number, props: unknown) => { calls.push(['update', id, props]); return {}; },
    remove: async (id: number) => { calls.push(['remove', id]); } },
    tabs: { query: async () => [{ url: 'about:blank' }] } };
  try {
    await PP_RUN_WINDOW.open(); await PP_RUN_WINDOW.front(); await PP_RUN_WINDOW.close();
  } finally { globals.chrome = previous; }
  assert.deepEqual(calls, [['create', { url: 'about:blank', focused: true, state: 'maximized' }], ['update', 41, { state: 'maximized', focused: true }], ['remove', 41]]);
});

// Live r15 (PP42): the row to remove has a blank name ("") and its catalogue id in name_option. It is planned by that id;
// a Magento row with neither is refused by name, never guessed.
test('Run plan (PP42): a row with a blank name is removed by its catalogue id; a row with no id is refused', () => {
  const withItem = (extra: Record<string, string>): PpListRecord => {
    const item = record('558', '700', '500', [['f1', '101'], ['f2', '104']]);
    const options = JSON.parse(item.options!) as { sub_options_items: { sub_options_items: Array<Record<string, string>> } };
    options.sub_options_items.sub_options_items.push({ record_id: '20', parent: 'f1', ...extra });
    return { ...item, options: JSON.stringify(options) };
  };
  const blank = ppBatchRows(page558, NEW, snap(withItem({ name: '', name_option: '1', initialize: 'true' })));
  assert.equal(blank.problem, '');
  assert.ok(blank.remove.some(row => row.magentoFace === 'Bolso Esquerdo' && row.catalogueId === '1'), JSON.stringify(blank.remove));
  const none = ppBatchRows(page558, NEW, snap(withItem({ name: '', name_option: '' })));
  assert.equal(none.problem, '1 Magento option(s) to remove have no catalogue id, so they cannot be identified: Bolso Esquerdo row 3. Check them by hand.');
  assert.deepEqual([none.keep, none.add, none.remove], [[], [], []]);
});

// User decision 2026-12-15: 10 PPs per Run, with a 15 s pause between two PPs to spread the load on the server.
test('Run of 10: all run; a 15 s pause before each PP after the first, shown in the panel and kept in the log; none after the last', async () => {
  const w = world();
  w.list.push(...EXTRA().slice(0, 4));
  const list = magento(w.list);
  const { last } = await run(w, TEN.map((code, at) => plan(list, code, String(1000 + at))));
  assert.equal(PP_RUN_PAUSE_MS, 15_000);
  assert.equal(last.status, 'done', last.reason);
  assert.deepEqual(last.rows.map(row => row.state), TEN.map(() => 'done'));
  assert.deepEqual(w.pauses.map(pause => pause.ms), Array(9).fill(15_000), '9 pauses for 10 PPs');
  assert.deepEqual(w.pauses.map(pause => pause.reason), TEN.slice(1).map(code => `Pausing 15 s before PP${code} to spare the server.`));
  assert.deepEqual(w.logs.at(-1)!.pps.map(pp => pp.pausedBeforeMs), [undefined, ...Array(9).fill(15_000)]);
});

test('Run: Stop pressed during the pause ends it at once; the PPs after it are not started', async () => {
  const w = world();
  w.deps.pause = async (ms, stopped) => {
    w.pauses.push({ ms, reason: ppBatchStatus().reason });
    stopPpBatch('run-1');
    assert.equal(stopped(), true, 'the pause sees the Stop');
    return 3_000;
  };
  const list = magento(w.list);
  const { last } = await run(w, [plan(list, '558', '1000'), plan(list, '30', '1001'), plan(list, '31', '1002')]);
  assert.equal(w.pauses.length, 1);
  assert.equal(last.reason, 'The Run stopped because you pressed Stop.');
  assert.deepEqual(last.rows.map(row => row.state), ['done', 'skipped', 'skipped']);
  assert.ok(!w.calls.some(call => call.startsWith('copy 30') || call.startsWith('review 30')), 'PP30 was not started');
  assert.equal(w.logs.at(-1)!.pps[1]!.pausedBeforeMs, 3_000, 'the cut pause is logged with its real length');
});

test('Run pause: measured on the clock, so slowed timers do not stretch it, and a stop ends it within a slice', async () => {
  const globals = globalThis as any, original = globals.setTimeout;
  // A hidden tab runs timers about once a second: 6 slices of 250 ms would take 6 s if they were counted.
  globals.setTimeout = (fn: () => void, ms?: number) => original(fn, Math.max(ms ?? 0, 1_000));
  let waited: number;
  try { waited = await ppRunPause(1_500, () => false); } finally { globals.setTimeout = original; }
  assert.ok(waited >= 1_500 && waited < 3_000, `waited ${waited} ms`);
  const began = Date.now();
  const cut = await ppRunPause(15_000, () => Date.now() - began > 100);
  assert.ok(cut < 1_000, `stopped after ${cut} ms`);
});
