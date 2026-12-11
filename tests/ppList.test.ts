// The PP list read: reply check, sign-in shapes, code mapping, options parse, label catalogue,
// protected refusal, the injected page read and the background handler. Fixture keys are fake.
import test from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error - untyped transitive dependency
import { JSDOM } from 'jsdom';
import { isPpListResponse, ppListCatalogue, ppListCode, ppListMatch, ppListProtected, ppListRecords, ppListRefusal, ppListReply,
  ppListSnapshot, readPpList, readPpListInPage, PP_LIST_PAGE_SIZE, type PpListPage } from '../src/entrypoints/background/ppList';
import { handleUiMessage } from '../src/entrypoints/background/routers/ui';
import { ppFaceRows, ppOptionRows } from '../src/dashboard/sections/ui/ppPreviewModel';

import './ppCopy.test';
import './ppMigration.test';
import './ppBatch.test';
import { ADMIN, FAKE_KEY, LIVE_ADMIN_DOM, listItem, listRead, optionsJson, respond } from './ppListFixture';

const okPage = (items: unknown[], total = items.length): PpListPage => ({ status: 200, contentType: 'application/json', redirected: false, json: { items, totalRecords: total } });
const strip = (items: Record<string, unknown>[]) => items.map(({ actions: _actions, ...rest }) => rest);

test('list reply: only status 200 JSON with items and a numeric totalRecords counts', () => {
  const reply = ppListReply(listRead([okPage([listItem(42, 'AS>PP0042_Mug')])]));
  assert.equal(reply.status, 'ok');
  const response = respond(listRead([okPage(strip([listItem(42, 'AS>PP0042_Mug'), listItem(7, 'Default')]))]), 1_900_000_000_000);
  assert.equal(response.status, 'ok'); assert.equal(response.totalRecords, 2); assert.equal(response.records?.length, 2);
  assert.equal(isPpListResponse(response), true);
});

for (const [name, page] of [
  ['HTML login page', { status: 200, contentType: 'text/html; charset=UTF-8', redirected: false, parseError: true }],
  ['redirect to login', { status: 0, contentType: '', redirected: true, parseError: true }],
  ['302', { status: 302, contentType: 'text/html', redirected: false, parseError: true }],
  ['{error:true}', { status: 200, contentType: 'application/json', redirected: false, json: { error: true, message: 'Session expired' } }],
  ['items missing', { status: 200, contentType: 'application/json', redirected: false, json: { totalRecords: 925 } }],
  ['totalRecords missing', { status: 200, contentType: 'application/json', redirected: false, json: { items: [] } }],
  ['totalRecords as text', { status: 200, contentType: 'application/json', redirected: false, json: { items: [], totalRecords: '925' } }],
  ['JSON with an HTML content type', { status: 200, contentType: 'text/html', redirected: false, json: { items: [], totalRecords: 0 } }],
] as Array<[string, PpListPage]>) {
  test('sign-in shape is "Sign in to Magento", never "0 PPs": ' + name, () => {
    const response = respond(listRead([page]), 1);
    assert.equal(response.status, 'signed-out');
    assert.match(response.reason, /Sign in to Magento/);
    assert.doesNotMatch(response.reason, /\b0 (PP|record|row)/i);
    assert.equal(response.records, undefined);
    assert.equal(isPpListResponse(response), true);
  });
}

test('items must equal totalRecords; a changed total, an empty list or repeated rows block the read', () => {
  const short = respond(listRead([okPage(strip([listItem(1, 'AS>PP0001_a')]), 925)]), 1);
  assert.equal(short.status, 'incomplete'); assert.match(short.reason, /1 of 925 rows/); assert.equal(short.records, undefined);
  assert.equal(respond(listRead([okPage([listItem(1, 'a'), listItem(2, 'b')], 3), okPage([listItem(3, 'c')], 4)]), 1).status, 'incomplete');
  assert.equal(respond(listRead([okPage([], 0)]), 1).status, 'invalid');
  assert.equal(respond(listRead([okPage([listItem(1, 'a')], 2), okPage([listItem(1, 'a')], 2)]), 1).status, 'incomplete');
  assert.equal(respond({ state: 'no-key', pages: [] }, 1).status, 'no-key');
  assert.equal(respond(listRead([okPage([listItem(1, 'a')])]), 1, 'evil.example').status, 'invalid');
  assert.equal(isPpListResponse({ source: 'magento-options-list', status: 'ok', reason: 'x', host: 'bestofgifts.pt', readAt: 1, totalRecords: 3, records: [] }), false);
});

