// Copy PP to a new code: pre-checks, refusals, the confirm gate, the new record by id diff, the read
// back, and the stop-on-failure path, with a stubbed helper tab. Fixture keys are fake.
import test from 'node:test';
import assert from 'node:assert/strict';
import type { PpCopyPlan, PpListResponse } from '../src/core/messages';
import type { PpListPage } from '../src/entrypoints/background/ppList';
import { readPpListInPage } from '../src/entrypoints/background/ppList';
import { ppCopyLeftovers, ppCopyMessageId, ppCopyNewRecord, ppCopyPlan, ppCopyPrefill, ppCopyReadBack, ppCopySamePlan, ppCopySetIds } from '../src/entrypoints/background/ppCopyPlan';
import { copyPp, runPpCopy, ppCopyTiming } from '../src/entrypoints/background/ppCopy';
import { fillPpCopyForm, fillPpSetForm, followPpListAction, goPpSetAdd } from '../src/page/features/pp-scan/copy';
import { pressPpSave, readPpSaveOutcome } from '../src/page/features/pp-scan/save';
import { readPpReadiness } from '../src/page/features/pp-scan/readiness';
import { handleUiMessage } from '../src/entrypoints/background/routers/ui';
import { ADMIN, FAKE_KEY, listItem, listRead, respond } from './ppListFixture';

const okPage = (items: unknown[]): PpListPage => ({ status: 200, contentType: 'application/json', redirected: false, json: { items, totalRecords: items.length } });
const TITLE = 'Caneca nova';
const LABELS = '{"option_title":{"1":"Tipo de Personaliza\u00e7\u00e3o","2":"Customization"}}';
const source = () => listItem(661, 'AS>PP0661_Caneca', { attribute_set_id: ['658'], option_title: 'PP_Caneca', translations: LABELS });
const listOf = (items: unknown[]): PpListResponse => respond(listRead([okPage(items)]));
const planFor = (items: unknown[] = [source(), listItem(42, 'AS>PP0042_Pen')]): PpCopyPlan => ppCopyPlan(listOf(items), '661', '945', TITLE).plan!;

test('copy plan: one record with one set, a free target, usable titles', () => {
  const { plan, problems } = ppCopyPlan(listOf([source(), listItem(42, 'AS>PP0042_Pen')]), 'PP 661', '945', TITLE);
  assert.deepEqual(problems, []);
  assert.equal(plan!.setName, 'AS>PP0945_Caneca nova'); assert.equal(plan!.optionTitle, 'PP_Caneca nova');
  assert.equal(plan!.baseSetId, '658'); assert.equal(plan!.sourceRecordId, '661'); assert.equal(plan!.sourceLabel, 'AS>PP0661_Caneca');
  assert.equal(ppCopySamePlan(plan!, planFor()), true);
  assert.equal(ppCopySamePlan(plan!, { ...plan!, title: 'other' }), false);
});

test('copy plan: refusals and blocks before anything is written', () => {
  const blocked = (items: unknown[], from: string, to: string, title: string = TITLE, list?: PpListResponse | null) => {
    const result = ppCopyPlan(list === undefined ? listOf(items) : list, from, to, title);
    assert.equal(result.plan, undefined); return result.problems.join(' ');
  };
  assert.match(blocked([source()], '429', '945'), /PP429 is protected/);
  assert.match(blocked([source()], '661', '601'), /PP601 is protected/);
  assert.match(blocked([source(), listItem(945, 'AS>PP0945_X')], '661', '945'), /PP945 already has a Magento record/);
  assert.match(blocked([listItem(42, 'AS>PP0042')], '661', '945'), /PP661 has no Magento record/);
  assert.match(blocked([source(), listItem(700, 'AS>PP0661_again')], '661', '945'), /has 2 Magento records/);
  assert.match(blocked([listItem(661, 'AS>PP0661_C', { attribute_set_id: ['658', '659'] })], '661', '945'), /links 2 attribute sets/);
  assert.match(blocked([listItem(661, 'AS>PP0661_C', { attribute_set_id: ['658'], option_title: 'PP_ see PP429' })], '661', '945'), /names protected PP429/);
  assert.match(blocked([source()], '661', '945', ' '), /Enter the new title/);
  assert.match(blocked([source()], '661', '945', 'copy of PP 601'), /new title names a protected PP/);
  assert.match(blocked([source()], '661', '945', 'PP_Caneca'), /without "PP_"/);
  assert.match(blocked([source()], '661', '661'), /must differ/);
  assert.match(blocked([], '661', '945', TITLE, { source: 'magento-options-list', status: 'signed-out', reason: 'Sign in.' }), /not usable \(signed-out\)/);
  assert.match(blocked([], '661', '945', TITLE, null), /Read the Magento list first/);
});

test('copy prefill and set ids', () => {
  const record = listOf([source()]).records![0]!;
  assert.equal(ppCopyPrefill(record), 'Caneca');
  assert.deepEqual(ppCopySetIds(['658']), ['658']); assert.deepEqual(ppCopySetIds('658, 659'), ['658', '659']); assert.deepEqual(ppCopySetIds(null), []);
});

