import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { h, options, render } from 'preact';
import type { CopyPpResponse, PpBatchPlan, PpListRecord, PpListResponse, SavePpFormResponse, ScanPpDraftResponse } from '../src/core/messages';
import type { PpCatalogIndexRow, PpMigrationDetail } from '../src/shared/ppCatalog';
import { ppListSnapshot } from '../src/entrypoints/background/ppList';
import { ppCopyBatchPlan } from '../src/entrypoints/background/ppCopyPlan';
import { PP_BATCH_CAP, ppBatchRows } from '../src/entrypoints/background/ppBatchPlan';
import { ppBatchSettled, ppBatchStatus, runPpBatch, stopPpBatch, type PpBatchDeps } from '../src/entrypoints/background/ppBatch';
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

interface World { list: PpListRecord[]; calls: string[]; deps: PpBatchDeps }
/** A copy as it is after the update: T1 and A6 on both faces, nothing else. */
const NEW_ITEMS: Array<[string, string]> = [['f1', '101'], ['f1', '103'], ['f2', '101'], ['f2', '103']];
const updated = (copy: PpListRecord, items = NEW_ITEMS): PpListRecord => record(copy.code!, copy.entityId, '0', items, copy.label, String(copy.fields.option_title));
/** Stub lanes that log every call. `over` replaces any of them for one test. */
function world(over: Partial<PpBatchDeps> = {}): World {
  const w: World = { list: sources(), calls: [], deps: undefined! };
  let next = 9000;
  w.deps = {
    list: async () => { w.calls.push('list'); return magento(w.list); },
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
    save: async (_id, entityId) => { w.calls.push(`save ${entityId}`); return { source: 'pp-save', requestId: '', entityId, status: 'saved', reason: 'Saved and read back.', keptOpen: false,
      snapshot: snap(updated(w.list.find(item => item.entityId === entityId)!)) } as SavePpFormResponse; },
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
  assert.deepEqual(w.calls, ['review 558', 'detail', 'list', 'copy 558->1000', 'open 9000', 'update 9000 +4 -2', 'save 9000',
    'review 30', 'detail', 'list', 'copy 30->1001', 'open 9001', 'update 9001 +4 -2', 'save 9001']);
  assert.equal(last.status, 'done');
  assert.equal(last.reason, 'Run finished: 2 done, 0 skipped, 0 with an error.');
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
  const six = ['558', '30', '31', '32', '33', '34'].map((code, at) => plan(list, code, String(1000 + at)));
  assert.equal(six.length, PP_BATCH_CAP + 1);
  const capped = await runPpBatch('run-2', six, true, undefined, ON, w.deps);
  assert.deepEqual([capped.status, capped.reason], ['refused', '6 PPs are ticked. One Run takes at most 5. Nothing was started.']);
  assert.equal((await runPpBatch('run-2', [one, { ...plan(list, '30', '1001'), copy: { ...plan(list, '30', '1001').copy, targetCode: '1000' } }], true, undefined, ON, w.deps)).status, 'refused');
  assert.equal((await runPpBatch('run-2', [{ ...one, add: [{ face: 'x' }] }], true, undefined, ON, w.deps)).status, 'refused', 'a malformed plan');
  assert.deepEqual(w.calls, [], 'nothing was read or written');
  // A Run that is going blocks a second one.
  let release!: () => void;
  const slow = world({ review: async code => { await new Promise<void>(resolve => { release = resolve; }); return { status: 'found', pageId: pageId(code), reviewStatus: 'Validado', reason: '' }; } });
  assert.equal((await runPpBatch('run-3', [one], true, undefined, ON, slow.deps)).status, 'running');
  assert.equal((await runPpBatch('run-4', [one], true, undefined, ON, w.deps)).status, 'refused');
  release(); await ppBatchSettled();
});