test('code mapping: AS>PP and four digits only; 365 and 868 stop at duplicates; non-PP labels are ignored', () => {
  assert.equal(ppListCode('AS>PP0042_Mug'), '42');
  assert.equal(ppListCode('AS>PP0429'), '429');
  for (const label of ['Default', 'AS>PP42_Mug', 'XAS>PP0042', 'AS>PP0000_zero', 'as>pp0042', '', null]) assert.equal(ppListCode(label), null, String(label));
  const { records, skipped } = ppListRecords([listItem(42, 'AS>PP0042_Mug'), listItem(365, 'AS>PP0365_Pen'), listItem(605, 'AS>PP0365_Pen copy'),
    listItem(868, 'AS>PP0868_Bag'), listItem(869, 'AS>PP0868_Bag 2'), listItem(900, 'Default'), { attribute_set_name: 'AS>PP0001' }, 'junk']);
  assert.equal(skipped, 2);
  const one = ppListMatch(records, ' 0042 ');
  assert.equal(one.status, 'one'); assert.equal(one.records[0]!.entityId, '42');
  for (const code of ['365', 'PP868']) {
    const duplicate = ppListMatch(records, code);
    assert.equal(duplicate.status, 'duplicate'); assert.equal(duplicate.records.length, 2);
  }
  assert.deepEqual(ppListMatch(records, '365').records.map(record => record.entityId), ['365', '605']);
  assert.equal(ppListMatch(records, '1').status, 'none');
  assert.equal(ppListMatch(records, 'not a code').status, 'invalid');
  assert.equal(records.find(record => record.entityId === '900')!.code, null);
});

test('protected refusal: PP429 and PP601 by code, entity id, label or title', () => {
  const records = ppListRecords([listItem(429, 'AS>PP0429_x'), listItem(601, 'Default'), listItem(10, 'AS>PP0601 copy'), listItem(11, 'AS>PP0011', { option_title: 'PP 429 test' }),
    listItem(12, 'AS>PP0012_ok')]).records;
  assert.deepEqual(records.map(ppListProtected), ['429', '601', '601', '429', null]);
  assert.match(ppListRefusal('429'), /Refused: PP429 is protected\. PP429 is UNCERTAIN/);
  assert.equal(ppListRefusal('601').includes(String.fromCharCode(0x2014)), false, 'no em dash');
});

test('options JSON is parsed per row into the form-read shape the plan uses', () => {
  const [record] = ppListRecords([listItem(42, 'AS>PP0042_Mug')]).records;
  const catalogue = [{ id: '12', label: 'Laser' }, { id: '13', label: 'Tampografia' }];
  const snapshot = ppListSnapshot(record!, catalogue, 5);
  assert.equal(snapshot.status, 'ok');
  assert.equal(snapshot.entityId, '42'); assert.equal(snapshot.providerEntityId, '42');
  assert.equal(snapshot.routePath, '/toogas_attributesetcustomoptions/attributesetcustomoptions/edit/attributesetcustomoptions_id/42');
  assert.deepEqual(snapshot.generalAttributeSetId, ['479']); assert.equal(snapshot.providerAttributeSetId, '479');
  assert.equal(snapshot.general.option_title, 'Title 42');
  assert.deepEqual(snapshot.generalTranslations?.parsed, { 2: 'Title EN' });
  assert.deepEqual(ppFaceRows(snapshot).map(face => face.name), ['Frente']);
  const options = ppOptionRows(snapshot);
  assert.deepEqual(options.map(option => [option.face, option.catalogueId, option.label]), [['Frente', '12', 'Laser']]);
  assert.deepEqual(snapshot.catalogue, catalogue);

  const unknown = ppListSnapshot({ ...record!, options: optionsJson([{ record_id: '0', key_id: 'f1', name: 'Frente' }], [{ record_id: '3', parent: 'f1', name_option: '99' }]) }, catalogue, 5);
  assert.equal(unknown.status, 'partial'); assert.equal(unknown.itemLabels?.['3'], '(unknown id 99)');
  assert.ok(unknown.warnings.some(warning => /not in the label catalogue/.test(warning)));

  const broken = ppListSnapshot({ ...record!, options: '{"sub_options": ' }, catalogue, 5);
  assert.equal(broken.status, 'partial'); assert.equal(broken.items.state, 'invalid'); assert.equal(broken.locations.state, 'invalid');
  assert.ok(broken.warnings.some(warning => /not valid JSON/.test(warning)));

  const empty = ppListSnapshot({ ...record!, options: '' }, null, 5);
  assert.equal(empty.status, 'partial'); assert.equal(empty.items.state, 'missing');
  assert.ok(empty.warnings.some(warning => /no options/.test(warning)));
  assert.ok(empty.warnings.some(warning => /labels are unavailable/.test(warning)));
  assert.equal(empty.catalogue, undefined);

  const badTranslation = ppListSnapshot({ ...record!, options: optionsJson([{ record_id: '0', key_id: 'f1', name: '{"2":', sort: '1' }], []) }, catalogue, 5);
  assert.equal(badTranslation.status, 'partial');
});

