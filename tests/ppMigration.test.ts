import test from 'node:test';
import assert from 'node:assert/strict';
import { h, options, render } from 'preact';
import type { PpListRecord } from '../src/core/messages';
import type { PpCatalogIndexRow, PpMigrationDetail } from '../src/shared/ppCatalog';
import { ppListSnapshot } from '../src/entrypoints/background/ppList';
import { PpMigration } from '../src/dashboard/sections/ui/PpMigration';
import {
  PP_MIGRATION_CODE_START, PP_MIGRATION_PAGE_CAP, ppMigrationDefinition, ppMigrationSendRows, ppSendBlock, ppMigrationDiff, ppMigrationList, ppMigrationNewTable, ppNoCodeReason, ppPendencias, ppSuggestCodes,
} from '../src/dashboard/sections/ui/ppMigrationModel';

const NONE = 'Sem pendências técnicas: opções New confirmadas pelo responsável.';
const T1 = 'Transfer - Até 126 cm2 - 1 Cor (aprox. 11,2x11,2cm - MOCHILA)';
const T2 = 'Transfer - Até 126 cm2 - 2 Cores (aprox. 11,2x11,2cm - MOCHILA)';
const A6 = 'DTF - Até A6 (10,5x14,8 cm)';
const A7 = 'DTF - Até A7 (7,4x10,5cm - BOLSO | MANGA | ESTOJOS)';
const catalogue = [{ id: '101', label: T1 }, { id: '102', label: T2 }, { id: '103', label: A6 }, { id: '104', label: A7 }];
/** The New column of page 558 as the background reader returns it (cells joined with " | ", two lines in a cell kept as a line break). */
const newColumn = (pockets = `Bolso Esquerdo\nBolso Direito | ${T1}\n${A6} | Os dois bolsos ficam juntos.`): string[] => [
  'New (proposta)', 'Para revisão. New corrigido com as revisões do responsável.', 'Face / local | Opções propostas | Nota', pockets];
const id = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const page = (n: number, code: string, reviewStatus = 'Validado'): PpCatalogIndexRow =>
  ({ pageId: id(n), code, name: `${code} — AVENTAL`, reviewStatus, options: ['Transfer — até 126 cm² — 1 cor'] });
const detail = (n: number, extra: Partial<PpMigrationDetail> = {}): PpMigrationDetail =>
  ({ status: 'found', pageId: id(n), checkedAt: '2026-12-09T10:00:00.000Z', reason: 'New column read.', newLines: newColumn(), pendencias: [NONE], partial: false, ...extra });
/** A Magento list record with two pocket faces: the left one has Transfer 2 colours, the right one DTF A7. */
const record = (code: string, entityId: string, items: Array<[string, string]> = [['f1', '102'], ['f2', '104']]): PpListRecord => ({
  entityId, label: `AS>PP${code.padStart(4, '0')}_AVENTAL`, code, fields: { option_title: 'AVENTAL', attribute_set_id: '500' },
  options: JSON.stringify({
    sub_options: { sub_options: [{ record_id: '1', key_id: 'f1', name: 'Bolso Esquerdo' }, { record_id: '2', key_id: 'f2', name: 'Bolso Direito' }] },
    sub_options_items: { sub_options_items: items.map(([parent, option], at) => ({ record_id: String(10 + at), parent, name_option: option })) },
  }),
});
const snapshot = (item: PpListRecord) => ppListSnapshot(item, catalogue, 1_800_000_000_000);