test('new record: only by list diff, never guessed', () => {
  const plan = planFor();
  const before = ['42', '661'];
  const copy = (id: number, extra: Record<string, unknown> = {}) => listItem(id, 'AS>PP0661_Caneca', { attribute_set_id: ['658'], option_title: 'PP_Caneca - Copy', ...extra });
  const after = (...extra: unknown[]) => listOf([listItem(42, 'AS>PP0042_Pen'), source(), ...extra]).records!;
  assert.equal(ppCopyNewRecord(before, after(copy(968)), plan, '968').record?.entityId, '968');
  assert.equal(ppCopyNewRecord(before, after(copy(968)), plan, null).record?.entityId, '968');
  assert.match(ppCopyNewRecord(before, after(), plan, null).reason, /No new record/);
  assert.match(ppCopyNewRecord(before, after(copy(968), copy(969)), plan, '968').reason, /2 new records/);
  assert.match(ppCopyNewRecord(before, after(copy(968)), plan, '970').reason, /Magento named record 970/);
  assert.match(ppCopyNewRecord(before, after(copy(968, { option_title: 'PP_Other - Copy' })), plan, null).reason, /plus " - Copy"/);
  assert.match(ppCopyNewRecord(before, after(listItem(968, 'AS>PP0042_Pen')), plan, null).reason, /not linked to the source set/);
  assert.equal(ppCopyMessageId(['You saved the attribute set custom option 968']), '968');
  assert.equal(ppCopyMessageId(['Saved.']), null);
});

test('read back: pass and fail per field; leftovers say what exists', () => {
  const plan = planFor();
  const src = listOf([source()]).records![0]!;
  const saved = listItem(968, plan.setName, { attribute_set_id: ['1110'], option_title: plan.optionTitle, translations: LABELS });
  const checks = ppCopyReadBack(listOf([source(), saved]).records!, plan, '968', '1110', src);
  assert.deepEqual(checks.filter(check => !check.pass), []);
  const wrong = ppCopyReadBack(listOf([source(), { ...saved, attribute_set_id: ['658'] }]).records!, plan, '968', '1110', src);
  assert.deepEqual(wrong.filter(check => !check.pass).map(check => check.field), ['Attribute set id']);
  const renamed = ppCopyReadBack(listOf([source(), { ...saved, translations: '{"option_title":{"1":"PP_Caneca nova"}}' }]).records!, plan, '968', '1110', src);
  assert.deepEqual(renamed.filter(check => !check.pass).map(check => check.field), ['Translations (kept from the source)']);
  assert.match(ppCopyLeftovers({ setId: '1110', recordId: '968' }, plan), /attribute set 1110 .* record 968 was created .* Nothing was undone/);
  assert.match(ppCopyLeftovers({}, plan), /Nothing was created/);
  assert.match(ppCopyLeftovers({ setId: '1110' }, plan, { duplicate: true, copyId: '969' }), /a copy of PP661 may have been created as record 969/);
});

test('copy gate: off flag, confirm and plan are refused before any tab call', async t => {
  const globals = globalThis as Record<string, unknown>, old = globals.chrome;
  let touched = 0;
  globals.chrome = new Proxy({}, { get: () => { touched++; return undefined; } });
  t.after(() => { globals.chrome = old; });
  assert.equal((await copyPp('r1', planFor(), true)).status, 'off');
  const unconfirmed = await runPpCopy('r2', planFor(), false);
  assert.equal(unconfirmed.status, 'refused'); assert.match(unconfirmed.reason, /confirmation/);
  assert.equal((await runPpCopy('r3', { ...planFor(), title: 7 }, true)).status, 'refused');
  assert.equal(touched, 0);
});

// A stubbed admin: one Options Grid tab, a helper tab whose address moves when a page step navigates.
function admin(t: { after: (fn: () => void) => void }, items: Array<Record<string, unknown>>, steps: Record<string, (args: any) => unknown>) {
  const globals = globalThis as Record<string, unknown>, old = globals.chrome;
  const grid = `${ADMIN}/toogas_attributesetcustomoptions/attributesetcustomoptions/index/key/${FAKE_KEY}/`;
  const helper = { url: '', loading: false, closed: false };
  const calls: string[] = [];
  const go = (url: string): void => { helper.url = url; helper.loading = true; };
  const names = new Map<unknown, string>([[readPpListInPage, 'list'], [goPpSetAdd, 'goSetAdd'], [fillPpSetForm, 'fillSet'], [followPpListAction, 'follow'],
    [readPpSaveOutcome, 'outcome'], [readPpReadiness, 'ready'], [fillPpCopyForm, 'fillCopy'], [pressPpSave, 'save']]);
  globals.chrome = {
    tabs: {
      query: async () => [{ id: 3, url: grid, status: 'complete' }],
      create: async ({ url }: { url: string }) => { helper.url = url; calls.push('create'); return { id: 99 }; },
      get: async () => { const status = helper.loading ? 'loading' : 'complete'; helper.loading = false; return { id: 99, url: helper.url, status }; },
      update: async (_id: number, { url }: { url: string }) => { go(url); return {}; },
      remove: async () => { helper.closed = true; },
    },
    scripting: { executeScript: async (details: { func: unknown; args?: unknown[]; world?: string }) => {
      const name = names.get(details.func) ?? 'unknown';
      calls.push(name + (details.world === 'MAIN' ? '@main' : ''));
      if (name === 'list') return [{ result: listRead([okPage(items)]) }];
      return [{ result: steps[name] ? steps[name]!({ args: details.args?.[0], go, items }) : { ok: true, reason: '' } }];
    } },
  };
  ppCopyTiming.poll = 1; ppCopyTiming.wait = 300; ppCopyTiming.click = 40;
  t.after(() => { globals.chrome = old; ppCopyTiming.poll = 150; ppCopyTiming.wait = 45_000; ppCopyTiming.click = 8_000; });
  return { calls, helper, grid };
}

