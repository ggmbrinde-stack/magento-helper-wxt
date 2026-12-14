import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { loadPpCatalogIndexPage, loadPpMigrationDetail } from '../src/audit/ppCatalog';
import { PP_CATALOG_DATABASE, PP_CELL_PIPE } from '../src/shared/ppCatalog';
import { ppMigrationDefinition, ppMigrationNewTable } from '../src/dashboard/sections/ui/ppMigrationModel';

const pageId = '1dcb6705-ae1f-83c6-bfb1-81c13c9a7d19';
const block = (n: number): string => `22222222-2222-4222-8222-${String(n).padStart(12, '0')}`;
const rich = (value: string) => [{ plain_text: value }];
const text = (type: string, value: string, extra: Record<string, unknown> = {}) => ({ type, [type]: { rich_text: rich(value) }, ...extra });
const opens = (n: number) => ({ id: block(n), has_children: true });
const row = (...cells: string[]) => ({ type: 'table_row', table_row: { cells: cells.map(rich) } });
const NONE = 'Sem pendências técnicas: opções New confirmadas pelo responsável.';
let now = 1_900_000_000_000;

/** Page 558 as Notion lists it: the New and Old columns, then the history toggle that holds older New tables. */
function body(pending: unknown[] = [text('bulleted_list_item', NONE)]): Record<string, unknown[]> {
  return {
    [pageId]: [text('heading_2', 'Imagens'), text('heading_2', 'Descrição e notas do perfil'), { type: 'column_list', column_list: {}, ...opens(1) },
      text('toggle', 'Histórico de apresentação', opens(9))],
    [block(1)]: [{ type: 'column', column: {}, ...opens(2) }, { type: 'column', column: {}, ...opens(3) }],
    [block(2)]: [text('heading_2', 'New (proposta)'), text('callout', 'Para revisão. New corrigido.'), { type: 'table', table: {}, ...opens(4) },
      text('toggle', 'Pendências técnicas', opens(5))],
    [block(3)]: [text('heading_2', 'Old (original)')],
    [block(4)]: [row('Face / local', 'Opções propostas', 'Nota'), row('Bolso Esquerdo\nBolso Direito', 'Transfer - Até 126 cm2 - 1 Cor\nDTF - Até A6', 'Juntos.')],
    [block(5)]: pending,
  };
}

async function settle<T>(t: TestContext, promise: Promise<T>): Promise<T> {
  let done = false;
  void promise.then(() => { done = true; }, () => { done = true; });
  for (let i = 0; i < 500 && !done; i++) {
    t.mock.timers.tick(500);
    for (let j = 0; j < 24; j++) await Promise.resolve();
  }
  assert.ok(done, 'bounded read completed');
  return promise;
}

function notion(t: TestContext, blocks: Record<string, unknown[]>, config: { status?: number; token?: string | null } = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: now += 2_000_000 });
  const globals = globalThis as unknown as Record<string, unknown>;
  const previousChrome = globals.chrome;
  globals.chrome = { runtime: { id: 'fixture-only-extension' }, storage: { local: { get: async () => ({ notionToken: config.token === null ? '' : 'fixture-only-token' }) } } };
  t.after(() => { globals.chrome = previousChrome; });
  const calls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (input: unknown, init?: RequestInit) => {
    const url = String(input), method = init?.method ?? 'GET';
    calls.push(url);
    assert.ok(method === 'GET' || (method === 'POST' && url.endsWith(`/databases/${PP_CATALOG_DATABASE}/query`)), 'reads only');
    if (config.status) return Response.json({ code: 'fixture_error' }, { status: config.status });
    if (url.endsWith(`/databases/${PP_CATALOG_DATABASE}`)) return Response.json({ properties: { 'Código PP': { type: 'rich_text' }, PP: { type: 'title' } } });
    if (url.endsWith('/query')) return Response.json({ results: [{ id: pageId, properties: {
      PP: { type: 'title', title: rich('558 — AVENTAL') }, 'Código PP': { type: 'rich_text', rich_text: rich('558') },
      Estado: { type: 'select', select: { name: 'Validado' } },
      'Opções de personalização': { type: 'multi_select', multi_select: [{ name: 'Transfer — até 126 cm² — 1 cor' }, { name: 'DTF — até A6' }] },
    } }], has_more: false, next_cursor: null });
    const id = /\/blocks\/([^/]+)\/children/.exec(url)?.[1] ?? '';
    assert.ok(id in blocks, 'only the blocks of the New column are opened, never ' + id);
    return Response.json({ results: blocks[id], has_more: false, next_cursor: null });
  });
  return calls;
}