test('pendências: only the "Sem pendências técnicas" line means none; open points are listed; empty or unread is unknown', () => {
  assert.deepEqual(ppPendencias([NONE]), { state: 'none', open: [] });
  assert.deepEqual(ppPendencias(['sem pendencias tecnicas.']), { state: 'none', open: [] }, 'accents and case do not matter');
  assert.deepEqual(ppPendencias(['Bolso Direito: DTF A7 registado no Excel; confirmar viabilidade']),
    { state: 'open', open: ['Bolso Direito: DTF A7 registado no Excel; confirmar viabilidade'] });
  assert.deepEqual(ppPendencias(['Sem pendências técnicas.', 'Confirmar A4']), { state: 'open', open: ['Confirmar A4'] }, 'a real point next to the bare none line still counts');
  assert.deepEqual(ppPendencias([NONE, 'Confirmar A4']), { state: 'open', open: ['Confirmar A4'] }, 'the standard none line next to a point: the point is open');
  assert.equal(ppPendencias([NONE, 'Sem pendências técnicas.']).state, 'none');
  assert.equal(ppPendencias(['SEM PENDENCIAS TECNICAS:  opcoes new confirmadas pelo responsavel']).state, 'none', 'case, accents, spaces and the full stop do not matter');
  // The Reviewer's probes: an unknown explanation after the colon is checked by hand, never ready.
  for (const probe of ['Sem pendências técnicas: confirmar cor com o cliente', 'Sem pendências técnicas: a confirmar', 'Sem pendências técnicas: pendente de validação',
    'Sem pendências técnicas: não confirmado', 'Sem pendências técnicas: ?', 'Sem pendências técnicas: TODO verificar laser', 'Sem pendências técnicas: aguarda foto',
    'Sem pendências técnicas: opções New confirmadas pelo responsável, só o bordado', 'Sem pendências técnicas por agora']) {
    assert.deepEqual(ppPendencias([probe]), { state: 'unclear', open: [probe] }, probe);
  }
  assert.equal(ppPendencias(['Sem pendências técnicas']).state, 'none', 'the bare phrase');
  assert.equal(ppPendencias(['Sem pendências técnicas:']).state, 'none');
  assert.equal(ppPendencias(['Sem pendências técnicas, exceto confirmar A4']).state, 'open', 'an exception is an open point');
  assert.equal(ppPendencias(['Sem pendências técnicas: exceto o Bolso Direito.']).state, 'open', 'an exception after the colon too');
  assert.equal(ppPendencias(['Sem pendências técnicas: mas falta a cor do bordado']).state, 'open');
  assert.equal(ppPendencias(['Sem pendências técnicas: opções New confirmadas, sem mais notas.']).state, 'unclear', 'not the known sentence, and "mais" is not "mas"');
  assert.equal(ppPendencias([]).state, 'unknown');
  assert.equal(ppPendencias(null).state, 'unknown');
});

test('New table: rows per face from the New column, option labels with their own pipes kept whole, problems named', () => {
  const definition = ppMigrationDefinition(page(1, '558'), newColumn());
  assert.deepEqual(ppMigrationNewTable(definition), { rows: [
    { face: 'Bolso Esquerdo', options: [T1, A6] }, { face: 'Bolso Direito', options: [T1, A6] }], problem: null });
  const piped = ppMigrationNewTable(ppMigrationDefinition(page(1, '558'), newColumn(`Bolso Direito | ${A7} | DTF A7 mantido.`)));
  assert.deepEqual(piped.rows, [{ face: 'Bolso Direito', options: [A7] }], 'the Nota column is cut at the last pipe only');
  assert.match(ppMigrationNewTable(null).problem ?? '', /no New column/);
  assert.match(ppMigrationNewTable(ppMigrationDefinition(page(1, '558'), ['New (proposta)', 'Só texto'])).problem ?? '', /no "Face \/ local" table/);
  assert.match(ppMigrationNewTable(ppMigrationDefinition(page(1, '558'), newColumn().slice(0, 3))).problem ?? '', /no rows/);
  assert.match(ppMigrationNewTable(ppMigrationDefinition(page(1, '558'), newColumn('Bolso Direito |  | Por decidir'))).problem ?? '', /No options for Bolso Direito/);
});