test('copy run: the first failure stops the copy and nothing later runs', async t => {
  const items = [source(), listItem(42, 'AS>PP0042_Pen')];
  const { calls, helper } = admin(t, items, {
    goSetAdd: ({ go }) => { go(`${ADMIN}/catalog/product_set/add/key/${FAKE_KEY}/`); return { ok: true, reason: 'add' }; },
    fillSet: () => ({ ok: false, reason: 'Based On set 658 is not named as confirmed. Nothing was created.' }),
  });
  const result = await runPpCopy('r4', planFor(items), true);
  assert.equal(result.status, 'failed');
  assert.match(result.reason, /Stopped at step "set": Based On set 658 is not named as confirmed/); assert.match(result.reason, /Nothing was created in Magento/);
  assert.deepEqual(result.steps.map(step => step.state), ['done', 'failed', 'not-run', 'not-run', 'not-run']);
  assert.deepEqual(result.created, {});
  assert.equal(calls.includes('follow'), false); assert.equal(calls.includes('save@main'), false);
  assert.equal(helper.closed, true);
});

test('copy run: an unclear Duplicate stops and names the set already created', async t => {
  const items = [source(), listItem(42, 'AS>PP0042_Pen')];
  const copy = (id: number) => listItem(id, 'AS>PP0661_Caneca', { attribute_set_id: ['658'], option_title: 'PP_Caneca - Copy' });
  const { calls } = admin(t, items, {
    goSetAdd: ({ go }) => { go(`${ADMIN}/catalog/product_set/add/key/${FAKE_KEY}/`); return { ok: true, reason: 'add' }; },
    fillSet: ({ go }) => { go(`${ADMIN}/catalog/product_set/edit/id/1110/key/${FAKE_KEY}/`); return { ok: true, reason: '' }; },
    follow: ({ go, items: rows }) => { rows.push(copy(968), copy(969)); go(`${ADMIN}/toogas_attributesetcustomoptions/attributesetcustomoptions/index/key/${FAKE_KEY}/`); return { ok: true, reason: '' }; },
    outcome: () => ({ success: ['You saved the attribute set custom option 969'], errors: [] }),
  });
  const result = await runPpCopy('r5', planFor(items), true);
  assert.equal(result.status, 'failed');
  assert.deepEqual(result.created, { setId: '1110' });
  assert.match(result.reason, /step "duplicate": 2 new records/); assert.match(result.reason, /attribute set 1110 \(AS>PP0945_Caneca nova\) was created/);
  assert.match(result.reason, /a copy of PP661 may have been created/);
  assert.equal(calls.includes('save@main'), false);
});

test('copy run: set, Duplicate, relink and Save, then a passing read back', async t => {
  const items = [source(), listItem(42, 'AS>PP0042_Pen')];
  const plan = planFor(items);
  const gridAt = `${ADMIN}/toogas_attributesetcustomoptions/attributesetcustomoptions/index/key/${FAKE_KEY}/`;
  const { calls, helper } = admin(t, items, {
    goSetAdd: ({ go }) => { go(`${ADMIN}/catalog/product_set/add/key/${FAKE_KEY}/`); return { ok: true, reason: 'add' }; },
    fillSet: ({ go, args }) => { assert.deepEqual({ ...args, readyWait: 0 }, { setName: 'AS>PP0945_Caneca nova', baseSetId: '658', baseSetName: 'AS>PP0661_Caneca', targetCode: '945', readyWait: 0 });
      go(`${ADMIN}/catalog/product_set/edit/id/1110/key/${FAKE_KEY}/`); return { ok: true, reason: '' }; },
    follow: ({ go, items: rows, args }) => {
      if (args.action === 'duplicate') { assert.equal(args.entityId, '661'); rows.push(listItem(968, 'AS>PP0661_Caneca', { attribute_set_id: ['658'], option_title: 'PP_Caneca - Copy', translations: LABELS })); go(gridAt); }
      else { assert.equal(args.entityId, '968'); go(`${ADMIN}/toogas_attributesetcustomoptions/attributesetcustomoptions/edit/attributesetcustomoptions_id/968/key/${FAKE_KEY}/`); }
      return { ok: true, reason: '' };
    },
    outcome: () => ({ success: ['You saved the attribute set custom option 968'], errors: [] }),
    ready: () => ({ stage: 'ready', identity: 'matching' }),
    fillCopy: ({ args }) => { assert.deepEqual(args, { entityId: '968', setId: '1110', optionTitle: 'PP_Caneca nova' }); return { ok: true, reason: '', filled: [] }; },
    save: ({ go, items: rows, args }) => {
      assert.equal(args, '945');
      const index = rows.findIndex((row: Record<string, unknown>) => row.attributesetcustomoptions_id === '968');
      rows[index] = { ...rows[index], attribute_set_name: plan.setName, attribute_set_id: ['1110'], option_title: plan.optionTitle };
      go(gridAt); return { clicked: true, label: 'Save', reason: '' };
    },
  });
  const result = await runPpCopy('r6', plan, true);
  assert.equal(result.status, 'done', result.reason);
  assert.deepEqual(result.created, { setId: '1110', recordId: '968' });
  assert.deepEqual(result.steps.map(step => step.state), ['done', 'done', 'done', 'done', 'done']);
  assert.equal(result.readBack?.every(check => check.pass), true);
  assert.ok(calls.includes('fillCopy@main') && calls.includes('save@main') && calls.includes('ready@main'));
  assert.equal(calls.filter(call => call === 'create').length, 1, 'one helper tab');
  assert.equal(calls.filter(call => call === 'fillSet@main').length, 1, 'the set Save is pressed once');
  assert.equal(helper.closed, true);
});