test('Run: a PP whose fresh check fails is skipped (nothing written) and the Run goes on', async () => {
  const w = world({ review: async code => ({ status: 'found', pageId: pageId(code), reviewStatus: code === '558' ? 'A rever' : 'Validado', reason: '' }) });
  const list = magento(w.list);
  const { last } = await run(w, [plan(list, '558', '1000'), plan(list, '30', '1001')]);
  assert.equal(last.status, 'done');
  assert.deepEqual(last.rows.map(row => [row.state, row.detail, row.left]), [
    ['skipped', 'The Notion page of PP558 is no longer Validado (it is A rever).', 'Nothing was changed for this PP.'],
    ['done', 'Saved and read back.', 'PP1001 is record 9000 with the New options.']]);
  assert.ok(!w.calls.includes('copy 558->1000'), 'the skipped PP was never copied');
  assert.equal(last.reason, 'Run finished: 1 done, 1 skipped, 0 with an error.');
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
    step: 'save', detail: /not exactly the planned options/, left: /not proven to be the New table/, discarded: false },
];
for (const c of STOPS) {
  test(`Run stops on ${c.name}; it says the step and what is left, and the PPs after are untouched`, async () => {
    const w = world(); c.over(w);
    const list = magento(w.list);
    const { last } = await run(w, [plan(list, '558', '1000'), plan(list, '30', '1001'), plan(list, '31', '1002')]);
    assert.equal(last.status, 'stopped');
    assert.equal(last.reason, `The Run stopped because PP558 failed at the ${c.step} step.`);
    const [a, b, d] = last.rows;
    assert.deepEqual([a!.state, a!.step], ['error', c.step]);
    assert.match(a!.detail, c.detail); assert.match(a!.left, c.left);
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
  assert.deepEqual(w.calls, [], 'nothing was read or written for them');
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
  assert.deepEqual(w.calls, ['review 558', 'detail', 'list', 'open 9500', 'update 9500 +4 -2', 'save 9500'], 'no copy runs');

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
  assert.ok(!w.calls.includes('list'));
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
  release(); await ppBatchSettled();
  assert.equal(ppRunBusy('apply-2'), '', 'the lock ends with the Run');
});

// The card: one list, one Run button, a confirmation that names the new codes, then the progress and the summary.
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
  const sent: Array<{ type: string; plans?: PpBatchPlan[]; confirm?: boolean }> = [];
  let status = { source: 'pp-batch', requestId: '', status: 'none', reason: '', rows: [] as unknown[] };
  globals.chrome = { runtime: { sendMessage: async (message: { type: string; pageId?: string; requestId?: string; plans?: PpBatchPlan[] }) => {
    sent.push(message);
    if (message.type === 'READ_PP_BATCH') return status;
    if (message.type === 'FETCH_PP_CATALOG_INDEX_PAGE') return { status: 'page', rows: index, hasMore: false, nextCursor: null, checkedAt: '2026-12-10T10:00:00.000Z', reason: 'ok' };
    if (message.type === 'READ_PP_LIST') return magento([...sources(), copied], ['AS>PP1005_AVENTAL (PP31)']);
    if (message.type === 'FETCH_PP_MIGRATION_DETAIL') return { status: 'found', pageId: message.pageId, checkedAt: '', reason: '', newLines: NEW, pendencias: [NONE], partial: false };
    if (message.type === 'RUN_PP_BATCH') {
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
  const confirm = [...root.querySelectorAll('input[type=checkbox]')].find((box: any) => box.parentElement.textContent.includes('I checked this whole list')) as any;
  confirm.click(); await flush();
  button('Run 3 PPs now').click();
  await until(() => /Result/.test(text()));
  const runs = sent.filter(item => item.type === 'RUN_PP_BATCH');
  assert.equal(runs.length, 1, 'one confirmation, one Run');
  assert.equal(runs[0]!.confirm, true);
  assert.deepEqual(runs[0]!.plans!.map(item => [item.copy.sourceCode, item.copy.targetCode, item.copied?.recordId]), [['30', '1000', undefined], ['31', '1005', '9600'], ['558', '1001', undefined]]);
  assert.match(text(), /PP30 -> PP1000: Done/);
  assert.match(text(), /PP558 -> PP1001: Error\. Not every row could be added\.Left in Magento: PP1001 exists \(record 9001\) with the old options\./);
});