test('code suggester: lowest free code from the start, in old-code order, never a used or protected code, null when none is left', () => {
  const used = ['1000', '0001002', '1001'];
  const codes = ppSuggestCodes(['558', '29'], used);
  assert.deepEqual([...codes], [['29', '1003'], ['558', '1004']]);
  assert.deepEqual([...ppSuggestCodes(['29', '558'], [...used].reverse())], [...codes], 'the same inputs in another order give the same codes');
  assert.deepEqual([...ppSuggestCodes(['5', '6', '7'], [], 428)], [['5', '428'], ['6', '430'], ['7', '431']], 'PP429 is never offered');
  assert.deepEqual([...ppSuggestCodes(['5', '5'], [])], [['5', String(PP_MIGRATION_CODE_START)]], 'one code per old code');
  assert.deepEqual([...ppSuggestCodes(['5', '6'], ['9999'], 9998)], [['5', '9998'], ['6', null]]);
  assert.deepEqual([...ppSuggestCodes(['5'], [], 1000, code => code === '1000')], [['5', '1001']], 'a code the copy match calls taken is skipped');
});

test('diff: the New table against the record: added, removed and the same per face, labels from the catalogue', () => {
  const definition = ppMigrationDefinition(page(1, '558'), newColumn());
  const diff = ppMigrationDiff(definition, snapshot(record('558', '700', [['f1', '102'], ['f1', '103'], ['f2', '104']])));
  assert.ok(diff);
  assert.deepEqual({ added: diff.added, removed: diff.removed, same: diff.same, review: diff.review }, { added: 3, removed: 2, same: 1, review: 0 });
  assert.deepEqual(diff.faces.map(face => [face.face, face.added, face.removed, face.same]), [
    ['Bolso Esquerdo', [T1], [T2], [A6]],
    ['Bolso Direito', [T1, A6], [A7], []],
  ]);
  const same = ppMigrationDiff(definition, snapshot(record('558', '700', [['f1', '101'], ['f1', '103'], ['f2', '101'], ['f2', '103']])));
  assert.deepEqual(same && [same.added, same.removed, same.same], [0, 0, 4]);
  const elsewhere = ppMigrationDiff(ppMigrationDefinition(page(1, '558'), newColumn(`Frente | ${T1} | x`)), snapshot(record('558', '700')));
  assert.deepEqual(elsewhere && [elsewhere.review, elsewhere.removed], [1, 2], 'a face Magento does not have is to review, and nothing on it is guessed');
});