// A jsdom page with Magento's globals; `ready` says whether setLocation exists yet.
async function magentoPage(url: string, html: string, ready: boolean) {
  // @ts-expect-error - untyped transitive dependency
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM(html, { url });
  if (ready) dom.window.setLocation = () => {};
  return dom;
}
async function inPage<T>(dom: any, step: () => Promise<T>): Promise<T> {
  const globals = globalThis as Record<string, unknown>;
  const keys = ['document', 'location', 'Event', 'window'];
  const saved = keys.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  for (const key of keys) Object.defineProperty(globalThis, key, { configurable: true, value: key === 'document' ? dom.window.document : key === 'window' ? dom.window : dom.window[key] });
  try { return await step(); } finally { for (const [key, d] of saved) { if (d) Object.defineProperty(globalThis, key, d); else delete globals[key]; } }
}

test('page step: the set form refuses a taken code or a base set with another name', async t => {
  const html = (options: string) => `<!doctype html><body><form id="set-prop-form"><input name="attribute_set_name"><select name="skeleton_set">${options}</select></form><button id="save">Old</button><button id="id_x9" data-ui-id="page-actions-toolbar-save-button">Save</button></body>`;
  const form = (options: string) => magentoPage(`${ADMIN}/catalog/product_set/add/key/${FAKE_KEY}/`, html(options), true);
  const base = { setName: 'AS>PP0945_Caneca nova', baseSetId: '658', baseSetName: 'AS>PP0661_Caneca', targetCode: '945', readyWait: 500 };
  const run = (dom: any, args = base) => inPage(dom, () => fillPpSetForm(args));
  const ok = await form('<option value="4" selected>Default</option><option value="658">AS&gt;PP0661_Caneca</option>');
  let clicked = 0, wrong = 0;
  ok.window.document.getElementById('id_x9').addEventListener('click', () => clicked++);
  ok.window.document.getElementById('id_x9').onclick = () => {};
  ok.window.document.getElementById('save').addEventListener('click', () => wrong++);
  assert.deepEqual(await run(ok), { ok: true, reason: '' }); assert.equal(clicked, 1); assert.equal(wrong, 0, 'selected by data-ui-id, never by id');
  assert.equal(ok.window.document.querySelector('select').value, '658');
  assert.match((await run(await form('<option value="658">AS&gt;PP0661_Caneca</option><option value="1200">AS&gt;PP0945_Old</option>'))).reason, /already exists/);
  assert.match((await run(await form('<option value="658">AS&gt;PP0661_Other</option>'))).reason, /not named as confirmed/);
  assert.match((await run(await form('<option value="658">AS&gt;PP0661_Caneca</option>'), { ...base, setName: 'AS>PP0429_X', targetCode: '429' })).reason, /Refused/);
  const slow = await magentoPage(`${ADMIN}/catalog/product_set/add/key/${FAKE_KEY}/`, html('<option value="658">AS&gt;PP0661_Caneca</option>'), false);
  let pressed = 0; slow.window.document.getElementById('id_x9').addEventListener('click', () => pressed++);
  const never = await run(slow, { ...base, readyWait: 200 });
  assert.equal(never.ok, false); assert.match(never.reason, /scripts did not load/); assert.equal(pressed, 0, 'Save is never pressed before the page is ready');
  t.after(() => { ok.window.close(); slow.window.close(); });
});

test('page step: the set Save waits for its handler; never wired means no press and "Nothing was created"', async () => {
  const html = '<!doctype html><body><form id="set-prop-form"><input name="attribute_set_name"><select name="skeleton_set"><option value="658">AS&gt;PP0661_Caneca</option></select></form>'
    + `<button id="s" data-ui-id="page-actions-toolbar-save-button" data-mage-init='{"button":{"event":"save","target":"#set-prop-form"}}'>Save</button></body>`;
  const args = { setName: 'AS>PP0945_Caneca nova', baseSetId: '658', baseSetName: 'AS>PP0661_Caneca', targetCode: '945', readyWait: 200 };
  const url = `${ADMIN}/catalog/product_set/add/key/${FAKE_KEY}/`;
  const never = await magentoPage(url, html, true);
  let pressed = 0; never.window.document.getElementById('s').addEventListener('click', () => pressed++);
  const refused = await inPage(never, () => fillPpSetForm(args));
  assert.equal(refused.ok, false); assert.match(refused.reason, /Save .* was not ready/); assert.match(refused.reason, /Nothing was created/);
  assert.equal(pressed, 0);
  const late = await magentoPage(url, html, true);
  const button = late.window.document.getElementById('s');
  const presses: boolean[] = [];
  button.addEventListener('click', () => presses.push(!button.hasAttribute('data-mage-init')));
  setTimeout(() => { button.removeAttribute('data-mage-init'); button.onclick = () => {}; }, 100);
  assert.deepEqual(await inPage(late, () => fillPpSetForm({ ...args, readyWait: 3000 })), { ok: true, reason: '' });
  assert.deepEqual(presses, [true], 'one press, after Magento wired the button');
  never.window.close(); late.window.close();
});