test('label catalogue: digit ids and short labels only, no repeats', () => {
  assert.deepEqual(ppListCatalogue([{ value: '12', label: ' Laser ' }, { value: 12, label: 'Again' }, { value: '', label: 'Choose' }, { value: 'x', label: 'Bad' },
    { value: '13', label: '' }, { value: '14', label: 'y'.repeat(201) }, null, { value: '15', label: 'Tampografia' }]),
  [{ id: '12', label: 'Laser' }, { id: '15', label: 'Tampografia' }]);
  assert.equal(ppListCatalogue([]), null);
  assert.equal(ppListCatalogue({}), null);
  const response = respond(listRead([okPage([listItem(42, 'AS>PP0042')])], { catalogue: { state: 'ok', entityId: '42', options: [{ value: '12', label: 'Laser' }] } }), 1);
  assert.deepEqual(response.catalogue, { status: 'ok', reason: '1 technique labels read from record 42.', entityId: '42', entries: [{ id: '12', label: 'Laser' }] });
  for (const state of ['no-source', 'http', 'identity', 'missing', 'parse']) {
    const failed = respond(listRead([okPage([listItem(42, 'AS>PP0042')])], { catalogue: { state } }), 1);
    assert.equal(failed.catalogue?.status, 'unavailable'); assert.equal(failed.status, 'ok');
  }
});

// The injected function, run against a jsdom page with a stubbed same-origin fetch. Like live Magento, the
// document has no x-magento-init scripts (LIVE_ADMIN_DOM); `html` is what a GET of the page's own address returns.
// `own` overrides that reply ('throw' for a failed request); `inDom` keeps `html` as the document instead.
type Reply = { status: number; type?: string; body: string; redirected?: boolean };
function page(t: { after: (fn: () => void) => void }, html: string, routes: (url: URL, init: RequestInit) => Reply,
  opts: { own?: Reply | 'throw'; inDom?: boolean; url?: string } = {}) {
  const dom = new JSDOM(opts.inDom ? html : LIVE_ADMIN_DOM, { url: opts.url ?? `${ADMIN}/toogas_attributesetcustomoptions/attributesetcustomoptions/index/key/${FAKE_KEY}/` });
  const globals = globalThis as Record<string, unknown>;
  const saved = ['document', 'location', 'DOMParser', 'fetch'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  // `calls` holds the list and edit requests; `own` the GETs of the page's own address.
  const calls = Object.assign([] as Array<{ url: URL; init: RequestInit }>, { own: [] as RequestInit[] });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: dom.window.document });
  Object.defineProperty(globalThis, 'location', { configurable: true, value: dom.window.location });
  Object.defineProperty(globalThis, 'DOMParser', { configurable: true, value: dom.window.DOMParser });
  globals.fetch = async (input: string, init: RequestInit) => {
    const url = new URL(input);
    let reply: Reply;
    if (url.href === dom.window.location.href) {
      calls.own.push(init);
      if (opts.own === 'throw') throw new TypeError('Failed to fetch');
      reply = opts.own ?? { status: 200, type: 'text/html; charset=UTF-8', body: html };
    } else { calls.push({ url, init }); reply = routes(url, init); }
    return { status: reply.status, redirected: !!reply.redirected, type: 'basic', headers: { get: () => reply.type ?? 'application/json' }, text: async () => reply.body };
  };
  t.after(() => { for (const [key, descriptor] of saved) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); } dom.window.close(); });
  return calls;
}
const init = (value: unknown) => `<script type="text/x-magento-init">${JSON.stringify(value)}</script>`;
const listingPage = (updateUrl: string) => '<!doctype html><body>' + init({ '*': { 'Magento_Ui/js/core/app': { components: { listing: { update_url: updateUrl } } } } }) + '</body>';
const editPage = (id: string, options: unknown[]) => '<!doctype html><body>' + init({ '*': { 'Magento_Ui/js/core/app': { components: { toogas_attributesetcustomoptions_attributesetcustomoptions_form: { children: {
  attributesetcustomoptions_form_data_source: { config: { data: { attributesetcustomoptions_id: id }, submit_url: 'x' } },
  options: { children: { sub_options_items: { children: { record: { children: { name_option: { config: { options } } } } } } } } } } } } } }) + '</body>';