test('migration list: ready filter, reasons, Magento match, codes only for copyable ready rows, counts', () => {
  const index = [page(1, '558'), page(2, '29'), page(3, '30'), page(4, '31'), page(5, '32'), page(6, '32'), page(7, '33', 'A rever'), page(8, '34'), page(9, '429')];
  const details = new Map([
    [id(1), detail(1)], [id(2), detail(2)],
    [id(3), detail(3, { pendencias: ['Confirmar A4'] })],
    [id(4), detail(4, { pendencias: null })],
    [id(5), detail(5)], [id(6), detail(6)],
    [id(8), detail(8, { status: 'network', reason: 'The Notion page read failed. Retry explicitly.', newLines: null, pendencias: null })],
    [id(9), detail(9)],
  ]);
  const magento = { records: [record('558', '700'), record('1000', '701'), record('30', '702')], setCodes: ['1001'] };
  const list = ppMigrationList({ index, details, magento, snapshot });
  assert.equal(list.validado, 8, 'A rever pages are left out');
  assert.equal(list.ready, 3);
  const row = (code: string) => list.rows.filter(item => item.code === code);
  assert.deepEqual(list.rows.map(item => item.code), ['29', '30', '31', '32', '32', '34', '429', '558'], 'old-code order');
  assert.deepEqual([row('558')[0]!.state, row('558')[0]!.magento.status, row('558')[0]!.suggested], ['ready', 'one', '1002'], 'skips the record code 1000 and the set code 1001');
  assert.ok(row('558')[0]!.diff, 'compared with its record');
  assert.deepEqual([row('29')[0]!.state, row('29')[0]!.magento.status, row('29')[0]!.suggested], ['ready', 'none', null]);
  assert.equal(ppNoCodeReason(row('29')[0]!, true), 'No code (needs 1 record)');
  assert.deepEqual([row('30')[0]!.state, row('30')[0]!.pending], ['open', ['Confirmar A4']]);
  assert.deepEqual([row('31')[0]!.state, row('31')[0]!.reason], ['check', 'Pendências unreadable']);
  assert.ok(row('32').every(item => item.state === 'check' && item.reason === 'Code on two pages'));
  assert.equal(row('34')[0]!.state, 'check');
  assert.deepEqual([row('429')[0]!.state, row('429')[0]!.magento.status, row('429')[0]!.suggested], ['ready', 'protected', null]);
  assert.deepEqual(list.notReady, [
    { reason: 'Open points', count: 1 }, { reason: 'Pendências unreadable', count: 1 },
    { reason: 'Code on two pages', count: 2 }, { reason: 'Read failed', count: 1 }]);
  assert.deepEqual(row('34')[0]!.pending, ['The Notion page read failed. Retry explicitly.'], 'the full error stays available');
  const guarded = ppMigrationList({ index: [page(1, '558'), page(2, '30')], details: new Map([[id(1), detail(1)], [id(2), detail(2)]]),
    magento: { records: [{ ...record('558', '700'), fields: { option_title: 'Cópia do PP601', attribute_set_id: '500' } }, record('30', '702'), record('30', '703')], setCodes: [] }, snapshot });
  assert.deepEqual(guarded.rows.map(item => [item.code, item.magento.status, item.suggested]), [['30', 'duplicate', null], ['558', 'protected', null]],
    'the copy match: a record whose title names PP601 is protected, two records are a duplicate');
  const capped = ppMigrationList({ index: [page(1, '558'), page(2, '29')], details: new Map([[id(1), detail(1)]]), magento, snapshot, unread: new Set([id(2)]) });
  assert.equal(capped.rows[0]!.reason, 'Over page limit');
  const unclear = ppMigrationList({ index: [page(1, '558')], details: new Map([[id(1), detail(1, { pendencias: ['Sem pendências técnicas: aguarda foto'] })]]), magento, snapshot });
  assert.deepEqual([unclear.rows[0]!.state, unclear.rows[0]!.reason, unclear.rows[0]!.pending, unclear.rows[0]!.suggested],
    ['check', 'Unclear Pendências line', ['Sem pendências técnicas: aguarda foto'], null], 'checked by hand with the line shown, no code');
  const offline = ppMigrationList({ index, details, magento: null, snapshot });
  assert.ok(offline.rows.every(item => item.suggested === null && item.magento.status === 'unread' && !item.diff));
  assert.equal(ppNoCodeReason(offline.rows.find(item => item.code === '558')!, false), 'No code (Magento not read)');
  const broken = ppMigrationList({ index: [page(1, '558')], details: new Map([[id(1), detail(1, { newLines: ['New (proposta)'] })]]), magento, snapshot });
  assert.deepEqual([broken.rows[0]!.state, broken.rows[0]!.newProblem, broken.rows[0]!.diff], ['ready', 'The New column has no "Face / local" table.', null], 'a table it cannot parse is said, not guessed');
});