test('page step: already on the New Attribute Set form, Add is neither pressed nor left', async () => {
  const dom = await magentoPage(`${ADMIN}/catalog/product_set/add/key/${FAKE_KEY}/`,
    '<!doctype html><body><nav data-ui-id="menu-magento-catalog-catalog-attributes-sets"><a href="/admin/catalog/product_set/index/">Sets</a></nav>' + addButton.slice(addButton.indexOf('<button')), false);
  let pressed = 0;
  dom.window.document.querySelector('button').addEventListener('click', () => pressed++);
  try {
    assert.deepEqual(await inPage(dom, () => goPpSetAdd({ readyWait: 100 })), { ok: true, reason: 'add' });
    assert.equal(pressed, 0); assert.match(dom.window.location.pathname, /product_set\/add\//);
  } finally { dom.window.close(); }
});

const SET_GRID = `${ADMIN}/catalog/product_set/index/key/${FAKE_KEY}/`;
const addButton = '<!doctype html><body><button id="id_r4" data-ui-id="page-actions-toolbar-addbutton">Add Attribute Set</button></body>';

test('page step: the Add button is pressed once the page scripts are ready, never before', async () => {
  const dom = await magentoPage(SET_GRID, addButton, false);
  const presses: string[] = [];
  dom.window.document.querySelector('button').addEventListener('click', () => presses.push(typeof dom.window.setLocation));
  setTimeout(() => { dom.window.setLocation = () => {}; }, 150);
  try {
    assert.deepEqual(await inPage(dom, () => goPpSetAdd({ readyWait: 3000 })), { ok: true, reason: 'add' });
    assert.deepEqual(presses, ['function'], 'one press, after setLocation exists');
  } finally { dom.window.close(); }
});

test('page step: scripts that never load give a clear refusal and no press', async () => {
  const dom = await magentoPage(SET_GRID, addButton, false);
  let pressed = 0;
  dom.window.document.querySelector('button').addEventListener('click', () => pressed++);
  try {
    const result = await inPage(dom, () => goPpSetAdd({ readyWait: 200 }));
    assert.equal(result.ok, false); assert.match(result.reason, /scripts did not load/); assert.match(result.reason, /Nothing was created/);
    assert.equal(pressed, 0);
  } finally { dom.window.close(); }
});

const toSetAdd = ({ go }: { go: (url: string) => void }) => { go(`${ADMIN}/catalog/product_set/add/key/${FAKE_KEY}/`); return { ok: true, reason: 'add' }; };

test('leftovers: a pressed set Save whose page never settles says the set may exist', async t => {
  const items = [source(), listItem(42, 'AS>PP0042_Pen')];
  admin(t, items, { goSetAdd: toSetAdd, fillSet: () => ({ ok: true, reason: '' }) });
  const result = await runPpCopy('l1', planFor(items), true);
  assert.equal(result.status, 'failed');
  assert.match(result.reason, /a new attribute set \(AS>PP0945_Caneca nova\) may have been created/);
  assert.doesNotMatch(result.reason, /Nothing was created/);
});

test('leftovers: a set Save lost to the page unload says the set may exist', async t => {
  const items = [source(), listItem(42, 'AS>PP0042_Pen')];
  admin(t, items, { goSetAdd: toSetAdd, fillSet: () => { throw new Error('Frame with ID 0 was removed.'); } });
  const result = await runPpCopy('l2', planFor(items), true);
  assert.match(result.reason, /step "set"/); assert.match(result.reason, /may have been created/);
  assert.doesNotMatch(result.reason, /Nothing was created/);
});

test('leftovers: a refused set form says nothing was created', async t => {
  const items = [source(), listItem(42, 'AS>PP0042_Pen')];
  admin(t, items, { goSetAdd: toSetAdd, fillSet: () => ({ ok: false, reason: 'An attribute set for PP945 already exists. Nothing was created.' }) });
  assert.match((await runPpCopy('l3', planFor(items), true)).reason, /Nothing was created in Magento/);
});

test('leftovers: a Duplicate lost to the page unload says a copy may exist', async t => {
  const items = [source(), listItem(42, 'AS>PP0042_Pen')];
  admin(t, items, {
    goSetAdd: toSetAdd,
    fillSet: ({ go }) => { go(`${ADMIN}/catalog/product_set/edit/id/1110/key/${FAKE_KEY}/`); return { ok: true, reason: '' }; },
    follow: () => { throw new Error('Frame with ID 0 was removed.'); },
  });
  const result = await runPpCopy('l4', planFor(items), true);
  assert.match(result.reason, /step "duplicate"/);
  assert.match(result.reason, /attribute set 1110 .* was created/);
  assert.match(result.reason, /a copy of PP661 may have been created: check the Options Grid for a record titled "PP_Caneca - Copy"/);
});

test('copy run: a list that changed since the summary stops before any tab opens', async t => {
  const items = [source(), listItem(42, 'AS>PP0042_Pen')];
  const plan = planFor(items);
  items[0] = { ...items[0], option_title: 'PP_Caneca renamed' };
  const { calls } = admin(t, items, {});
  const result = await runPpCopy('c1', plan, true);
  assert.equal(result.status, 'refused'); assert.match(result.reason, /changed since you confirmed/);
  assert.equal(calls.includes('create'), false);
});

test('copy run: one copy at a time', async t => {
  const globals = globalThis as Record<string, unknown>, old = globals.chrome;
  let release: (tabs: unknown[]) => void = () => {};
  let held = true;
  globals.chrome = { tabs: { query: () => held ? new Promise(resolve => { release = resolve; }) : Promise.resolve([]) }, scripting: { executeScript: async () => [] } };
  t.after(() => { globals.chrome = old; });
  const first = runPpCopy('k1', planFor(), true);
  const second = await runPpCopy('k2', planFor(), true);
  assert.equal(second.status, 'refused'); assert.match(second.reason, /Another copy is running/);
  held = false; release([]);
  assert.equal((await first).status, 'refused');
  const third = await runPpCopy('k3', planFor(), true);
  assert.equal(third.status, 'refused'); assert.doesNotMatch(third.reason, /Another copy is running/, 'the lock is released'); assert.match(third.reason, /Magento list is not usable/);
});

test('router: COPY_PP answers only the extension dashboard', async t => {
  const globals = globalThis as Record<string, unknown>, old = globals.chrome;
  let touched = 0;
  globals.chrome = new Proxy({}, { get: (_target, key) => { if (key === 'runtime') return { getURL: () => 'chrome-extension://fixture/dashboard.html' }; touched++; return undefined; } });
  t.after(() => { globals.chrome = old; });
  const response: any = await new Promise(resolve => handleUiMessage({ type: 'COPY_PP', requestId: 'x', plan: planFor(), confirm: true } as any,
    { senderUrl: `${ADMIN}/dashboard/`, sendResponse: resolve } as any));
  assert.equal(response.status, 'refused'); assert.equal(response.source, 'magento-pp-copy'); assert.equal(touched, 0);
});

// The injected page steps against a jsdom page.
async function onPage(t: { after: (fn: () => void) => void }, url: string, html: string, extra: Record<string, unknown> = {}) {
  // @ts-expect-error - untyped transitive dependency
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM(html, { url });
  Object.assign(dom.window, extra);
  const globals = globalThis as Record<string, unknown>;
  const keys = ['document', 'location', 'window', 'DOMParser', 'fetch'];
  const saved = keys.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  const fetched: string[] = [];
  Object.defineProperty(globalThis, 'document', { configurable: true, value: dom.window.document });
  Object.defineProperty(globalThis, 'location', { configurable: true, value: dom.window.location });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: dom.window });
  Object.defineProperty(globalThis, 'DOMParser', { configurable: true, value: dom.window.DOMParser });
  globals.fetch = async (input: string) => { fetched.push(input); return extra.reply ? (extra.reply as () => unknown)() : { status: 404, headers: { get: () => '' }, text: async () => '' }; };
  t.after(() => { for (const [key, d] of saved) { if (d) Object.defineProperty(globalThis, key, d); else delete globals[key]; } dom.window.close(); });
  return { dom, fetched };
}
const GRID = `${ADMIN}/toogas_attributesetcustomoptions/attributesetcustomoptions/index/key/${FAKE_KEY}/`;
const gridHtml = `<!doctype html><body><script type="text/x-magento-init">${JSON.stringify({ '*': { 'Magento_Ui/js/core/app': { components: { l: { update_url: `${ADMIN}/mui/index/render/key/${FAKE_KEY}/` } } } } })}</script></body>`;
const listReply = (items: unknown[]) => () => ({ status: 200, headers: { get: () => 'application/json' }, text: async () => JSON.stringify({ items, totalRecords: items.length }) });
const follow = (entityId: string, label: string) => followPpListAction({ action: 'duplicate', entityId, label, pageSize: 1000, maxPages: 5 });