test('page read: GET only, own list address, explicit page size, keys never leave the page, catalogue from the form JSON', async t => {
  const items = [listItem(42, 'AS>PP0042_Mug'), listItem(43, 'AS>PP0043_Pen')];
  const calls = page(t, listingPage(`${ADMIN}/mui/index/render/key/${FAKE_KEY}/`), url => url.pathname.includes('/mui/index/render/')
    ? { status: 200, body: JSON.stringify({ items, totalRecords: 2 }) }
    : { status: 200, type: 'text/html; charset=UTF-8', body: editPage('42', [{ value: '12', label: 'Laser' }]) });
  const result = await readPpListInPage({ pageSize: PP_LIST_PAGE_SIZE, maxPages: 5, catalogue: true });
  assert.equal(result.state, 'read');
  assert.equal(calls.length, 2);
  const list = calls[0]!;
  assert.equal(list.init.method, 'GET'); assert.equal(list.init.credentials, 'same-origin'); assert.equal(list.init.redirect, 'manual');
  assert.equal(list.init.body, undefined);
  assert.equal(list.url.searchParams.get('namespace'), 'toogas_attributesetcustomoptions_attributesetcustomoptions_listing');
  assert.equal(list.url.searchParams.get('paging[pageSize]'), '1000'); assert.equal(list.url.searchParams.get('paging[current]'), '1');
  assert.equal(list.url.searchParams.get('isAjax'), 'true');
  assert.equal(calls[1]!.init.method, 'GET'); assert.match(calls[1]!.url.pathname, /attributesetcustomoptions_id\/42\//);
  assert.deepEqual(result.catalogue, { state: 'ok', entityId: '42', options: [{ value: '12', label: 'Laser' }] });
  assert.doesNotMatch(JSON.stringify(result), new RegExp(FAKE_KEY));
  const response = respond(result, 1);
  assert.equal(response.status, 'ok'); assert.equal(response.catalogue?.entries?.[0]?.label, 'Laser');
});

test('page read: the attribute set names in the same edit page give the codes they hold (migration list)', async t => {
  const sets = [{ value: '4', label: 'Default' }, { label: 'PP', value: [{ value: '500', label: 'AS>PP0042_Mug' }, { value: '501', label: 'AS>PP0996_Orphan copy' }] },
    { value: '502', label: 'AS>PP0042_Mug again' }];
  const edit = '<!doctype html><body>' + init({ '*': { 'Magento_Ui/js/core/app': { components: { toogas_attributesetcustomoptions_attributesetcustomoptions_form: { children: {
    attributesetcustomoptions_form_data_source: { config: { data: { attributesetcustomoptions_id: '42' }, submit_url: 'x' } },
    general: { children: { attribute_set_id: { config: { options: sets } } } },
    options: { children: { sub_options_items: { children: { record: { children: { name_option: { config: { options: [{ value: '12', label: 'Laser' }] } } } } } } } } } } } } } }) + '</body>';
  page(t, listingPage(`${ADMIN}/mui/index/render/key/${FAKE_KEY}/`), url => url.pathname.includes('/mui/index/render/')
    ? { status: 200, body: JSON.stringify({ items: [listItem(42, 'AS>PP0042_Mug')], totalRecords: 1 }) }
    : { status: 200, type: 'text/html; charset=UTF-8', body: edit });
  const result = await readPpListInPage({ pageSize: PP_LIST_PAGE_SIZE, maxPages: 5, catalogue: true });
  assert.deepEqual(result.catalogue?.sets, ['Default', 'AS>PP0042_Mug', 'AS>PP0996_Orphan copy', 'AS>PP0042_Mug again']);
  const response = respond(result, 1);
  assert.deepEqual(response.catalogue?.setCodes, ['42', '996']);
  assert.ok(isPpListResponse(response));
  assert.equal(isPpListResponse({ ...response, catalogue: { ...response.catalogue, setCodes: ['0042'] } }), false, 'codes are plain numbers');
  // Without the field the catalogue carries no `sets` at all: the first page read test pins that shape.
  assert.equal(response.catalogue?.setCodesCapped, undefined);
  assert.deepEqual(response.catalogue?.copySets, [], 'no set made by Copy PP');
  // Copy PP set names travel as they are, so the card and the Migration list see a set a stopped copy left.
  const named = respond({ ...result, catalogue: { ...result.catalogue!, sets: [...result.catalogue!.sets!, 'AS>PP0990_TESTE BOG (PP558)', 'AS>PP0990_TESTE BOG (PP558)'] } } as typeof result, 1);
  assert.deepEqual(named.catalogue?.copySets, ['AS>PP0990_TESTE BOG (PP558)']);
  assert.ok(isPpListResponse(named));
  assert.equal(isPpListResponse({ ...named, catalogue: { ...named.catalogue!, copySets: ['Default'] } }), false, 'only Copy PP set names');
});

test('page read: more than 5000 attribute set names are cut at 5000 and the reply says so', async t => {
  const sets = Array.from({ length: 5003 }, (_, at) => ({ value: String(at + 1), label: `AS>PP${String(at + 1).padStart(4, '0')}_Set` }));
  const edit = '<!doctype html><body>' + init({ '*': { 'Magento_Ui/js/core/app': { components: { toogas_attributesetcustomoptions_attributesetcustomoptions_form: { children: {
    attributesetcustomoptions_form_data_source: { config: { data: { attributesetcustomoptions_id: '42' }, submit_url: 'x' } },
    general: { children: { attribute_set_id: { config: { options: sets } } } },
    options: { children: { sub_options_items: { children: { record: { children: { name_option: { config: { options: [{ value: '12', label: 'Laser' }] } } } } } } } } } } } } } }) + '</body>';
  page(t, listingPage(`${ADMIN}/mui/index/render/key/${FAKE_KEY}/`), url => url.pathname.includes('/mui/index/render/')
    ? { status: 200, body: JSON.stringify({ items: [listItem(42, 'AS>PP0042_Mug')], totalRecords: 1 }) }
    : { status: 200, type: 'text/html; charset=UTF-8', body: edit });
  const result = await readPpListInPage({ pageSize: PP_LIST_PAGE_SIZE, maxPages: 5, catalogue: true });
  assert.equal(result.catalogue?.sets?.length, 5000);
  assert.equal(result.catalogue?.setsCapped, true);
  const response = respond(result, 1);
  assert.equal(response.catalogue?.setCodesCapped, true);
  assert.ok(isPpListResponse(response));
});

test('page read: pages until totalRecords, then stops', async t => {
  const calls = page(t, listingPage(`${ADMIN}/mui/index/render/key/${FAKE_KEY}/`), url => {
    const current = Number(url.searchParams.get('paging[current]'));
    return { status: 200, body: JSON.stringify({ items: current === 1 ? [listItem(1, 'a'), listItem(2, 'b')] : [listItem(3, 'c')], totalRecords: 3 }) };
  });
  const result = await readPpListInPage({ pageSize: 2, maxPages: 5, catalogue: false });
  assert.equal(calls.length, 2); assert.equal(result.catalogue, undefined);
  assert.equal(respond(result, 1).records?.length, 3);
});

test('page read: no list address, a foreign address or a sign-in page', async t => {
  const calls = page(t, '<!doctype html><body><p>Storefront</p></body>', () => assert.fail('no fetch without a list address'));
  assert.equal((await readPpListInPage({ pageSize: 1000, maxPages: 5, catalogue: true })).state, 'no-key');
  assert.equal(calls.length, 0);
});

test('page read: a foreign list address is never fetched', async t => {
  const calls = page(t, listingPage(`https://evil.example/admin/mui/index/render/key/${FAKE_KEY}/`), () => assert.fail('foreign fetch'));
  assert.equal((await readPpListInPage({ pageSize: 1000, maxPages: 5, catalogue: true })).state, 'no-key');
  assert.equal(calls.length, 0);
});

test('page read: Magento removed its init scripts, so the list address comes from one GET of the page itself', async t => {
  const calls = page(t, listingPage(`${ADMIN}/mui/index/render/key/${FAKE_KEY}/`), () => ({ status: 200, body: JSON.stringify({ items: [listItem(42, 'AS>PP0042')], totalRecords: 1 }) }));
  assert.equal(document.querySelectorAll('script[type="text/x-magento-init"]').length, 0, 'live DOM');
  const result = await readPpListInPage({ pageSize: 1000, maxPages: 5, catalogue: false });
  assert.equal(result.state, 'read'); assert.equal(respond(result).status, 'ok');
  assert.equal(calls.own.length, 1);
  const own = calls.own[0]!;
  assert.equal(own.method, 'GET'); assert.equal(own.credentials, 'same-origin'); assert.equal(own.redirect, 'manual'); assert.equal(own.body, undefined);
  assert.match(calls[0]!.url.pathname, /\/mui\/index\/render\/key\//);
});

test('page read: any other admin page without the address is never fetched again: no-key', async t => {
  const calls = page(t, listingPage(`${ADMIN}/mui/index/render/key/${FAKE_KEY}/`), () => assert.fail('no list request'),
    { url: `${ADMIN}/catalog/product/edit/id/7/key/${FAKE_KEY}/` });
  const result = await readPpListInPage({ pageSize: 1000, maxPages: 5, catalogue: true });
  assert.equal(result.state, 'no-key'); assert.equal(calls.own.length, 0); assert.equal(calls.length, 0);
});

test('page read: a PP edit page with the live DOM (no list address) is no-key with no page GET', async t => {
  const calls = page(t, listingPage(`${ADMIN}/mui/index/render/key/${FAKE_KEY}/`), () => assert.fail('no list request'),
    { url: `${ADMIN}/toogas_attributesetcustomoptions/attributesetcustomoptions/edit/attributesetcustomoptions_id/7/key/${FAKE_KEY}/` });
  const result = await readPpListInPage({ pageSize: 1000, maxPages: 5, catalogue: true });
  assert.equal(result.state, 'no-key'); assert.equal(calls.own.length, 0); assert.equal(calls.length, 0);
});

test('page read: the list address still in the DOM needs no page GET', async t => {
  const calls = page(t, listingPage(`${ADMIN}/mui/index/render/key/${FAKE_KEY}/`), () => ({ status: 200, body: JSON.stringify({ items: [listItem(42, 'AS>PP0042')], totalRecords: 1 }) }), { inDom: true, url: `${ADMIN}/catalog/product/edit/id/7/key/${FAKE_KEY}/` });
  assert.equal((await readPpListInPage({ pageSize: 1000, maxPages: 5, catalogue: false })).state, 'read');
  assert.equal(calls.own.length, 0); assert.equal(calls.length, 1);
});

test('page read: a failed page GET, or one without the address, is "no-key" and sends nothing else', async t => {
  const listing = listingPage(`${ADMIN}/mui/index/render/key/${FAKE_KEY}/`);
  for (const own of ['throw', { status: 302, type: 'text/html', body: listing, redirected: true }, { status: 200, type: 'application/json', body: listing },
    { status: 500, type: 'text/html', body: listing }, { status: 200, type: 'text/html', body: '<html>Sign in</html>' }] as const) {
    // One subtest per case, so each restores its own page globals.
    await t.test(JSON.stringify(own).slice(0, 40), async st => {
      const calls = page(st, listing, () => assert.fail('no list request without an address'), { own });
      const result = await readPpListInPage({ pageSize: 1000, maxPages: 5, catalogue: true });
      assert.equal(result.state, 'no-key'); assert.equal(calls.length, 0); assert.equal(calls.own.length, 1);
      const response = respond(result);
      assert.equal(response.status, 'no-key'); assert.doesNotMatch(response.reason, /Reload/);
    });
  }
});

test('page read: a login page reply stops after one request and becomes "Sign in"', async t => {
  const calls = page(t, listingPage(`${ADMIN}/mui/index/render/key/${FAKE_KEY}/`), () => ({ status: 200, type: 'text/html', body: '<html>Sign in</html>' }));
  const result = await readPpListInPage({ pageSize: 1000, maxPages: 5, catalogue: true });
  assert.equal(calls.length, 1); assert.equal(result.catalogue?.state, 'no-source');
  assert.equal(respond(result, 1).status, 'signed-out');
});

test('page read: an edit page naming another record gives no catalogue', async t => {
  page(t, listingPage(`${ADMIN}/mui/index/render/key/${FAKE_KEY}/`), url => url.pathname.includes('/mui/')
    ? { status: 200, body: JSON.stringify({ items: [listItem(429, 'AS>PP0429'), listItem(42, 'AS>PP0042')], totalRecords: 2 }) }
    : { status: 200, type: 'text/html', body: editPage('41', [{ value: '12', label: 'Laser' }]) });
  const result = await readPpListInPage({ pageSize: 1000, maxPages: 5, catalogue: true });
  assert.equal(result.catalogue?.state, 'identity'); assert.equal(result.catalogue?.entityId, '42', 'PP429 is never the catalogue source');
  assert.equal(respond(result, 1).catalogue?.status, 'unavailable');
});

function chromeStub(t: { after: (fn: () => void) => void }, tabs: unknown[], results: unknown[]) {
  const globals = globalThis as Record<string, unknown>, old = globals.chrome, oldFetch = globals.fetch;
  const injected: any[] = [];
  globals.fetch = () => assert.fail('the background never fetches Magento');
  globals.chrome = {
    runtime: { getURL: () => 'chrome-extension://fixture/dashboard.html' },
    tabs: { query: async () => tabs },
    scripting: { executeScript: async (details: any) => { injected.push(details); if (results[0] === 'throw') { results.shift(); throw new Error('The tab was discarded'); } return [{ result: results.shift() }]; } },
  };
  t.after(() => { globals.chrome = old; globals.fetch = oldFetch; });
  return injected;
}
const tab = (id: number, url: string, status = 'complete') => ({ id, url, status });

test('background: injects one read-only function into an open admin tab, PP tabs first; storefront tabs are skipped', async t => {
  const injected = chromeStub(t, [tab(1, 'https://bestofgifts.pt/some-product.html'), tab(2, `${ADMIN}/dashboard/index/key/${FAKE_KEY}/`),
    tab(3, `${ADMIN}/toogas_attributesetcustomoptions/attributesetcustomoptions/index/key/${FAKE_KEY}/`), tab(4, `${ADMIN}/catalog/key/${FAKE_KEY}/`, 'loading')],
  [listRead([okPage(strip([listItem(42, 'AS>PP0042')]))])]);
  const response = await readPpList(true);
  assert.equal(response.status, 'ok');
  assert.equal(injected.length, 1);
  assert.deepEqual(injected[0].target, { tabId: 3, frameIds: [0] }); assert.equal(injected[0].world, undefined, 'default isolated world');
  assert.equal(injected[0].func, readPpListInPage);
  assert.deepEqual(injected[0].args, [{ pageSize: 1000, maxPages: 5, catalogue: true }]);
});

test('background: the Options Grid tab is tried before PP edit tabs, even past the tab limit', async t => {
  const edits = [1, 2, 3, 4, 5, 6].map(id => tab(id, `${ADMIN}/toogas_attributesetcustomoptions/attributesetcustomoptions/edit/attributesetcustomoptions_id/${id}/key/${FAKE_KEY}/`));
  const injected = chromeStub(t, [...edits, tab(9, `${ADMIN}/toogas_attributesetcustomoptions/attributesetcustomoptions/index/key/${FAKE_KEY}/`)],
    [listRead([okPage(strip([listItem(42, 'AS>PP0042')]))])]);
  assert.equal((await readPpList(false)).status, 'ok');
  assert.equal(injected[0].target.tabId, 9);
});

test('background: no admin tab, or no list address in any of them', async t => {
  chromeStub(t, [tab(1, 'https://bestofgifts.pt/some-product.html'), tab(2, 'https://example.com/admin/key/abc/')], []);
  assert.equal((await readPpList(false)).status, 'no-admin-tab');
});

test('background: a tab without the list address moves on to the next one', async t => {
  const injected = chromeStub(t, [tab(2, `${ADMIN}/dashboard/index/key/${FAKE_KEY}/`), tab(5, `${ADMIN}/sales/key/${FAKE_KEY}/`)],
    [{ state: 'no-key', pages: [] }, { state: 'no-key', pages: [] }]);
  assert.equal((await readPpList(false)).status, 'no-key'); assert.equal(injected.length, 2);
});

test('background: a tab whose injection throws is skipped and the next tab is read', async t => {
  const injected = chromeStub(t, [tab(3, `${ADMIN}/toogas_attributesetcustomoptions/attributesetcustomoptions/index/key/${FAKE_KEY}/`), tab(5, `${ADMIN}/sales/key/${FAKE_KEY}/`)],
    ['throw', listRead([okPage(strip([listItem(42, 'AS>PP0042')]))])]);
  assert.equal((await readPpList(false)).status, 'ok'); assert.equal(injected.length, 2);
});

test('background: every tab throwing gives the asleep reason, and a discarded tab is never injected', async t => {
  const injected = chromeStub(t, [tab(3, `${ADMIN}/toogas_attributesetcustomoptions/attributesetcustomoptions/index/key/${FAKE_KEY}/`), tab(5, `${ADMIN}/sales/key/${FAKE_KEY}/`)], ['throw', 'throw']);
  const response = await readPpList(false);
  assert.equal(response.status, 'unavailable'); assert.match(response.reason, /asleep or still loading/); assert.equal(injected.length, 2);
  const sleeping = chromeStub(t, [{ ...tab(3, `${ADMIN}/sales/key/${FAKE_KEY}/`, 'unloaded'), discarded: true }], []);
  const again = await readPpList(false);
  assert.equal(sleeping.length, 0); assert.match(again.reason, /asleep or still loading/);
});

test('background: the only admin tab asleep or loading gives the asleep reason, never "open a page", and is not injected', async t => {
  for (const status of ['unloaded', 'loading']) {
    const injected = chromeStub(t, [{ ...tab(3, `${ADMIN}/sales/key/${FAKE_KEY}/`, status), discarded: status === 'unloaded' }], []);
    const response = await readPpList(false);
    assert.equal(response.status, 'unavailable'); assert.match(response.reason, /asleep or still loading/); assert.equal(injected.length, 0);
  }
});

test('router: READ_PP_LIST answers only the extension dashboard', async t => {
  const injected = chromeStub(t, [tab(3, `${ADMIN}/toogas_attributesetcustomoptions/attributesetcustomoptions/index/key/${FAKE_KEY}/`)], []);
  const response: any = await new Promise(resolve => handleUiMessage({ type: 'READ_PP_LIST', catalogue: true } as any,
    { senderUrl: `${ADMIN}/dashboard/`, sendResponse: resolve } as any));
  assert.equal(response.status, 'unavailable'); assert.equal(injected.length, 0);
});

test('page read: a request that throws is "blocked", distinct from a sign-in reply', async t => {
  page(t, listingPage(`${ADMIN}/mui/index/render/key/${FAKE_KEY}/`), () => { throw new TypeError('Failed to fetch'); });
  const result = await readPpListInPage({ pageSize: 1000, maxPages: 5, catalogue: true });
  assert.equal(result.state, 'blocked'); assert.equal(result.catalogue, undefined);
  const response = respond(result);
  assert.equal(response.status, 'blocked');
  assert.match(response.reason, /blocked before Magento answered/); assert.doesNotMatch(response.reason, /Sign in/);
  assert.equal(isPpListResponse(response), true);
});

test('page read: a failed page is classified in the page; its body never crosses (ajaxExpired)', async t => {
  page(t, listingPage(`${ADMIN}/mui/index/render/key/${FAKE_KEY}/`), () => ({ status: 200,
    body: JSON.stringify({ ajaxExpired: 1, ajaxRedirect: `${ADMIN}/admin/index/index/key/${FAKE_KEY}/` }) }));
  const result = await readPpListInPage({ pageSize: 1000, maxPages: 5, catalogue: false });
  assert.deepEqual(result.pages, [{ status: 200, contentType: 'application/json', redirected: false }]);
  assert.doesNotMatch(JSON.stringify(result), /admin_fixture|ajaxRedirect/);
  assert.equal(respond(result).status, 'signed-out');
});

test('page read: PP429 and PP601 are never the label source, by label as well as by entity', async t => {
  const calls = page(t, listingPage(`${ADMIN}/mui/index/render/key/${FAKE_KEY}/`), url => url.pathname.includes('/mui/')
    ? { status: 200, body: JSON.stringify({ items: [listItem(700, 'AS>PP0601_moved'), listItem(701, 'AS>PP0429'), listItem(43, 'AS>PP0043')], totalRecords: 3 }) }
    : { status: 200, type: 'text/html', body: editPage('43', [{ value: '12', label: 'Laser' }]) });
  const result = await readPpListInPage({ pageSize: 1000, maxPages: 5, catalogue: true });
  assert.equal(result.catalogue?.entityId, '43'); assert.equal(result.catalogue?.state, 'ok');
  assert.match(calls[1]!.url.pathname, /attributesetcustomoptions_id\/43\//);
});

test('background: the host comes from the tab address; labels are skipped only for the host that holds them', async t => {
  const qa = 'https://bestofgifts-pt-qa.toogas.net/admin_fixture';
  const injected = chromeStub(t, [tab(3, `${qa}/toogas_attributesetcustomoptions/attributesetcustomoptions/index/key/${FAKE_KEY}/`)],
    [listRead([okPage(strip([listItem(42, 'AS>PP0042')]))]), listRead([okPage(strip([listItem(42, 'AS>PP0042')]))])]);
  const response = await readPpList(true, 'bestofgifts.pt');
  assert.equal(response.host, 'bestofgifts-pt-qa.toogas.net');
  assert.equal(injected[0].args[0].catalogue, true, 'another host reads its own labels');
  await readPpList(true, 'bestofgifts-pt-qa.toogas.net');
  assert.equal(injected[1].args[0].catalogue, false);
});