async function card(t: { after: (fn: () => void) => void }, answer: (message: { type: string; pageId?: string }) => unknown,
  onSend?: (rows: Array<{ sourceCode: string; targetCode: string; title: string }>) => void) {
  // @ts-expect-error - untyped transitive dependency
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<!doctype html><body><div id="root"></div></body>', { url: 'https://fixture.test/dashboard.html' });
  const globals = globalThis as Record<string, unknown>, saved: Record<string, unknown> = {};
  const keys = ['window', 'document', 'Event', 'HTMLElement', 'Node'];
  for (const key of [...keys, 'chrome']) saved[key] = globals[key];
  for (const key of keys) globals[key] = dom.window[key];
  const sent: string[] = [];
  globals.chrome = { runtime: { sendMessage: async (message: { type: string }) => { sent.push(message.type); return answer(message); } } };
  const root = dom.window.document.getElementById('root');
  const raf = options.requestAnimationFrame;
  options.requestAnimationFrame = (callback: () => void) => { setTimeout(callback, 0); };
  t.after(() => { render(null, root); options.requestAnimationFrame = raf; for (const key of Object.keys(saved)) globals[key] = saved[key]; dom.window.close(); });
  const flush = async (n = 10) => { for (let i = 0; i < n; i++) await new Promise(resolve => setTimeout(resolve, 0)); };
  const until = async (done: () => boolean) => { const end = Date.now() + 2000; while (!done() && Date.now() < end) await flush(1); assert.ok(done(), 'condition not reached in time'); };
  const redraw = async (sendNote = '') => { render(h(PpMigration, { onSend, sendNote }), root); await flush(); };
  await redraw();
  const button = (name: string) => [...root.querySelectorAll('button')].find((item: any) => item.textContent.startsWith(name)) as any;
  return { root, sent, until, button, redraw, text: () => root.textContent as string };
}

const indexPage = (rows: PpCatalogIndexRow[]) => ({ status: 'page', rows, hasMore: false, nextCursor: null, checkedAt: '2026-12-09T10:00:00.000Z', reason: 'ok' });
const magentoList = (records: PpListRecord[]) => ({ source: 'magento-options-list', status: 'ok', host: 'bestofgifts.pt', readAt: 1_800_000_000_000,
  totalRecords: records.length, records, skipped: 0, reason: 'ok', catalogue: { status: 'ok', reason: 'ok', entityId: '700', entries: catalogue, setCodes: ['1000'] } });

test('migration card: empty until clicked, then the counts, read times, ready rows with codes and the differences; nothing is written', async t => {
  const ui = await card(t, message => message.type === 'FETCH_PP_CATALOG_INDEX_PAGE' ? indexPage([page(1, '558'), page(2, '30'), page(3, '31', 'A rever')])
    : message.type === 'READ_PP_LIST' ? magentoList([record('558', '700'), record('30', '702')])
    : message.type === 'FETCH_PP_MIGRATION_DETAIL' ? detail(message.pageId === id(1) ? 1 : 2, message.pageId === id(1) ? {} : { pendencias: ['Confirmar A4'] })
    : assert.fail('unexpected ' + message.type));
  assert.equal(ui.sent.length, 0, 'nothing is read before the click');
  assert.match(ui.text(), /Read-only/);
  ui.button('Read list').click();
  await ui.until(() => /2 Validado/.test(ui.text()));
  assert.deepEqual(ui.sent, ['FETCH_PP_CATALOG_INDEX_PAGE', 'READ_PP_LIST', 'FETCH_PP_MIGRATION_DETAIL', 'FETCH_PP_MIGRATION_DETAIL'], 'only reads, one Validado page at a time');
  assert.match(ui.text(), /2 Validado · 1 ready · 1 not ready/);
  assert.match(ui.root.querySelector('details')!.textContent, /Open points: 1/, 'the reasons are folded under the counts');
  assert.equal(ui.root.querySelectorAll('.db-warn').length, 0, 'nothing is wrong, so no warning');
  assert.match(ui.text(), /Notion read at .* · Magento read at .*\(bestofgifts\.pt\)/);
  const rows = [...ui.root.querySelectorAll('tbody tr')].map((row: any) => row.textContent as string);
  assert.equal(rows.length, 2);
  assert.match(rows[0]!, /PP30.*Open points1 open point.*Confirmar A4.*Record 702/);
  assert.match(rows[1]!, /PP558.*Ready.*Record 7001001\+4 -2 =0/, 'code 1000 is held by an attribute set');
  assert.ok(ui.root.querySelectorAll('tbody tr')[0].querySelector('details li'), 'the open point is folded in its row');
  assert.ok(ui.button('Read again'));
});