test('page step: Duplicate refuses PP429/601 before any request', async t => {
  const { fetched } = await onPage(t, GRID, gridHtml);
  for (const [id, label] of [['429', 'AS>PP0429'], ['601', 'AS>PP0601'], ['700', 'AS>PP0601_moved'], ['701', 'AS>PP429_x']] as const) {
    assert.match((await follow(id, label)).reason, /Refused/);
  }
  assert.equal(fetched.length, 0);
});

test('page step: Duplicate refuses a changed label, a foreign or a wrong link', async t => {
  const duplicate = (href: string) => ({ attributesetcustomoptions_id: '661', attribute_set_name: 'AS>PP0661_Caneca', actions: { duplicate: { href } } });
  const good = `${ADMIN}/toogas_attributesetcustomoptions/attributesetcustomoptions/duplicate/attributesetcustomoptions_id/661/key/${FAKE_KEY}/`;
  for (const [items, label, why] of [
    [[duplicate(good)], 'AS>PP0661_Other', /no longer carries the confirmed label/],
    [[duplicate(good.replace('https://bestofgifts.pt', 'https://evil.example'))], 'AS>PP0661_Caneca', /no valid duplicate link/],
    [[duplicate(good.replace('/661/', '/662/'))], 'AS>PP0661_Caneca', /no valid duplicate link/],
    [[duplicate('javascript:alert(1)')], 'AS>PP0661_Caneca', /no valid duplicate link/],
    [[{ attributesetcustomoptions_id: '661', attribute_set_name: 'AS>PP0661_Caneca' }], 'AS>PP0661_Caneca', /no valid duplicate link|no duplicate link/],
    [[], 'AS>PP0661_Caneca', /not in the Magento list/],
  ] as const) {
    await t.test(String(why), async st => {
      await onPage(st, GRID, gridHtml, { reply: listReply(items as unknown as unknown[]) });
      const result = await follow('661', label);
      assert.equal(result.ok, false); assert.match(result.reason, why);
    });
  }
});