test('migration read: the New column lines, its table rows and Pendências técnicas; the history toggle is never opened', async t => {
  const calls = notion(t, body());
  const result = await settle(t, loadPpMigrationDetail(pageId));
  assert.equal(result.status, 'found');
  assert.deepEqual(result.newLines, ['New (proposta)', 'Para revisão. New corrigido.', 'Face / local | Opções propostas | Nota',
    'Bolso Esquerdo\nBolso Direito | Transfer - Até 126 cm2 - 1 Cor\nDTF - Até A6 | Juntos.']);
  assert.deepEqual(result.pendencias, [NONE]);
  assert.equal(result.partial, false);
  assert.equal(calls.length, 5, 'page, column list, New column, table, toggle');
  assert.ok(!calls.some(url => url.includes(block(9)) || url.includes(block(3))), 'neither the history toggle nor the Old column');
});

test('migration read: a "|" inside a table cell is escaped, so the row splits into its real cells and the option keeps its "|"', async t => {
  const blocks = body();
  const LASER = 'Laser CO2 (Madeira) - Até 50 cm2 (Aprox. 7x7cm - GARRAFAS | CANECAS | OUTROS)';
  blocks[block(4)] = [row('Face / local', 'Opções propostas', 'Nota'), row('1 Face', `Tampografia 1 Cor\n${LASER}`, 'sai: X (PORTA-CHAVES | USB); tamanho maior')];
  notion(t, blocks);
  const result = await settle(t, loadPpMigrationDetail(pageId));
  assert.equal(result.newLines![3], `1 Face | Tampografia 1 Cor\n${LASER.replaceAll('|', PP_CELL_PIPE)} | sai: X (PORTA-CHAVES ${PP_CELL_PIPE} USB); tamanho maior`);
  assert.deepEqual(ppMigrationNewTable(ppMigrationDefinition({ pageId, code: '115', name: 'PP115', reviewStatus: 'Validado' }, result.newLines!)),
    { rows: [{ face: '1 Face', options: ['Tampografia 1 Cor', LASER] }], problem: null });
});

test('migration read: a cell made of several rich-text parts is one text, never split into options', async t => {
  const blocks = body();
  blocks[block(4)] = [row('Face / local', 'Opções propostas', 'Nota'),
    { type: 'table_row', table_row: { cells: [rich('1 Face'), [...rich('Transfer - Até 126 cm2'), ...rich(' - 1 Cor'), ...rich('\nDTF - Até A6')], rich('')] } }];
  notion(t, blocks);
  const result = await settle(t, loadPpMigrationDetail(pageId));
  assert.equal(result.newLines![3], '1 Face | Transfer - Até 126 cm2 - 1 Cor\nDTF - Até A6 | ');
  assert.deepEqual(ppMigrationNewTable(ppMigrationDefinition({ pageId, code: '558', name: 'PP558', reviewStatus: 'Validado' }, result.newLines!)).rows,
    [{ face: '1 Face', options: ['Transfer - Até 126 cm2 - 1 Cor', 'DTF - Até A6'] }]);
});

test('migration read: an open Pendências point is kept as written', async t => {
  notion(t, body([text('bulleted_list_item', 'Bolso Direito: confirmar viabilidade')]));
  assert.deepEqual((await settle(t, loadPpMigrationDetail(pageId))).pendencias, ['Bolso Direito: confirmar viabilidade']);
});

test('migration read: a Pendências item with sub-items cannot be trusted', async t => {
  const blocks = body([text('bulleted_list_item', 'Ver abaixo', opens(6))]);
  notion(t, blocks);
  const result = await settle(t, loadPpMigrationDetail(pageId));
  assert.equal(result.pendencias, null);
});

test('migration read: a page without a New column says so; a bad id is refused without a request', async t => {
  notion(t, { [pageId]: [text('heading_2', 'Locais e personalização'), { type: 'table', table: {}, ...opens(4) }] });
  const plain = await settle(t, loadPpMigrationDetail(pageId));
  assert.deepEqual([plain.status, plain.newLines, plain.pendencias, plain.reason], ['found', null, null, 'The page has no New column.']);
  assert.equal((await loadPpMigrationDetail('not-a-page')).status, 'invalid');
});

test('migration read: no token is reported, not guessed', async t => {
  notion(t, body(), { token: null });
  assert.equal((await settle(t, loadPpMigrationDetail(pageId))).status, 'auth');
});

test('migration read: refused access', async t => {
  notion(t, body(), { status: 403 });
  assert.equal((await settle(t, loadPpMigrationDetail(pageId))).status, 'access');
});

test('catalogue index rows now carry the short option names', async t => {
  notion(t, {});
  const page = await settle(t, loadPpCatalogIndexPage());
  assert.deepEqual(page.rows[0]?.options, ['Transfer — até 126 cm² — 1 cor', 'DTF — até A6']);
});