test('migration card: at most 200 page reads per run, the lowest codes first; capped attribute set names are said', async t => {
  const index = Array.from({ length: PP_MIGRATION_PAGE_CAP + 2 }, (_, at) => page(at + 1, String(at + 2)));
  const ui = await card(t, message => message.type === 'FETCH_PP_CATALOG_INDEX_PAGE'
    ? { ...indexPage(index.slice((message as { cursor?: string }).cursor ? 100 * Number((message as { cursor?: string }).cursor) : 0).slice(0, 100)),
      hasMore: !(message as { cursor?: string }).cursor || Number((message as { cursor?: string }).cursor) < 2,
      nextCursor: (message as { cursor?: string }).cursor ? String(Number((message as { cursor?: string }).cursor) + 1) : '1' }
    : message.type === 'READ_PP_LIST' ? { ...magentoList(index.map((_, at) => record(String(at + 2), String(5000 + at)))), catalogue: { ...magentoList([]).catalogue, setCodesCapped: true } }
    : detail(Number(message.pageId!.slice(-12))));
  ui.button('Read list').click();
  await ui.until(() => /202 Validado/.test(ui.text()));
  assert.equal(ui.sent.filter(type => type === 'FETCH_PP_MIGRATION_DETAIL').length, PP_MIGRATION_PAGE_CAP);
  assert.match(ui.text(), /2 page\(s\) not read \(limit 200 per run\)\./);
  assert.match(ui.text(), /Over page limit: 2/);
  assert.match(ui.text(), /PP203.*Check by hand.*Over page limit/, 'the highest codes are the ones left out');
  assert.match(ui.text(), /Only 5000 attribute sets read; Copy re-checks the set name\./);
});

test('migration card: a page with no single Magento record is not opened, and an unchanged page comes from the session cache', async t => {
  const edited = (row: PpCatalogIndexRow, at: string): PpCatalogIndexRow => ({ ...row, lastEditedAt: at });
  let at558 = '2026-12-10T09:00:00.000Z';
  const ui = await card(t, message => message.type === 'FETCH_PP_CATALOG_INDEX_PAGE'
    ? indexPage([edited(page(1, '558'), at558), edited(page(2, '29'), at558), edited(page(3, '30'), at558), edited(page(9, '429'), at558)])
    : message.type === 'READ_PP_LIST' ? magentoList([record('558', '700'), record('30', '702'), record('30', '703'), record('429', '429')])
    : detail(Number(message.pageId!.slice(-12))));
  const store: Record<string, unknown> = {};
  (globalThis as any).chrome.storage = { session: { get: async (key: string) => (key in store ? { [key]: store[key] } : {}), set: async (value: Record<string, unknown>) => { Object.assign(store, value); } } };
  ui.button('Read list').click();
  await ui.until(() => /4 Validado/.test(ui.text()));
  assert.deepEqual(ui.sent, ['FETCH_PP_CATALOG_INDEX_PAGE', 'READ_PP_LIST', 'FETCH_PP_MIGRATION_DETAIL'], 'only PP558 is opened: 29 has no record, 30 has two, 429 is protected');
  assert.match(ui.text(), /Not read: Not in Magento: 1/);
  assert.match(ui.text(), /1 page\(s\) read, 0 unchanged/);
  ui.sent.length = 0;
  ui.button('Read again').click();
  await ui.until(() => /0 page\(s\) read, 1 unchanged/.test(ui.text()));
  assert.deepEqual(ui.sent, ['FETCH_PP_CATALOG_INDEX_PAGE', 'READ_PP_LIST'], 'the unchanged page is not read again');
  at558 = '2026-12-10T10:00:00.000Z';
  ui.sent.length = 0;
  ui.button('Read again').click();
  await ui.until(() => /1 page\(s\) read, 0 unchanged/.test(ui.text()));
  assert.deepEqual(ui.sent, ['FETCH_PP_CATALOG_INDEX_PAGE', 'READ_PP_LIST', 'FETCH_PP_MIGRATION_DETAIL'], 'an edited page is read again');
});