test('page step: the copy form stops before Save when it cannot be filled safely', async t => {
  const edit = `${ADMIN}/toogas_attributesetcustomoptions/attributesetcustomoptions/edit/attributesetcustomoptions_id/968/key/${FAKE_KEY}/`;
  const args = { entityId: '968', setId: '1110', optionTitle: 'PP_Caneca nova' };
  const field = (index: string, value: unknown, extra: Record<string, unknown> = {}) => {
    let current = value;
    return { index, dataScope: 'data.general.' + index, value: (next?: unknown) => { if (next !== undefined) current = next; return current; }, ...extra };
  };
  const registry = (fields: Array<Record<string, unknown>>) => ({ require: (name: string) => name === 'uiRegistry'
    ? { filter: (query: string) => fields.filter(item => query === 'index = ' + item.index) } : undefined });
  const cases: Array<[string, string, Record<string, unknown>, RegExp]> = [
    ['wrong record', edit.replace('/968/', '/969/'), {}, /not on record 968/],
    ['no registry', edit, {}, /registry is not available/],
    ['missing field', edit, registry([field('attribute_set_id', ['658'], { options: [{ value: '1110' }] })]), /general.option_title was found 0 time/],
    ['disabled field', edit, registry([field('attribute_set_id', ['658'], { options: [{ value: '1110' }] }), field('option_title', 'x', { disabled: () => true })]), /is disabled/],
    ['set not offered', edit, registry([field('attribute_set_id', ['658'], { options: [{ value: '658' }] }), field('option_title', 'x')]), /set 1110 is not offered/],
  ];
  for (const [name, url, extra, why] of cases) {
    await t.test(name, async st => {
      await onPage(st, url, '<!doctype html><body></body>', extra);
      const result = fillPpCopyForm(args);
      assert.equal(result.ok, false); assert.match(result.reason, why); assert.match(result.reason, /Nothing was saved/);
    });
  }
  await t.test('filled', async st => {
    const sets = field('attribute_set_id', ['658'], { options: [{ value: '658' }, { label: 'PP', value: [{ value: '1110' }] }] }), title = field('option_title', 'PP_Caneca - Copy');
    await onPage(st, edit, '<!doctype html><body></body>', registry([sets, title]));
    assert.deepEqual(fillPpCopyForm(args), { ok: true, reason: '', filled: ['attribute set', 'title'] });
    assert.deepEqual(sets.value(), ['1110']); assert.equal(title.value(), 'PP_Caneca nova');
  });
});

test('copy run: an Add press that does nothing is pressed again, up to 3 times, then stops clearly', async t => {
  const items = [source(), listItem(42, 'AS>PP0042_Pen')];
  let presses = 0;
  const { calls } = admin(t, items, {
    goSetAdd: ({ go, args }) => {
      assert.equal(typeof args.readyWait, 'number');
      return presses++ === 0 ? (go(SET_GRID), { ok: true, reason: 'menu' }) : { ok: true, reason: 'add' };
    },
  });
  const result = await runPpCopy('a1', planFor(items), true);
  assert.equal(result.status, 'failed');
  assert.match(result.reason, /The Add Attribute Set button did nothing after 3 presses/); assert.match(result.reason, /Nothing was created in Magento/);
  assert.equal(presses, 4, 'one menu hop, then 3 presses');
  assert.equal(calls.filter(call => call === 'goSetAdd@main').length, 4, 'pressed in the page world');
  assert.equal(calls.includes('fillSet@main'), false);
});

test('copy run: a second Add press that works goes on to the form', async t => {
  const items = [source(), listItem(42, 'AS>PP0042_Pen')];
  let presses = 0;
  admin(t, items, {
    goSetAdd: ({ go }) => {
      presses++;
      if (presses === 1) go(SET_GRID);
      if (presses === 3) go(`${ADMIN}/catalog/product_set/add/key/${FAKE_KEY}/`);
      return { ok: true, reason: '' };
    },
    fillSet: () => ({ ok: false, reason: 'Based On has no set 658. Nothing was created.' }),
  });
  const result = await runPpCopy('a2', planFor(items), true);
  assert.equal(presses, 3); assert.match(result.reason, /Based On has no set 658/);
});

test('copy run: scripts that never load on the set grid stop with "Nothing was created"', async t => {
  const items = [source(), listItem(42, 'AS>PP0042_Pen')];
  admin(t, items, { goSetAdd: () => ({ ok: false, reason: "The Magento page's scripts did not load within 30 seconds, so nothing was clicked. Nothing was created." }) });
  const result = await runPpCopy('a3', planFor(items), true);
  assert.match(result.reason, /scripts did not load/); assert.match(result.reason, /Nothing was created in Magento/);
});

test('copy run: the helper tab opens in front and the dashboard comes back at the end', async t => {
  const items = [source(), listItem(42, 'AS>PP0042_Pen')];
  const globals = globalThis as Record<string, any>;
  admin(t, items, { goSetAdd: () => ({ ok: false, reason: 'stop here. Nothing was created.' }) });
  const created: unknown[] = [], focused: unknown[] = [];
  const create = globals.chrome.tabs.create, update = globals.chrome.tabs.update;
  globals.chrome.tabs.create = (props: unknown) => { created.push(props); return create(props); };
  globals.chrome.tabs.update = async (id: number, props: unknown) => { focused.push([id, props]); await update(id, props); return { id, windowId: 5 }; };
  globals.chrome.windows = { update: async (id: number, props: unknown) => { focused.push(['window', id, props]); return {}; } };
  await runPpCopy('a4', planFor(items), true, 7);
  assert.equal((created[0] as { active: boolean }).active, true);
  assert.deepEqual(focused.slice(-2), [[7, { active: true }], ['window', 5, { focused: true }]]);
});