test('migration send: only ready rows with one record and a code can be picked; the rest say why', () => {
  const index = [page(1, '558'), page(2, '29'), page(3, '30'), page(9, '429')];
  const details = new Map([[id(1), detail(1)], [id(2), detail(2)], [id(3), detail(3, { pendencias: ['Confirmar A4'] })], [id(9), detail(9)]]);
  const list = ppMigrationList({ index, details, magento: { records: [record('558', '700')], setCodes: [] }, snapshot });
  assert.deepEqual(list.rows.map(row => [row.code, ppSendBlock(row)]), [['29', 'Needs 1 record'], ['30', 'Not ready'], ['429', 'Protected'], ['558', '']]);
  assert.deepEqual(ppMigrationSendRows(list.rows, new Set([id(1), id(2), id(3), id(9)])), [{ sourceCode: '558', targetCode: '1000', title: 'AVENTAL' }],
    'only the allowed row, with its suggested code and the v2 title without its code');
  const offline = ppMigrationList({ index, details, magento: null, snapshot });
  assert.equal(ppSendBlock(offline.rows.find(row => row.code === '558')!), 'Needs 1 record', 'no Magento read, nothing to send');
});

test('migration card: tick allowed rows and send them; nothing goes to the background', async t => {
  const sent: Array<Array<{ sourceCode: string; targetCode: string; title: string }>> = [];
  const ui = await card(t, message => message.type === 'FETCH_PP_CATALOG_INDEX_PAGE' ? indexPage([page(1, '558'), page(2, '30')])
    : message.type === 'READ_PP_LIST' ? magentoList([record('558', '700')])
    : detail(message.pageId === id(1) ? 1 : 2, message.pageId === id(1) ? {} : { pendencias: ['Confirmar A4'] }), rows => sent.push(rows));
  ui.button('Read list').click();
  await ui.until(() => /2 Validado/.test(ui.text()));
  const boxes = [...ui.root.querySelectorAll('tbody input[type="checkbox"]')] as any[];
  assert.deepEqual(boxes.map(box => box.getAttribute('aria-label')), ['Send PP558'], 'only the allowed row has a tick');
  assert.match(ui.root.querySelectorAll('tbody tr')[0].textContent, /^Not ready/);
  assert.equal(ui.button('Send 0 to Copy').disabled, true);
  boxes[0].click(); await ui.until(() => !!ui.button('Send 1 to Copy'));
  const before = ui.sent.length;
  ui.button('Send 1 to Copy').click(); await ui.until(() => sent.length === 1);
  assert.deepEqual(sent[0], [{ sourceCode: '558', targetCode: '1001', title: 'AVENTAL' }]);
  assert.equal(ui.sent.length, before, 'sending is local: no message to the background');
  assert.doesNotMatch(ui.text(), /Sent/, 'nothing is said until the copy card has the rows');
  await ui.redraw('Sent to Copy PPs: 1 added.');
  assert.match(ui.text(), /Sent to Copy PPs: 1 added\./);
  assert.ok(ui.button('Send 0 to Copy'), 'the ticks clear after sending');
});

test('migration card: Notion not connected, Magento asleep and no Validado page each say so', async t => {
  const auth = await card(t, () => ({ status: 'auth', rows: [], hasMore: false, nextCursor: null, checkedAt: '2026-12-09T10:00:00.000Z', reason: 'Configure the existing Notion integration in Settings.' }));
  auth.button('Read list').click();
  await auth.until(() => /Configure the existing Notion integration/.test(auth.text()));
  assert.deepEqual(auth.sent, ['FETCH_PP_CATALOG_INDEX_PAGE'], 'stops before Magento and the pages');
  render(null, auth.root);

  const asleep = await card(t, message => message.type === 'FETCH_PP_CATALOG_INDEX_PAGE' ? indexPage([page(1, '558')])
    : message.type === 'READ_PP_LIST' ? { source: 'magento-options-list', status: 'no-admin-tab', reason: 'Your Magento tab is asleep or still loading. Click it (refresh if needed), then retry.' }
    : detail(1));
  asleep.button('Read list').click();
  await asleep.until(() => /1 Validado/.test(asleep.text()));
  assert.match(asleep.text(), /Magento not read: Your Magento tab is asleep/);
  assert.match(asleep.text(), /No code \(Magento not read\)/);
  render(null, asleep.root);

  const empty = await card(t, () => indexPage([page(1, '558', 'A rever')]));
  empty.button('Read list').click();
  await empty.until(() => /No Validado pages\./.test(empty.text()));
});

// r3: a PP already copied (S1), labels not read (N1), codes that are not digits sort last (N2).
test('migration list (S1): a PP already copied shows where to, with no code and no tick', () => {
  const copy: PpListRecord = { ...record('1000', '900'), label: 'AS>PP1000_AVENTAL (PP558)' };
  const list = ppMigrationList({ index: [page(1, '558'), page(2, '559')], details: new Map([[id(1), detail(1)], [id(2), detail(2)]]),
    magento: { records: [record('558', '700'), record('559', '701'), copy], setCodes: [] }, snapshot });
  const [a, b] = list.rows;
  assert.deepEqual([a!.code, a!.copiedTo, a!.suggested, ppSendBlock(a!), ppNoCodeReason(a!, true)], ['558', ['1000'], null, 'Already copied -> 1000', 'Already copied -> 1000']);
  assert.deepEqual([b!.code, b!.copiedTo, b!.suggested, ppSendBlock(b!)], ['559', [], '1001', ''], 'the next PP still gets the next free code');
  assert.deepEqual(ppMigrationSendRows(list.rows, new Set([id(1), id(2)])).map(row => row.sourceCode), ['559']);
});

test('migration list (gap 3): a set a stopped copy left blocks that PP with its new code, and no code is suggested', () => {
  const list = ppMigrationList({ index: [page(1, '558'), page(2, '559')], details: new Map([[id(1), detail(1)], [id(2), detail(2)]]),
    magento: { records: [record('558', '700'), record('559', '701')], setCodes: ['990'], copySets: ['AS>PP0990_TESTE BOG (PP558)'] }, snapshot });
  const [a, b] = list.rows;
  assert.deepEqual([a!.unfinished, a!.suggested, ppSendBlock(a!), ppNoCodeReason(a!, true)], [['990'], null, 'Unfinished copy -> 990', 'Unfinished copy -> 990']);
  assert.deepEqual([b!.unfinished, ppSendBlock(b!)], [[], '']);
  assert.notEqual(b!.suggested, '990', 'the leftover set code is taken');
  assert.deepEqual(ppMigrationSendRows(list.rows, new Set([id(1), id(2)])).map(row => row.sourceCode), ['559']);
});

test('migration list (N1, N2): no comparison without the labels; codes that are not digits sort last', () => {
  const index = [page(1, '558'), page(2, ''), page(3, '30')];
  const details = new Map([[id(1), detail(1)], [id(2), detail(2)], [id(3), detail(3)]]);
  const unread = ppMigrationList({ index, details, magento: { records: [record('558', '700')], setCodes: [], labels: false }, snapshot });
  assert.equal(unread.rows.find(row => row.code === '558')!.diff, null);
  const read = ppMigrationList({ index, details, magento: { records: [record('558', '700')], setCodes: [] }, snapshot });
  assert.ok(read.rows.find(row => row.code === '558')!.diff);
  assert.deepEqual(read.rows.map(row => row.code), ['30', '558', '']);
});