test('copy run: a late Add navigation that lands on the form goes on with one set Save', async t => {
  const items = [source(), listItem(42, 'AS>PP0042_Pen')];
  const form = `${ADMIN}/catalog/product_set/add/key/${FAKE_KEY}/`;
  let presses = 0, late = false;
  const { calls } = admin(t, items, {
    goSetAdd: ({ go }) => {
      presses++;
      if (presses === 1) { go(SET_GRID); return { ok: true, reason: 'menu' }; }
      if (presses === 2) { late = true; return { ok: true, reason: 'add' }; } // the page moves only later
      if (late) go(form); // press 1's navigation lands just before this injection; the real step then returns ok untouched
      return { ok: true, reason: 'add' };
    },
    fillSet: () => ({ ok: false, reason: 'Based On has no set 658. Nothing was created.' }),
  });
  const result = await runPpCopy('a5', planFor(items), true);
  assert.equal(presses, 3); assert.match(result.reason, /Based On has no set 658/);
  assert.equal(calls.filter(call => call === 'fillSet@main').length, 1);
});

test('router: COPY_PP takes the dashboard tab from the sender, never from the message', async () => {
  const { handleUiMessage } = await import('../src/entrypoints/background/routers/ui');
  const refused: any = await new Promise(resolve => handleUiMessage({ type: 'COPY_PP', requestId: 'x', plan: planFor(), confirm: true },
    { senderUrl: `${ADMIN}/catalog/product_set/index/`, senderFrameId: 0, senderTabId: 4, sendResponse: resolve } as any));
  assert.equal(refused.status, 'refused');
  const source = (await import('node:fs')).readFileSync('src/entrypoints/background/routers/ui.ts', 'utf8'); // bundled tests run from the repo root
  assert.match(source, /copyPp\(requestId, message\.plan, message\.confirm, ctx\.senderTabId\)/);
});

// Duplicate redirects to the copy's edit page (live r3 run); `landOn` is the id in that address.
function duplicateSteps(plan: PpCopyPlan, landOn: number | 'grid') {
  const gridAt = `${ADMIN}/toogas_attributesetcustomoptions/attributesetcustomoptions/index/key/${FAKE_KEY}/`;
  const editAt = (id: number | string) => `${ADMIN}/toogas_attributesetcustomoptions/attributesetcustomoptions/edit/attributesetcustomoptions_id/${id}/key/${FAKE_KEY}/`;
  return {
    goSetAdd: ({ go }: any) => { go(`${ADMIN}/catalog/product_set/add/key/${FAKE_KEY}/`); return { ok: true, reason: 'add' }; },
    fillSet: ({ go }: any) => { go(`${ADMIN}/catalog/product_set/edit/id/1110/key/${FAKE_KEY}/`); return { ok: true, reason: '' }; },
    follow: ({ go, items: rows, args }: any) => {
      if (args.action === 'duplicate') {
        rows.push(listItem(968, 'AS>PP0661_Caneca', { attribute_set_id: ['658'], option_title: 'PP_Caneca - Copy', translations: LABELS }));
        go(landOn === 'grid' ? gridAt : editAt(landOn));
      } else { assert.equal(args.entityId, '968'); go(editAt(968)); }
      return { ok: true, reason: '' };
    },
    outcome: () => ({ success: ['You saved the attribute set custom option 968'], errors: [] }),
    ready: () => ({ stage: 'ready', identity: 'matching' }),
    fillCopy: () => ({ ok: true, reason: '', filled: [] }),
    save: ({ go, items: rows }: any) => {
      const index = rows.findIndex((row: Record<string, unknown>) => row.attributesetcustomoptions_id === '968');
      rows[index] = { ...rows[index], attribute_set_name: plan.setName, attribute_set_id: ['1110'], option_title: plan.optionTitle };
      go(gridAt); return { clicked: true, label: 'Save', reason: '' };
    },
  };
}

test('copy run: Duplicate landing on the copy\'s edit page with the matching id goes on to Save', async t => {
  const items = [source(), listItem(42, 'AS>PP0042_Pen')];
  const plan = planFor(items);
  const { calls } = admin(t, items, duplicateSteps(plan, 968));
  const result = await runPpCopy('d1', plan, true);
  assert.equal(result.status, 'done', result.reason);
  assert.deepEqual(result.created, { setId: '1110', recordId: '968' });
  assert.equal(calls.filter(call => call === 'save@main').length, 1);
});

test('copy run: Duplicate landing on another record\'s edit page stops and names that copy', async t => {
  const items = [source(), listItem(42, 'AS>PP0042_Pen')];
  const plan = planFor(items);
  const { calls } = admin(t, items, duplicateSteps(plan, 970));
  const result = await runPpCopy('d2', plan, true);
  assert.equal(result.status, 'failed');
  assert.match(result.reason, /step "duplicate": Magento opened record 970 after Duplicate, but the list shows 968 as new/);
  assert.match(result.reason, /a copy of PP661 may have been created as record 970/);
  assert.deepEqual(result.created, { setId: '1110' });
  assert.equal(calls.includes('fillCopy@main') || calls.includes('save@main'), false);
});

test('copy run: Duplicate that returns to the grid still works', async t => {
  const items = [source(), listItem(42, 'AS>PP0042_Pen')];
  const plan = planFor(items);
  admin(t, items, duplicateSteps(plan, 'grid'));
  const result = await runPpCopy('d3', plan, true);
  assert.equal(result.status, 'done', result.reason);
  assert.deepEqual(result.created, { setId: '1110', recordId: '968' });
});
