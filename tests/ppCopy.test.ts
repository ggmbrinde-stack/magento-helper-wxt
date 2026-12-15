// Copy PP to a new code: pre-checks, refusals, the confirm gate, the new record by id diff, the read
// back, and the stop-on-failure path, with a stubbed helper tab. Fixture keys are fake.
import test from 'node:test';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import type { PpCopyPlan, PpListResponse } from '../src/core/messages';
import type { PpListPage } from '../src/entrypoints/background/ppList';
import { readPpListInPage } from '../src/entrypoints/background/ppList';
import { ppSavedOptions } from '../src/entrypoints/background/ppCopyPlan';
import { PP_COPY_BATCH_CAP, PP_COPY_OFF_REASON, PP_TITLE_CODE_PROBLEM, ppCopiedTo, ppCopyFinishCheck, ppCopyLeftoverSets, ppCopyBatchLost, ppCopyBatchPlan, ppCopyFromCode, ppCopyLeftovers, ppCopyMessageId, ppCopyNewRecord, ppCopyPlan, ppCopyPrefill, ppCopyReadBack, ppCopySamePlan, ppCopySetIds, ppTitleHasCode } from '../src/entrypoints/background/ppCopyPlan';
import { copyPpBatch, finishPpCopy, openPpEditHelper, runPpCopy, ppCopyBatchSettled, ppCopyBatchStatus, ppCopyTiming, startPpCopyBatch } from '../src/entrypoints/background/ppCopy';
import { ppRunWindow, setPpRunWindow } from '../src/entrypoints/background/ppRunLock';
import { PpCopyBatch, ppCopyBatchTiming, ppCopyMerge, ppCopyMergeNote, ppCopyWithTicks } from '../src/dashboard/sections/ui/PpCopyBatch';
import { h, options, render } from 'preact';
import { PP_COPY_ENABLED } from '../src/shared/flags';
import { fillPpCopyForm, fillPpSetForm, followPpListAction, goPpSetAdd, readPpCopyFields } from '../src/page/features/pp-scan/copy';
import { pressPpSave, readPpSaveOutcome } from '../src/page/features/pp-scan/save';
import { readPpReadiness } from '../src/page/features/pp-scan/readiness';
import { handleUiMessage } from '../src/entrypoints/background/routers/ui';
import { ADMIN, FAKE_KEY, listItem, listRead, optionsJson, respond } from './ppListFixture';

const okPage = (items: unknown[]): PpListPage => ({ status: 200, contentType: 'application/json', redirected: false, json: { items, totalRecords: items.length } });
const TITLE = 'Caneca nova';
const LABELS = '{"option_title":{"1":"Tipo de Personaliza\u00e7\u00e3o","2":"Customization"}}';
const source = () => listItem(661, 'AS>PP0661_Caneca', { attribute_set_id: ['658'], option_title: 'PP_Caneca', translations: LABELS });
const listOf = (items: unknown[]): PpListResponse => respond(listRead([okPage(items)]));
const planFor = (items: unknown[] = [source(), listItem(42, 'AS>PP0042_Pen')]): PpCopyPlan => ppCopyPlan(listOf(items), '661', '945', TITLE).plan!;

test('copy plan: one record with one set, a free target, usable titles', () => {
  const { plan, problems } = ppCopyPlan(listOf([source(), listItem(42, 'AS>PP0042_Pen')]), 'PP 661', '945', TITLE);
  assert.deepEqual(problems, []);
  assert.equal(plan!.setName, 'AS>PP0945_Caneca nova (PP661)'); assert.equal(plan!.optionTitle, 'PP_Caneca nova');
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
  assert.match(ppCopyLeftovers({ setId: '1110', recordId: '968' }, plan), /attribute set 1110 .* record 968 \(a copy of PP661\) is on the REAL source set 658 \(AS>PP0661_Caneca\), so every product on that set shows these options twice in the shop\. Press "Finish this copy".* Nothing was undone/);
  assert.match(ppCopyLeftovers({}, plan), /Nothing was created/);
  assert.match(ppCopyLeftovers({ setId: '1110' }, plan, { duplicate: true, copyId: '969' }), /a copy of PP661 may have been created as record 969/);
});

test('copy gate: off flag, confirm and plan are refused before any tab call', async t => {
  const globals = globalThis as Record<string, unknown>, old = globals.chrome;
  let touched = 0;
  globals.chrome = new Proxy({}, { get: () => { touched++; return undefined; } });
  t.after(() => { globals.chrome = old; });
  const unconfirmed = await runPpCopy('r2', planFor(), false);
  assert.equal(unconfirmed.status, 'refused'); assert.match(unconfirmed.reason, /confirmation/);
  assert.equal((await runPpCopy('r3', { ...planFor(), title: 7 }, true)).status, 'refused');
  assert.equal(touched, 0);
});

// A stubbed admin: one Options Grid tab, a helper tab whose address moves when a page step navigates.
function admin(t: { after: (fn: () => void) => void }, items: Array<Record<string, unknown>>, steps: Record<string, (args: any) => unknown>, opts: { stuck?: RegExp } = {}) {
  const globals = globalThis as Record<string, unknown>, old = globals.chrome;
  const grid = `${ADMIN}/toogas_attributesetcustomoptions/attributesetcustomoptions/index/key/${FAKE_KEY}/`;
  const helper = { url: '', loading: false, closed: false, active: true };
  const calls: string[] = [];
  const go = (url: string): void => { helper.url = url; helper.loading = true; };
  const names = new Map<unknown, string>([[readPpListInPage, 'list'], [goPpSetAdd, 'goSetAdd'], [fillPpSetForm, 'fillSet'], [followPpListAction, 'follow'],
    [readPpSaveOutcome, 'outcome'], [readPpReadiness, 'ready'], [readPpCopyFields, 'fields'], [fillPpCopyForm, 'fillCopy'], [pressPpSave, 'save']]);
  globals.chrome = {
    tabs: {
      query: async () => [{ id: 3, url: grid, status: 'complete' }],
      create: async ({ url }: { url: string }) => { helper.url = url; calls.push('create'); return { id: 99, windowId: 7 }; },
      get: async () => { const status = helper.loading || opts.stuck?.test(helper.url) ? 'loading' : 'complete'; helper.loading = false; return { id: 99, url: helper.url, status, active: helper.active, windowId: 7 }; },
      update: async (id: number, props: { url?: string; active?: boolean }) => {
        if (props.url) go(props.url);
        if (props.active && id === 99) { helper.active = true; calls.push('front'); }
        return { windowId: 7 };
      },
      remove: async () => { helper.closed = true; },
    },
    windows: { update: async (id: number, props: { focused?: boolean }) => { if (props.focused) calls.push(`focus ${id}`); return {}; } },
    scripting: { executeScript: async (details: { func: unknown; args?: unknown[]; world?: string }) => {
      const name = names.get(details.func) ?? 'unknown';
      calls.push(name + (details.world === 'MAIN' ? '@main' : ''));
      if (name === 'list') return [{ result: listRead([okPage(items)]) }];
      return [{ result: steps[name] ? steps[name]!({ args: details.args?.[0], go, items }) : { ok: true, reason: '' } }];
    } },
  };
  ppCopyTiming.poll = 1; ppCopyTiming.wait = 300; ppCopyTiming.click = 40; ppCopyTiming.form = 300;
  t.after(() => { globals.chrome = old; ppCopyTiming.poll = 150; ppCopyTiming.wait = 45_000; ppCopyTiming.click = 8_000; ppCopyTiming.form = 120_000; });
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
  assert.match(result.reason, /step "duplicate": 2 new records/); assert.match(result.reason, /attribute set 1110 \(AS>PP0945_Caneca nova \(PP661\)\) was created/);
  assert.match(result.reason, /a copy of PP661 may have been created/);
  assert.match(result.reason, /every product on that set shows these options twice in the shop: delete it, or move it to set 1110 by hand/);
  assert.match(result.shopWarning ?? '', /^A copy of PP661 may be live on the real source set 658 \(AS>PP0661_Caneca\)/);
  assert.equal(result.rescue, undefined);
  assert.equal(calls.includes('save@main'), false);
});

test('copy run: set, Duplicate, relink and Save, then a passing read back', async t => {
  const items = [source(), listItem(42, 'AS>PP0042_Pen')];
  const plan = planFor(items);
  const gridAt = `${ADMIN}/toogas_attributesetcustomoptions/attributesetcustomoptions/index/key/${FAKE_KEY}/`;
  const { calls, helper } = admin(t, items, {
    goSetAdd: ({ go }) => { go(`${ADMIN}/catalog/product_set/add/key/${FAKE_KEY}/`); return { ok: true, reason: 'add' }; },
    fillSet: ({ go, args }) => { assert.deepEqual({ ...args, readyWait: 0 }, { setName: 'AS>PP0945_Caneca nova (PP661)', baseSetId: '658', baseSetName: 'AS>PP0661_Caneca', targetCode: '945', sourceCode: '661', readyWait: 0 });
      go(`${ADMIN}/catalog/product_set/edit/id/1110/key/${FAKE_KEY}/`); return { ok: true, reason: '' }; },
    follow: ({ go, items: rows, args }) => {
      if (args.action === 'duplicate') { assert.equal(args.entityId, '661'); rows.push(listItem(968, 'AS>PP0661_Caneca', { attribute_set_id: ['658'], option_title: 'PP_Caneca - Copy', translations: LABELS })); go(gridAt); }
      else { assert.equal(args.entityId, '968'); go(`${ADMIN}/toogas_attributesetcustomoptions/attributesetcustomoptions/edit/attributesetcustomoptions_id/968/key/${FAKE_KEY}/`); }
      return { ok: true, reason: '' };
    },
    outcome: () => ({ success: ['You saved the attribute set custom option 968'], errors: [] }),
    ready: () => ({ stage: 'ready', identity: 'matching' }),
    fillCopy: ({ args }) => { assert.deepEqual(args, { entityId: '968', setId: '1110', setName: plan.setName, optionTitle: 'PP_Caneca nova', expect: { setId: '658', title: 'PP_Caneca - Copy' } }); return { ok: true, reason: '', filled: [] }; },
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
  // User decision 2026-12-15: the pre-check read gives the ids before Duplicate. Three full reads: the pre-check,
  // the list Duplicate came back to, and the read back; none between the set and Duplicate.
  assert.equal(calls.filter(call => call === 'list').length, 3, calls.join(','));
  assert.equal(calls.slice(calls.indexOf('fillSet@main'), calls.indexOf('follow')).includes('list'), false, 'no read before Duplicate');
  assert.equal(helper.closed, true);
});

test('copy run: a record someone else adds between the pre-check and Duplicate counts as new, so the copy stops', async t => {
  const items = [source(), listItem(42, 'AS>PP0042_Pen')];
  const gridAt = `${ADMIN}/toogas_attributesetcustomoptions/attributesetcustomoptions/index/key/${FAKE_KEY}/`;
  const { calls } = admin(t, items, {
    goSetAdd: ({ go }) => { go(`${ADMIN}/catalog/product_set/add/key/${FAKE_KEY}/`); return { ok: true, reason: 'add' }; },
    // Meanwhile a colleague saves another record.
    fillSet: ({ go, items: rows }) => { rows.push(listItem(970, 'AS>PP0050_Other')); go(`${ADMIN}/catalog/product_set/edit/id/1110/key/${FAKE_KEY}/`); return { ok: true, reason: '' }; },
    follow: ({ go, items: rows }) => { rows.push(listItem(968, 'AS>PP0661_Caneca', { attribute_set_id: ['658'], option_title: 'PP_Caneca - Copy', translations: LABELS })); go(gridAt); return { ok: true, reason: '' }; },
    outcome: () => ({ success: ['You saved the attribute set custom option 968'], errors: [] }),
  });
  const result = await runPpCopy('r6b', planFor(items), true);
  assert.equal(result.status, 'failed');
  assert.match(result.reason, /step "duplicate": 2 new records/);
  assert.deepEqual(result.created, { setId: '1110' }, 'no copy is taken as ours');
  assert.equal(calls.includes('save@main'), false, 'nothing is saved');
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
  assert.match(result.reason, /a new attribute set \(AS>PP0945_Caneca nova \(PP661\)\) may have been created/);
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

test('router: COPY_PP is no longer answered (a single copy is a batch of one row)', () => {
  let answered = false;
  const handled = handleUiMessage({ type: 'COPY_PP', requestId: 'x', plan: planFor(), confirm: true } as any,
    { senderUrl: 'chrome-extension://fixture/dashboard.html', sendResponse: () => { answered = true; } } as any);
  assert.equal(handled, false); assert.equal(answered, false);
  const source = readFileSync('src/entrypoints/background/routers/ui.ts', 'utf8'); // bundled tests run from the repo root
  assert.doesNotMatch(source, /'COPY_PP'|copyPp\(/);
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
  // The id may end the path, as readPpCopyFields allows: a Duplicate landing the wait passed is filled too.
  for (const [name, url, ok] of [
    ['filled with the id at the end of the path', edit.replace(/\/968\/.*$/, '/968'), true],
    ['filled with the id at the end and a slash', edit.replace(/\/968\/.*$/, '/968/'), true],
    ['a longer id at the end is refused', edit.replace(/\/968\/.*$/, '/9680'), false],
  ] as const) {
    await t.test(name, async st => {
      const sets = field('attribute_set_id', ['658'], { options: [{ value: '658' }, { label: 'PP', value: [{ value: '1110' }] }] }), title = field('option_title', 'PP_Caneca - Copy');
      await onPage(st, url, '<!doctype html><body></body>', registry([sets, title]));
      const result = fillPpCopyForm(args);
      assert.equal(result.ok, ok, result.reason);
      if (ok) assert.deepEqual(sets.value(), ['1110']);
      else { assert.match(result.reason, /not on record 968\. Nothing was saved/); assert.deepEqual(sets.value(), ['658']); assert.equal(title.value(), 'PP_Caneca - Copy'); }
    });
  }
  // The 2026-12-10 checks: only the untouched copy, and only a set offered under the planned name.
  const guarded = { ...args, setName: 'AS>PP0945_Caneca nova (PP661)', expect: { setId: '658', title: 'PP_Caneca - Copy' } };
  const offered = [{ value: '658', label: 'AS>PP0661_Caneca' }, { value: '1110', label: 'AS>PP0945_Caneca nova (PP661)' }];
  for (const [name, set, named, labels, why] of [
    ['moved copy', ['1110'], 'PP_Caneca - Copy', offered, /not the untouched copy \(set 1110/],
    ['two sets', ['658', '1070'], 'PP_Caneca - Copy', offered, /not the untouched copy/],
    ['renamed copy', ['658'], 'PP_Caneca', offered, /not the untouched copy .*title "PP_Caneca"/],
    ['set named otherwise', ['658'], 'PP_Caneca - Copy', [offered[0], { value: '1110', label: 'AS>PP0945_Outro' }], /Set 1110 is not named "AS>PP0945_Caneca nova \(PP661\)"/],
  ] as const) {
    await t.test(name, async st => {
      const sets = field('attribute_set_id', [...set], { options: labels }), title = field('option_title', named);
      await onPage(st, edit, '<!doctype html><body></body>', registry([sets, title]));
      const result = fillPpCopyForm(guarded);
      assert.equal(result.ok, false); assert.match(result.reason, why);
      assert.deepEqual([sets.value(), title.value()], [[...set], named], 'nothing was filled');
    });
  }
  await t.test('guarded and filled', async st => {
    const sets = field('attribute_set_id', ['658'], { options: offered }), title = field('option_title', 'PP_Caneca - Copy');
    await onPage(st, edit, '<!doctype html><body></body>', registry([sets, title]));
    assert.deepEqual(fillPpCopyForm(guarded), { ok: true, reason: '', filled: ['attribute set', 'title'] });
    assert.deepEqual(sets.value(), ['1110']);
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
  assert.match(result.reason, /step "duplicate": Magento named record 968, but opened record 970 after Duplicate\. Not guessed/);
  assert.match(result.reason, /a copy of PP661 may have been created as record 970/);
  assert.deepEqual(result.created, { setId: '1110' });
  assert.equal(result.rescue, undefined, 'no Finish for a record that is not surely the copy');
  assert.match(result.reason, /may have been created as record 970 or 968/);
  assert.match(result.shopWarning ?? '', /find "PP_Caneca - Copy" on set 658 \(record 970 or 968\) and delete it, or move it to set 1110 by hand/);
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

// Batch copy: the whole list is pre-checked, confirmed once, then the unchanged single copy runs per row.
const pen = (id: number, code: string) => listItem(id, `AS>PP${code.padStart(4, '0')}_Pen ${code}`, { attribute_set_id: [String(id + 1000)], option_title: `PP_Pen ${code}` });
const batchItems = () => [source(), pen(70, '70'), pen(80, '80')];
const rowsOf = (...pairs: Array<[string, string]>) => pairs.map(([sourceCode, targetCode]) => ({ sourceCode, targetCode, title: `T ${targetCode}` }));
const batchPlans = (...pairs: Array<[string, string]>) => ppCopyBatchPlan(listOf(batchItems()), rowsOf(...pairs)).plans!;

test('batch pre-check: every row passes, or nothing starts and the bad rows say why', () => {
  const ok = ppCopyBatchPlan(listOf(batchItems()), rowsOf(['661', '945'], ['70', '946'], ['80', '947']));
  assert.deepEqual(ok.problems, [[], [], []]);
  assert.deepEqual(ok.plans!.map(plan => `${plan.sourceCode}>${plan.targetCode}`), ['661>945', '70>946', '80>947']);
  const bad = (items: unknown[], ...pairs: Array<[string, string]>) => {
    const result = ppCopyBatchPlan(listOf(items), rowsOf(...pairs));
    assert.equal(result.plans, undefined); return result.problems;
  };
  const twice = bad(batchItems(), ['661', '945'], ['70', '945'], ['80', '947']);
  assert.match(twice[0]!.join(' '), /PP945 is the new code of more than one row/); assert.match(twice[1]!.join(' '), /more than one row/); assert.deepEqual(twice[2], []);
  const chained = bad(batchItems(), ['661', '70'], ['70', '946']);
  assert.match(chained[0]!.join(' '), /PP70 is the source of another row/);
  const guarded = bad(batchItems(), ['661', '945'], ['429', '946'], ['80', '601']);
  assert.deepEqual(guarded[0], []); assert.match(guarded[1]!.join(' '), /PP429 is protected/); assert.match(guarded[2]!.join(' '), /PP601 is protected/);
  const taken = bad([...batchItems(), listItem(950, 'AS>PP0950_X')], ['661', '945'], ['70', '950']);
  assert.match(taken[1]!.join(' '), /PP950 already has a Magento record/);
  assert.deepEqual(ppCopyBatchPlan(listOf(batchItems()), []), { problems: [] });
});

// Only the list read: one Options Grid tab that answers with `items`.
function listTab(t: { after: (fn: () => void) => void }, items: unknown[]) {
  const globals = globalThis as Record<string, unknown>, old = globals.chrome;
  const grid = `${ADMIN}/toogas_attributesetcustomoptions/attributesetcustomoptions/index/key/${FAKE_KEY}/`;
  globals.chrome = { tabs: { query: async () => [{ id: 3, url: grid, status: 'complete' }] },
    scripting: { executeScript: async () => [{ result: listRead([okPage(items)]) }] } };
  t.after(() => { globals.chrome = old; });
}
type Stub = { log: string[]; copy: typeof runPpCopy; release: (i: number) => void };
// A stand-in for the single copy that logs start and end, and waits for `release` when asked.
function stubCopy(fail: Record<number, string> = {}, hold: number[] = []): Stub {
  const log: string[] = [], gates = new Map<number, () => void>();
  let n = 0;
  const copy = (async (id: string, plan: PpCopyPlan) => {
    const i = ++n; log.push(`start ${plan.sourceCode}>${plan.targetCode}`);
    if (hold.includes(i)) await new Promise<void>(resolve => gates.set(i, resolve));
    await Promise.resolve(); log.push(`end ${plan.sourceCode}>${plan.targetCode}`);
    return fail[i]
      ? { source: 'magento-pp-copy', requestId: id, status: 'failed', reason: fail[i]!, steps: [], created: { setId: '1110' } }
      : { source: 'magento-pp-copy', requestId: id, status: 'done', reason: 'ok', steps: [], created: { setId: String(2000 + i), recordId: String(3000 + i) } };
  }) as typeof runPpCopy;
  return { log, copy, release: i => gates.get(i)?.() };
}

test('batch gate: off flag, confirmation and an incomplete list are refused before any tab call', async t => {
  const globals = globalThis as Record<string, unknown>, old = globals.chrome;
  let touched = 0;
  globals.chrome = new Proxy({}, { get: () => { touched++; return undefined; } });
  t.after(() => { globals.chrome = old; });
  const plans = batchPlans(['661', '945']);
  const gate = await copyPpBatch('b0', plans, false);
  if (PP_COPY_ENABLED) assert.match(gate.reason, /confirmation of the whole list/); else assert.equal(gate.status, 'off');
  const stub = stubCopy();
  assert.match((await startPpCopyBatch('b1', plans, false, undefined, stub.copy)).reason, /confirmation of the whole list/);
  assert.equal((await startPpCopyBatch('b2', [], true, undefined, stub.copy)).status, 'refused');
  assert.equal((await startPpCopyBatch('b3', [{ ...plans[0]!, title: 7 }], true, undefined, stub.copy)).status, 'refused');
  assert.equal((await startPpCopyBatch('b4', plans[0], true, undefined, stub.copy)).status, 'refused');
  assert.equal(touched, 0); assert.deepEqual(stub.log, []);
});

test('batch run: a row that fails the fresh pre-check means no copy starts', async t => {
  const plans = batchPlans(['661', '945'], ['70', '946']);
  listTab(t, [...batchItems(), listItem(946, 'AS>PP0946_Taken')]);
  const stub = stubCopy();
  const answer = await startPpCopyBatch('b5', plans, true, undefined, stub.copy);
  await ppCopyBatchSettled();
  assert.equal(answer.status, 'refused'); assert.match(answer.reason, /no copy started/);
  assert.equal(answer.rows[0]!.problems, undefined); assert.match(answer.rows[1]!.problems!.join(' '), /PP946 already has a Magento record/);
  assert.deepEqual(answer.rows.map(row => row.state), ['not-started', 'not-started']);
  assert.deepEqual(stub.log, []);
});

test('batch run: strictly one after another, in the confirmed order', async t => {
  const plans = batchPlans(['661', '945'], ['70', '946'], ['80', '947']);
  listTab(t, batchItems());
  const stub = stubCopy();
  const answer = await startPpCopyBatch('b6', plans, true, 7, stub.copy);
  assert.equal(answer.status, 'running'); assert.match(answer.reason, /Copying 1 of 3/);
  await ppCopyBatchSettled();
  assert.deepEqual(stub.log, ['start 661>945', 'end 661>945', 'start 70>946', 'end 70>946', 'start 80>947', 'end 80>947']);
  const status = ppCopyBatchStatus();
  assert.equal(status.status, 'done'); assert.equal(status.requestId, 'b6'); assert.match(status.reason, /All 3 copies are done/);
  assert.deepEqual(status.rows.map(row => [row.state, row.created.recordId, row.created.setId]), [['done', '3001', '2001'], ['done', '3002', '2002'], ['done', '3003', '2003']]);
});

test('batch run: the first failure stops the batch; later rows are not started and nothing is undone', async t => {
  const plans = batchPlans(['661', '945'], ['70', '946'], ['80', '947']);
  listTab(t, batchItems());
  const why = 'Stopped at step "duplicate": No new record appeared. In Magento: attribute set 1110 (AS>PP0946_T 946) was created; a copy of PP70 may have been created as record 970: check the Options Grid. Nothing was undone.';
  const stub = stubCopy({ 2: why });
  await startPpCopyBatch('b7', plans, true, undefined, stub.copy);
  await ppCopyBatchSettled();
  assert.deepEqual(stub.log, ['start 661>945', 'end 661>945', 'start 70>946', 'end 70>946']);
  const status = ppCopyBatchStatus();
  assert.equal(status.status, 'failed'); assert.match(status.reason, /Stopped at row 2 of 3 \(PP70 to PP946\)\. 1 row\(s\) after it were not started\. Nothing was undone\./);
  assert.deepEqual(status.rows.map(row => row.state), ['done', 'failed', 'not-started']);
  assert.match(status.rows[1]!.detail, /may have been created as record 970/); assert.deepEqual(status.rows[1]!.created, { setId: '1110' });
});

test('batch lock: one batch at a time, and no second start while the first is checking or running', async t => {
  const plans = batchPlans(['661', '945'], ['70', '946']);
  listTab(t, batchItems());
  const stub = stubCopy({}, [1]);
  const first = startPpCopyBatch('b8', plans, true, undefined, stub.copy);
  const during = await startPpCopyBatch('b9', plans, true, undefined, stub.copy); // while the first reads the list
  assert.equal(during.status, 'refused'); assert.match(during.reason, /Another copy is running/);
  assert.equal((await first).status, 'running');
  for (let i = 0; i < 5; i++) await Promise.resolve();
  const running = await startPpCopyBatch('b10', plans, true, undefined, stub.copy); // while row 1 is copying
  assert.equal(running.status, 'refused');
  assert.equal(ppCopyBatchStatus().requestId, 'b8'); assert.equal(ppCopyBatchStatus().rows[0]!.state, 'running');
  stub.release(1);
  await ppCopyBatchSettled();
  assert.equal(ppCopyBatchStatus().status, 'done');
  assert.deepEqual(stub.log, ['start 661>945', 'end 661>945', 'start 70>946', 'end 70>946']);
  const stub2 = stubCopy();
  assert.equal((await startPpCopyBatch('b11', batchPlans(['80', '948']), true, undefined, stub2.copy)).status, 'running');
  await ppCopyBatchSettled();
});

test('batch run: each row is the real single copy (one row through the stubbed admin)', async t => {
  const items = [source(), listItem(42, 'AS>PP0042_Pen')];
  const plan = planFor(items);
  admin(t, items, duplicateSteps(plan, 'grid'));
  const answer = await startPpCopyBatch('b12', [plan], true);
  assert.equal(answer.status, 'running');
  await ppCopyBatchSettled();
  const status = ppCopyBatchStatus();
  assert.equal(status.status, 'done', status.rows[0]?.detail ?? '');
  assert.deepEqual(status.rows[0]!.created, { setId: '1110', recordId: '968' });
});

test('router: COPY_PP_BATCH and its status read answer only the extension dashboard', async t => {
  const globals = globalThis as Record<string, unknown>, old = globals.chrome;
  let touched = 0;
  globals.chrome = new Proxy({}, { get: (_target, key) => { if (key === 'runtime') return { getURL: () => 'chrome-extension://fixture/dashboard.html' }; touched++; return undefined; } });
  t.after(() => { globals.chrome = old; });
  for (const message of [{ type: 'COPY_PP_BATCH', requestId: 'x', plans: batchPlans(['661', '945']), confirm: true }, { type: 'READ_PP_COPY_BATCH' }]) {
    const response: any = await new Promise(resolve => handleUiMessage(message as any, { senderUrl: `${ADMIN}/dashboard/`, sendResponse: resolve } as any));
    assert.equal(response.status, 'refused'); assert.equal(response.source, 'magento-pp-copy-batch');
  }
  assert.equal(touched, 0);
  const text = (await import('node:fs')).readFileSync('src/entrypoints/background/routers/ui.ts', 'utf8'); // bundled tests run from the repo root
  assert.match(text, /copyPpBatch\(requestId, message\.plans, message\.confirm, ctx\.senderTabId\)/);
});

test('batch panel: empty, rows from the ticks, blocked rows, then the summary and one confirmation', async t => {
  const ui = await panel(t, () => listOf(batchItems()));
  await ui.show([]);
  assert.match(ui.text(), /No rows yet/);
  await ui.show(['661', '429']);
  assert.equal(ui.root.querySelectorAll('tbody tr').length, 2);
  ui.type('New code for PP661', '945'); ui.type('New code for PP429', '946'); await ui.flush();
  ui.button('Check the rows').click(); await ui.flush();
  assert.match(ui.text(), /Blocked: fix the rows/); assert.match(ui.text(), /PP429 is protected/);
  assert.equal(ui.button('Copy '), undefined);
  await ui.show(['661', '70']);
  ui.type('New code for PP70', '946'); await ui.flush();
  ui.button('Check the rows').click(); await ui.flush();
  assert.match(ui.text(), /Every row passed/);
  assert.match(ui.text(), /PP661 to PP945: set AS>PP0945_Caneca/); assert.match(ui.text(), /PP70 to PP946: set AS>PP0946_Pen 70/);
  assert.equal(/switched off/.test(ui.text()), !PP_COPY_ENABLED);
  assert.equal(ui.button('Copy 2 PPs').disabled, true); // until the whole list is confirmed
  const confirm = ui.root.querySelector('label.db-pair input');
  confirm.click(); await ui.flush();
  assert.equal(ui.button('Copy 2 PPs').disabled, !PP_COPY_ENABLED);
  assert.deepEqual(ui.sent.filter(type => type === 'READ_PP_LIST'), ['READ_PP_LIST', 'READ_PP_LIST']);
  assert.equal(ui.sent[0], 'READ_PP_COPY_BATCH');
});

const ppCopyBatchStatusNone = { source: 'magento-pp-copy-batch', requestId: '', status: 'none', reason: 'No batch copy has run since the extension started.', rows: [] };

test('batch pre-check: the same source on two rows is refused (N4)', () => {
  const result = ppCopyBatchPlan(listOf(batchItems()), rowsOf(['661', '945'], ['661', '946'], ['70', '947']));
  assert.equal(result.plans, undefined);
  assert.match(result.problems[0]!.join(' '), /PP661 is the source of more than one row/);
  assert.match(result.problems[1]!.join(' '), /PP661 is the source of more than one row/);
  assert.deepEqual(result.problems[2], []);
});

test('batch cap: more than the cap is refused before any tab call (N3)', async t => {
  const globals = globalThis as Record<string, unknown>, old = globals.chrome;
  let touched = 0;
  globals.chrome = new Proxy({}, { get: () => { touched++; return undefined; } });
  t.after(() => { globals.chrome = old; });
  const one = batchPlans(['661', '945'])[0]!;
  const many = Array.from({ length: PP_COPY_BATCH_CAP + 1 }, (_, i) => ({ ...one, targetCode: String(900 + i) }));
  const stub = stubCopy();
  const answer = await startPpCopyBatch('c1', many, true, undefined, stub.copy);
  assert.equal(answer.status, 'refused'); assert.equal(PP_COPY_BATCH_CAP, 10);
  assert.match(answer.reason, /11 rows are in the batch. A batch copies at most 10\. Nothing was started\./);
  assert.equal(touched, 0); assert.deepEqual(stub.log, []);
});

test('batch lost: the copying row becomes unknown with what to check; others keep their state (N1)', () => {
  const lost = ppCopyBatchLost({ source: 'magento-pp-copy-batch', requestId: 'b', status: 'running', reason: 'Copying 2 of 3.', rows: [
    { sourceCode: '661', targetCode: '945', state: 'done', detail: 'ok', created: { setId: '2001', recordId: '3001' } },
    { sourceCode: '70', targetCode: '46', state: 'running', detail: '', created: {} },
    { sourceCode: '80', targetCode: '947', state: 'not-started', detail: '', created: {} },
  ] });
  assert.equal(lost.status, 'failed'); assert.match(lost.reason, /status was lost/);
  assert.deepEqual(lost.rows.map(row => row.state), ['done', 'unknown', 'not-started']);
  assert.match(lost.rows[1]!.detail, /a copy of PP70 and Stores > Attribute Set for a set named AS>PP0046_/);
});

// The panel against a stubbed runtime: `answer` decides each reply by message type.
async function panel(t: { after: (fn: () => void) => void }, answer: (type: string) => unknown) {
  // @ts-expect-error - untyped transitive dependency
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<!doctype html><body><div id="root"></div></body>', { url: 'https://fixture.test/dashboard.html' });
  const globals = globalThis as Record<string, unknown>, saved: Record<string, unknown> = {};
  const keys = ['window', 'document', 'Event', 'HTMLElement', 'Node'];
  for (const key of [...keys, 'chrome']) saved[key] = globals[key];
  for (const key of keys) globals[key] = dom.window[key];
  const sent: string[] = [], payloads: any[] = [];
  globals.chrome = { runtime: { sendMessage: async (message: { type: string }) => { sent.push(message.type); payloads.push(message); return answer(message.type); } } };
  const root = dom.window.document.getElementById('root');
  ppCopyBatchTiming.poll = 5;
  // Effects run in the next task, as act() would, not on Preact's 35 ms fallback timer (jsdom has no
  // requestAnimationFrame), which raced the flush loop: it lost on Linux CI, where timers are fast.
  const raf = options.requestAnimationFrame;
  options.requestAnimationFrame = (callback: () => void) => { setTimeout(callback, 0); };
  t.after(() => { render(null, root); options.requestAnimationFrame = raf; for (const key of Object.keys(saved)) globals[key] = saved[key]; dom.window.close(); ppCopyBatchTiming.poll = 1000; });
  const flush = async (n = 10) => { for (let i = 0; i < n; i++) await new Promise(resolve => setTimeout(resolve, 0)); };
  const field = (label: string): any => root.querySelector(`input[aria-label="${label}"]`)
    ?? [...root.querySelectorAll('label')].find((item: any) => item.querySelector(':scope > span')?.textContent === label)?.querySelector('input');
  const type = (label: string, value: string) => {
    const input = field(label);
    input.value = value; input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  };
  const button = (name: string) => [...root.querySelectorAll('button')].find((item: any) => item.textContent.startsWith(name)) as any;
  const received: Array<[number, string]> = [];
  const show = async (ticked: string[], incoming?: { id: number; rows: Array<{ sourceCode: string; targetCode: string; title: string }> }, extra: { enabled?: boolean } = {}) => {
    render(h(PpCopyBatch, { onPreview: () => '', ticked, ...extra, ...(incoming ? { incoming, onReceived: (id: number, note: string) => { received.push([id, note]); } } : {}) }), root); await flush();
  };
  // For the progress poll, which runs on its own timer: wait for the condition, bounded, never a fixed sleep.
  const until = async (done: () => boolean, ms = 2000) => { const end = Date.now() + ms; while (!done() && Date.now() < end) await flush(1); await flush(); assert.ok(done(), 'condition not reached in time'); };
  return { root, sent, payloads, received, flush, field, type, button, show, until, text: () => root.textContent as string };
}

test('batch panel: a reopened dashboard follows the running batch, and a lost status marks the row unknown (N1, N2)', async t => {
  const running = { source: 'magento-pp-copy-batch', requestId: 'b20', status: 'running', reason: 'Copying 2 of 2.', rows: [
    { sourceCode: '661', targetCode: '945', state: 'done', detail: 'ok', created: { setId: '2001', recordId: '3001' } },
    { sourceCode: '70', targetCode: '946', state: 'running', detail: '', created: {} },
  ] };
  let reads = 0, lost = false;
  const ui = await panel(t, type => type === 'READ_PP_COPY_BATCH' ? (++reads, lost ? ppCopyBatchStatusNone : running) : null);
  // Preact runs effects after paint (a 100 ms timer in jsdom).
  await ui.show([]);
  assert.match(ui.text(), /Copying 2 of 2/); assert.match(ui.text(), /PP661 to PP945: done, record 3001 on set 2001/);
  assert.equal(ui.button('Preview PP945'), undefined); // not while the batch runs
  await ui.until(() => reads >= 2); // the mount read, then the poll
  lost = true;
  await ui.until(() => /status was lost/.test(ui.text()));
  assert.match(ui.text(), /1 of 2 done\. The batch status was lost/);
  assert.match(ui.text(), /PP70 to PP946: Unknown: the batch status was lost while this row was copying/);
  assert.doesNotMatch(ui.text(), /copying now/);
  assert.ok(ui.button('Preview PP945'));
});

test('batch panel: over the cap nothing can be checked; duplicate ticks keep distinct rows (N3, N4)', async t => {
  const ui = await panel(t, type => type === 'READ_PP_LIST' ? listOf(batchItems()) : null);
  const eleven = Array.from({ length: 11 }, (_, i) => String(100 + i));
  await ui.show(eleven);
  assert.match(ui.text(), /11 rows are in the batch. A batch copies at most 10\./);
  assert.equal(ui.button('Check the rows').disabled, true);
  await ui.show(['661', '661']);
  assert.equal(ui.root.querySelectorAll('tbody tr').length, 2);
  ui.type('New code for PP661', '945'); await ui.flush();
  ui.button('Check the rows').click(); await ui.flush();
  assert.match(ui.text(), /PP661 is the source of more than one row/);
  assert.deepEqual(ui.sent.filter(type => type === 'READ_PP_LIST'), ['READ_PP_LIST']);
});

// Typed rows: an old PP code typed by hand (it may exist only in Magento), checked like a ticked row.
async function typedPanel(t: { after: (fn: () => void) => void }, ticked: string[]) {
  const ui = await panel(t, type => type === 'READ_PP_LIST' ? listOf(batchItems()) : null);
  await ui.show(ticked);
  const addRow = async (from: string, to: string) => {
    ui.type('Old PP code', from); ui.type('New PP code', to); await ui.flush();
    ui.button('Add row').click(); await ui.flush();
  };
  const check = async () => { ui.button('Check the rows').click(); await ui.flush(); };
  return { ...ui, addRow, check };
}

test('batch panel: a typed row with no tick passes the same check, with no Notion read', async t => {
  const ui = await typedPanel(t, []);
  assert.match(ui.text(), /No rows yet\. Add one, tick PPs in the catalogue list, or send from the Migration list\./);
  await ui.addRow('PP 70', '946');
  assert.equal(ui.root.querySelectorAll('tbody tr').length, 1);
  assert.equal((ui.root.querySelector('input[aria-label="New code for PP70"]') as any).value, '946');
  await ui.check();
  assert.match(ui.text(), /Every row passed/); assert.match(ui.text(), /PP70 to PP946: set AS>PP0946_Pen 70/);
  assert.deepEqual(ui.sent, ['READ_PP_COPY_BATCH', 'READ_PP_LIST']);
});

test('batch panel: ticked and typed rows mix; typed rows stay when the ticks change and can be removed', async t => {
  const ui = await typedPanel(t, ['661']);
  ui.type('New code for PP661', '945'); await ui.flush();
  await ui.addRow('70', '946');
  await ui.check();
  assert.match(ui.text(), /Every row passed/);
  assert.match(ui.text(), /PP661 to PP945[\s\S]*PP70 to PP946/);
  await ui.show([]);
  assert.equal(ui.root.querySelectorAll('tbody tr').length, 1); assert.match(ui.text(), /Remove PP70/);
  ui.button('Remove PP70').click(); await ui.flush();
  assert.equal(ui.root.querySelectorAll('tbody tr').length, 0);
});

test('batch panel: a typed copy of a ticked source, and typed 429/601, are refused', async t => {
  const ui = await typedPanel(t, ['661']);
  ui.type('New code for PP661', '945'); await ui.flush();
  await ui.addRow('661', '946');
  await ui.check();
  assert.match(ui.text(), /Blocked: fix the rows/); assert.match(ui.text(), /PP661 is the source of more than one row/);
  ui.button('Remove PP661').click(); await ui.flush();
  await ui.addRow('429', '947'); await ui.addRow('70', '601');
  await ui.check();
  assert.match(ui.text(), /PP429 is protected/); assert.match(ui.text(), /PP601 is protected/);
  assert.equal(ui.button('Copy '), undefined);
  ui.type('Old PP code', 'abc'); await ui.flush(); ui.button('Add row').click(); await ui.flush();
  assert.match(ui.text(), /Enter the old PP code as digits/);
});

test('batch panel: the cap counts typed rows', async t => {
  const ui = await typedPanel(t, Array.from({ length: 10 }, (_, i) => String(100 + i)));
  assert.equal(ui.button('Check the rows').disabled, false);
  await ui.addRow('70', '946');
  assert.match(ui.text(), /11 rows are in the batch. A batch copies at most 10\./);
  assert.equal(ui.button('Check the rows').disabled, true);
});

// The merged card (r4 layout): one card, marked as changing Magento, top-down steps, a single copy is a one-row batch.
test('copy card: its own card marked "Changes Magento", steps top down, no separate single panel', async t => {
  const ui = await typedPanel(t, []);
  const card = ui.root.querySelector('section.db-card');
  assert.equal(card.querySelector('.db-card-head h2').textContent, 'Copy PPs to new codes');
  assert.equal(card.querySelector('.db-card-head .db-badge').textContent, 'Changes Magento');
  assert.deepEqual([...card.querySelectorAll('h3')].map((item: any) => item.textContent), ['1. Add a row', '2. Rows (0 of at most 10)', '3. Check the rows']);
  assert.deepEqual([...card.querySelectorAll('label.db-field > span')].map((item: any) => item.textContent), ['Old PP code', 'New PP code', 'New title']);
  assert.match(ui.text(), /No rows yet\. Add one, tick PPs in the catalogue list, or send from the Migration list\./);
  assert.deepEqual([...card.querySelectorAll('label.mhx-field--code > span')].map((item: any) => item.textContent), ['Old PP code', 'New PP code']);
  const css = readFileSync('src/ui/toolkit.css', 'utf8');
  assert.match(css, /label\.mhx-field--code input \{\s*width: 9ch;/);
  const preview = (await import('node:fs')).readFileSync('src/dashboard/sections/ui/PpPreview.tsx', 'utf8'); // bundled tests run from the repo root
  assert.doesNotMatch(preview, /<PpCopy\b(?!Batch)|from '\.\/PpCopy'/);
  assert.ok(preview.indexOf('<PpCopyBatch') < preview.indexOf('Diagnostics and details'));
});

test('copy card: one typed row with its title is a single copy, planned exactly as the single copy plans it', async t => {
  const ui = await typedPanel(t, []);
  ui.type('Old PP code', '661'); ui.type('New PP code', '945'); ui.type('New title', TITLE); await ui.flush();
  ui.button('Add row').click(); await ui.flush();
  assert.equal(ui.field('Old PP code').value, '');
  assert.equal(ui.field(`New title for PP661`).value, TITLE);
  await ui.check();
  assert.match(ui.text(), /4\. Confirm and copy/);
  assert.match(ui.text(), /PP661 to PP945: set AS>PP0945_Caneca nova \(PP661\) \(Based On 658\), copy of record 661, title PP_Caneca nova\./);
  assert.equal(ui.button('Copy 1 PP').disabled, true); // until the list is confirmed
  // The same plan, through the background batch, runs the unchanged single copy end to end.
  const items = [source(), listItem(42, 'AS>PP0042_Pen')];
  const one = ppCopyBatchPlan(listOf(items), [{ sourceCode: '661', targetCode: '945', title: TITLE }]).plans!;
  assert.equal(one.length, 1); assert.equal(ppCopySamePlan(one[0]!, planFor(items)), true);
  admin(t, items, duplicateSteps(one[0]!, 'grid'));
  assert.equal((await startPpCopyBatch('r4', one, true)).status, 'running');
  await ppCopyBatchSettled();
  assert.equal(ppCopyBatchStatus().status, 'done');
  assert.deepEqual(ppCopyBatchStatus().rows[0]!.created, { setId: '1110', recordId: '968' });
});

test('copy card: "Fill the title from the source" fills that row only', async t => {
  const ui = await typedPanel(t, []);
  await ui.addRow('70', '946'); await ui.addRow('80', '947');
  ui.button('Fill the title from the source').click(); await ui.flush();
  assert.equal(ui.field('New title for PP70').value, 'Pen 70'); assert.equal(ui.field('New title for PP80').value, '');
  assert.match(ui.text(), /Title of PP70 filled from the source/);
});

test('copy card: a tick changed while the rows are being checked waits, then resets the check (B4)', async t => {
  let release: (value: unknown) => void = () => {};
  const ui = await panel(t, type => type === 'READ_PP_LIST' ? new Promise(resolve => { release = resolve; }) : null);
  await ui.show(['661']);
  ui.type('New code for PP661', '945'); await ui.flush();
  ui.button('Check the rows').click(); await ui.flush();
  assert.equal(ui.button('Check the rows').disabled, true);
  await ui.show(['661', '70']); // ticked during the read
  assert.equal(ui.root.querySelectorAll('tbody tr').length, 1);
  assert.equal(ui.field('New code for PP661').disabled, true);
  release(listOf(batchItems())); await ui.flush();
  assert.equal(ui.root.querySelectorAll('tbody tr').length, 2);
  assert.equal(ui.field('New code for PP661').value, '945');
  assert.doesNotMatch(ui.text(), /4\. Confirm and copy/); // the answer was for one row, so it is not offered
});

// Part 2: rows sent from the Migration list only fill the copy card; its Check and confirmation stay the only gate.
const sentRow = (sourceCode: string, targetCode: string, title = `Sent ${targetCode}`) => ({ sourceCode, targetCode, title });

test('migration send: rows are added once per old code, a repeat updates the row, the cap still holds', () => {
  const first = ppCopyMerge([{ sourceCode: '70', targetCode: '', title: '' }], [sentRow('661', '1000'), sentRow('70', '1001')]);
  assert.deepEqual(first.rows, [
    { sourceCode: '70', targetCode: '1001', title: 'Sent 1001', typed: true, from: 'migration' },
    { sourceCode: '661', targetCode: '1000', title: 'Sent 1000', typed: true, from: 'migration' }]);
  assert.deepEqual([first.added, first.updated, first.skipped], [1, 1, 0]);
  assert.equal(ppCopyMergeNote(first), '1 added; 1 updated.');
  const full = Array.from({ length: PP_COPY_BATCH_CAP - 1 }, (_, at) => ({ sourceCode: String(at + 1), targetCode: '', title: '', typed: true }));
  const capped = ppCopyMerge(full, [sentRow('500', '1000'), sentRow('501', '1001'), sentRow('502', '1002')]);
  assert.equal(capped.rows.length, PP_COPY_BATCH_CAP);
  assert.deepEqual([capped.added, capped.skipped], [1, 2]);
  assert.equal(ppCopyMergeNote(capped), `1 added; 2 not added: at most ${PP_COPY_BATCH_CAP} rows.`);
});

test('migration send: the copy card shows the sent rows marked, merges a repeat, and sends nothing to the background', async t => {
  const ui = await panel(t, () => listOf(batchItems()));
  await ui.show([]);
  await ui.show([], { id: 1, rows: [sentRow('661', '945', 'Caneca nova')] });
  assert.equal(ui.root.querySelectorAll('tbody tr').length, 1);
  assert.match(ui.text(), /PP661from Migration list/);
  assert.equal(ui.field('New code for PP661').value, '945');
  assert.equal(ui.field('New title for PP661').value, 'Caneca nova');
  assert.match(ui.text(), /From the Migration list: 1 added\./);
  assert.deepEqual(ui.received, [[1, '1 added.']]);
  await ui.show([], { id: 1, rows: [sentRow('661', '999')] });
  assert.equal(ui.field('New code for PP661').value, '945', 'the same send is applied once');
  await ui.show([], { id: 2, rows: [sentRow('661', '946', 'Caneca nova'), sentRow('70', '947')] });
  assert.equal(ui.root.querySelectorAll('tbody tr').length, 2, 'no duplicate of PP661');
  assert.equal(ui.field('New code for PP661').value, '946');
  assert.match(ui.text(), /From the Migration list: 1 added; 1 updated\./);
  assert.ok(ui.button('Remove PP70'), 'a sent row can be removed like a typed one');
  assert.deepEqual(ui.sent, ['READ_PP_COPY_BATCH'], 'sending reads nothing and starts nothing');
});

test('migration send: over the cap the card says so and adds no more rows', async t => {
  const ui = await panel(t, () => listOf(batchItems()));
  await ui.show([], { id: 1, rows: Array.from({ length: PP_COPY_BATCH_CAP + 2 }, (_, at) => sentRow(String(100 + at), String(1000 + at))) });
  assert.equal(ui.root.querySelectorAll('tbody tr').length, PP_COPY_BATCH_CAP);
  assert.match(ui.text(), new RegExp(`From the Migration list: ${PP_COPY_BATCH_CAP} added; 2 not added: at most ${PP_COPY_BATCH_CAP} rows\\.`));
});

test('migration send: an edited code still goes through the copy pre-check, and only the confirmed Copy reaches the background', async t => {
  const ui = await panel(t, type => type === 'READ_PP_LIST' ? listOf(batchItems())
    : type === 'COPY_PP_BATCH' ? { source: 'magento-pp-copy-batch', status: 'done', requestId: 'x', reason: 'All rows were copied.', rows: [] } : null);
  await ui.show([], { id: 1, rows: [sentRow('661', '945', 'Caneca nova')] });
  ui.type('New code for PP661', '70'); await ui.flush();
  ui.button('Check the rows').click(); await ui.flush();
  assert.match(ui.text(), /Blocked: fix the rows/);
  assert.equal(ui.button('Copy '), undefined);
  ui.type('New code for PP661', '945'); await ui.flush();
  ui.button('Check the rows').click(); await ui.flush();
  assert.match(ui.text(), /PP661 to PP945: set AS>PP0945_Caneca nova/);
  assert.equal(ui.sent.includes('COPY_PP_BATCH'), false, 'nothing starts before the confirmed Copy');
  if (!PP_COPY_ENABLED) return;
  assert.equal(ui.button('Copy 1 PP').disabled, true);
  const confirm = ui.root.querySelector('label.db-pair input');
  confirm.click(); await ui.flush();
  ui.button('Copy 1 PP').click(); await ui.flush();
  assert.equal(ui.sent.filter(type => type === 'COPY_PP_BATCH').length, 1);
});

// Review fixes P1-P4 for Part 2.
test('migration send (P1): a title that still carries a code is flagged and blocks Check until edited', async t => {
  const ui = await panel(t, () => listOf(batchItems()));
  await ui.show([], { id: 1, rows: [sentRow('661', '945', 'PP661 - Caneca')] });
  assert.match(ui.text(), new RegExp(PP_TITLE_CODE_PROBLEM.replace('.', '\\.')));
  assert.equal(ui.button('Check the rows').disabled, true);
  ui.type('New title for PP661', 'Caneca nova'); await ui.flush();
  assert.equal(ui.text().includes(PP_TITLE_CODE_PROBLEM), false);
  assert.equal(ui.button('Check the rows').disabled, false);
  ui.button('Check the rows').click(); await ui.flush();
  assert.match(ui.text(), /PP661 to PP945: set AS>PP0945_Caneca nova/);
});

test('migration send (P2, P4): a tick and a send that waited for a Check both apply, and "sent" is said only then', async t => {
  let release: (value: unknown) => void = () => {};
  const ui = await panel(t, type => type === 'READ_PP_LIST' ? new Promise(resolve => { release = resolve; }) : null);
  await ui.show(['661']);
  ui.type('New code for PP661', '945'); await ui.flush();
  ui.button('Check the rows').click(); await ui.flush();
  await ui.show(['661', '70'], { id: 1, rows: [sentRow('80', '947')] }); // both during the read
  assert.equal(ui.root.querySelectorAll('tbody tr').length, 1);
  assert.deepEqual(ui.received, [], 'nothing is reported as sent while the rows wait');
  release(listOf(batchItems())); await ui.flush();
  assert.deepEqual([...ui.root.querySelectorAll('tbody tr')].map((row: any) => row.querySelector('td').textContent),
    ['PP661 (ticked)', 'PP70 (ticked)', 'PP80from Migration list'], 'the waiting tick is not lost');
  assert.equal(ui.field('New code for PP661').value, '945');
  assert.deepEqual(ui.received, [[1, '1 added.']]);
});

test('migration send (P3): a sent row on a ticked PP stays when the tick is removed', async t => {
  assert.deepEqual(ppCopyWithTicks([{ sourceCode: '661', targetCode: '945', title: 'X', typed: true, from: 'migration' }], ['661', '70']),
    [{ sourceCode: '70', targetCode: '', title: '' }, { sourceCode: '661', targetCode: '945', title: 'X', typed: true, from: 'migration' }], 'no second row for a sent code');
  const ui = await panel(t, () => listOf(batchItems()));
  await ui.show(['661']);
  await ui.show(['661'], { id: 1, rows: [sentRow('661', '945', 'Caneca nova')] });
  assert.equal(ui.root.querySelectorAll('tbody tr').length, 1);
  await ui.show([], { id: 1, rows: [sentRow('661', '945', 'Caneca nova')] });
  assert.equal(ui.root.querySelectorAll('tbody tr').length, 1);
  assert.equal(ui.field('New code for PP661').value, '945');
  assert.equal(ui.field('New title for PP661').value, 'Caneca nova');
  assert.match(ui.text(), /from Migration list/);
});

// r3: the old code in the new set name (S1), the title rule on filled titles (S2) and refined (S3), the off branch (T1), wording (W1).
test('set name (S1): the new set name carries the old code, and a copy is found from it', () => {
  assert.equal(ppCopyPlan(listOf(batchItems()), '70', '1000', 'Pen azul').plan!.setName, 'AS>PP1000_Pen azul (PP70)');
  for (const [label, code] of [['AS>PP1000_Caneca (PP42)', '42'], ['AS>PP1000_Caneca (PP0042)', '42'], ['AS>PP1000_Caneca nova (PP661)', '661'],
    ['AS>PP0042_Caneca', null], ['Caneca (PP42)', null], ['AS>PP1000_Caneca (PP42) x', null], ['AS>PP1000_(PP42)', null], ['', null]] as const)
    assert.equal(ppCopyFromCode(label), code, label);
  const records = listOf([...batchItems(), listItem(970, 'AS>PP1000_Caneca nova (PP661)', { attribute_set_id: ['1970'], option_title: 'PP_Caneca nova' })]).records!;
  assert.deepEqual(ppCopiedTo(records, '661'), ['1000']);
  assert.deepEqual(ppCopiedTo(records, '70'), [], 'a copy made before the suffix (or none) is not counted');
});

test('copy pre-check (S1): a second copy of the same old code is refused; older copies without the suffix do not block', () => {
  const copied = listOf([...batchItems(), listItem(970, 'AS>PP1000_Caneca nova (PP661)', { attribute_set_id: ['1970'], option_title: 'PP_Caneca nova' })]);
  const again = ppCopyPlan(copied, '661', '1003', 'Caneca nova');
  assert.equal(again.plan, undefined);
  assert.ok(again.problems.includes('Refused: PP661 was already copied to PP1000.'), again.problems.join(' | '));
  assert.ok(ppCopyBatchPlan(copied, rowsOf(['661', '1003'])).problems[0]!.some(problem => /already copied to PP1000/.test(problem)), 'the batch (and so the background) refuses too');
  const old = listOf([...batchItems(), listItem(971, 'AS>PP1001_Caneca nova', { attribute_set_id: ['1971'], option_title: 'PP_Caneca nova' })]);
  assert.ok(ppCopyPlan(old, '661', '1003', 'Caneca nova').plan, 'a test copy without the suffix is fine as it is');
});

test('title rule (S3): normal titles pass, titles that still carry a code are flagged', () => {
  for (const title of ['Caneca_PP_3', 'PP42 - Caneca', 'PP_42', 'pp 42', '42 - Caneca', '42', '42-Caneca', '0042_Caneca', 'Caneca PP42', 'PP-42 Caneca', '42: Caneca'])
    assert.equal(ppTitleHasCode(title), true, `flag: ${title}`);
  for (const title of ['2 cores', '500 ml Garrafa', '4 faces', 'Copo 2 cores', '10 cm Pen', 'Caneca 350ml', '3D Caneca', 'APPLE 4', 'Pen 70', '2,5 cm Caneca', 'Caneca', ''])
    assert.equal(ppTitleHasCode(title), false, `pass: ${title}`);
  assert.equal(ppTitleHasCode('42 Caneca', '42'), true, 'the row\'s own old code before a word is a code');
  assert.equal(ppTitleHasCode('42 Caneca', '661'), false);
  assert.ok(ppCopyPlan(listOf(batchItems()), '661', '945', 'PP661 Caneca').problems.includes(PP_TITLE_CODE_PROBLEM), 'the shared plan applies the rule, so the background does too');
});

test('copy card (S2): a title filled from Magento during Check is held to the same rule and blocks Copy', async t => {
  const coded = [listItem(661, 'AS>PP0661_Caneca', { attribute_set_id: ['658'], option_title: 'PP_0042_Caneca' }), pen(70, '70')];
  const ui = await panel(t, () => listOf(coded));
  await ui.show(['661']);
  ui.type('New code for PP661', '945'); await ui.flush();
  assert.equal(ui.button('Check the rows').disabled, false, 'the empty title is not flagged before Check');
  ui.button('Check the rows').click(); await ui.flush();
  assert.equal(ui.field('New title for PP661').value, '0042_Caneca');
  assert.match(ui.text(), /Blocked: fix the rows/);
  assert.ok(ui.text().includes(PP_TITLE_CODE_PROBLEM));
  assert.equal(ui.button('Copy '), undefined);
});

test('switched off (T1): the background and the card refuse whatever the flag constant says', async t => {
  const globals = globalThis as Record<string, unknown>, old = globals.chrome;
  let touched = 0;
  globals.chrome = new Proxy({}, { get: () => { touched++; return undefined; } });
  const off = await copyPpBatch('off1', batchPlans(['661', '945']), true, undefined, false);
  globals.chrome = old;
  assert.deepEqual([off.status, off.reason, off.rows], ['off', PP_COPY_OFF_REASON, []]);
  assert.equal(touched, 0, 'no tab or list call when off');
  const ui = await panel(t, () => listOf(batchItems()));
  await ui.show(['661'], undefined, { enabled: false });
  ui.type('New code for PP661', '945'); await ui.flush();
  ui.button('Check the rows').click(); await ui.flush();
  assert.match(ui.text(), /Every row passed/);
  assert.ok(ui.text().includes(PP_COPY_OFF_REASON));
  assert.equal(ui.root.querySelector('label.db-pair input').disabled, true);
  assert.equal(ui.button('Copy 1 PP').disabled, true);
  assert.equal(ui.sent.includes('COPY_PP_BATCH'), false);
});

test('batch run (W1): a first row refused before any write says nothing was changed', async t => {
  listTab(t, batchItems());
  const copy = (async (id: string) => ({ source: 'magento-pp-copy', requestId: id, status: 'refused', reason: 'Open the PP Options Grid. Nothing was changed.', steps: [], created: {} })) as typeof runPpCopy;
  await startPpCopyBatch('w1', batchPlans(['661', '945'], ['70', '946']), true, undefined, copy);
  await ppCopyBatchSettled();
  assert.match(ppCopyBatchStatus().reason, /Stopped at row 1 of 2 \(PP661 to PP945\)\. 1 row\(s\) after it were not started\. Nothing was changed in Magento\.$/);
});

test('batch run (W1): a first row that failed before any write, with "Nothing was created in Magento", still says nothing was changed', async t => {
  listTab(t, batchItems());
  const stop = (reason: string) => (async (id: string) => ({ source: 'magento-pp-copy', requestId: id, status: 'failed', reason, steps: [], created: {} })) as typeof runPpCopy;
  await startPpCopyBatch('w2', batchPlans(['661', '945']), true, undefined, stop('Stopped at step "set": Open the Options Grid. Nothing was created in Magento.'));
  await ppCopyBatchSettled();
  assert.match(ppCopyBatchStatus().reason, /Nothing was changed in Magento\.$/);
  await startPpCopyBatch('w3', batchPlans(['661', '945']), true, undefined, stop('Stopped at step "set": timeout. In Magento: a new attribute set (X) may have been created. Nothing was undone.'));
  await ppCopyBatchSettled();
  assert.match(ppCopyBatchStatus().reason, /Nothing was undone\.$/, 'a possible write is never called nothing');
});

// 2026-12-10 gap: Duplicate saves the copy on the SOURCE set at once; the run must Save it on the page Duplicate opened.
const editAt = (id: number | string) => `${ADMIN}/toogas_attributesetcustomoptions/attributesetcustomoptions/edit/attributesetcustomoptions_id/${id}/key/${FAKE_KEY}/`;
const gridAt = `${ADMIN}/toogas_attributesetcustomoptions/attributesetcustomoptions/index/key/${FAKE_KEY}/`;
const copyRow = (id: number, extra: Record<string, unknown> = {}) => listItem(id, 'AS>PP0661_Caneca', { attribute_set_id: ['658'], option_title: 'PP_Caneca - Copy', translations: LABELS, ...extra });

test('copy run (gap 1): Duplicate landing on the copy is saved right there, with no grid round trip and no second opening', async t => {
  const items = [source(), listItem(42, 'AS>PP0042_Pen')];
  const plan = planFor(items);
  const { calls } = admin(t, items, duplicateSteps(plan, 968));
  const result = await runPpCopy('g1', plan, true);
  assert.equal(result.status, 'done', result.reason);
  const between = calls.slice(calls.indexOf('follow') + 1, calls.indexOf('save@main'));
  assert.ok(between.length && between.every(call => ['ready@main', 'outcome', 'fields@main', 'fillCopy@main', 'focus 7'].includes(call)), between.join(' '));
  assert.equal(calls.filter(call => call === 'follow').length, 1, 'the copy is never opened a second time');
  assert.deepEqual(result.readBack!.find(check => check.field === 'Only new record'), { field: 'Only new record', expected: '968', actual: '968', pass: true });
  assert.equal(result.rescue, undefined);
});

test('copy run (gap 2): a copy page whose tab never reaches "complete" goes ahead once its form is ready', async t => {
  const items = [source(), listItem(42, 'AS>PP0042_Pen')];
  const plan = planFor(items);
  let asked = 0;
  const steps = { ...duplicateSteps(plan, 968), ready: () => ++asked < 3 ? { stage: 'document-loading', identity: 'unknown' } : { stage: 'ready', identity: 'matching' } };
  const { calls } = admin(t, items, steps, { stuck: /attributesetcustomoptions_id\/968\// });
  const result = await runPpCopy('g2', plan, true);
  assert.equal(result.status, 'done', result.reason);
  assert.ok(asked >= 3, 'the form was asked until it was ready');
  assert.equal(calls.filter(call => call === 'save@main').length, 1);
});

test('copy run (gap 3): a form that never gets ready stops after Duplicate, says plainly where the copy is and offers Finish', async t => {
  const items = [source(), listItem(42, 'AS>PP0042_Pen')];
  const plan = planFor(items);
  const { calls } = admin(t, items, { ...duplicateSteps(plan, 968), ready: () => ({ stage: 'document-loading', identity: 'unknown' }) }, { stuck: /attributesetcustomoptions_id\/968\// });
  const result = await runPpCopy('g3', plan, true);
  assert.equal(result.status, 'failed');
  assert.deepEqual(result.steps.map(step => step.state), ['done', 'done', 'failed', 'not-run', 'not-run']);
  assert.match(result.reason, /Stopped at step "duplicate": The form of record 968 was not ready within 0 seconds\./);
  assert.match(result.reason, /record 968 \(a copy of PP661\) is on the REAL source set 658 \(AS>PP0661_Caneca\), so every product on that set shows these options twice in the shop\. Press "Finish this copy" to move it to set 1110, or delete record 968 in Magento now/);
  assert.deepEqual(result.rescue, { plan, recordId: '968', setId: '1110' });
  assert.deepEqual(result.created, { setId: '1110', recordId: '968' });
  assert.equal(calls.includes('fillCopy@main') || calls.includes('save@main'), false);
});

test('copy run (gap 3): a form that is not the untouched copy is neither filled nor saved', async t => {
  const items = [source(), listItem(42, 'AS>PP0042_Pen')];
  const plan = planFor(items);
  const { calls } = admin(t, items, { ...duplicateSteps(plan, 968),
    fillCopy: () => ({ ok: false, reason: 'Record 968 is not the untouched copy (set 1110, title "PP_X"). Not guessed. Nothing was saved.', filled: [] }) });
  const result = await runPpCopy('g4', plan, true);
  assert.equal(result.status, 'failed');
  assert.match(result.reason, /Stopped at step "save": Record 968 is not the untouched copy/);
  assert.equal(calls.includes('save@main'), false);
  assert.deepEqual(result.rescue, { plan, recordId: '968', setId: '1110' }, 'Finish checks the record again before anything');
});

test('copy run (gap 3): a Save Magento does not confirm says so and still offers Finish', async t => {
  const items = [source(), listItem(42, 'AS>PP0042_Pen')];
  const plan = planFor(items);
  let pressed = false;
  const base = duplicateSteps(plan, 968);
  admin(t, items, { ...base, save: (ctx: any) => { pressed = true; return base.save(ctx); },
    outcome: () => pressed ? { success: [], errors: [] } : { success: ['You saved the attribute set custom option 968'], errors: [] } });
  const result = await runPpCopy('g5', plan, true);
  assert.equal(result.status, 'failed');
  assert.match(result.reason, /Stopped at step "save": Magento did not confirm saving record 968\./);
  assert.match(result.reason, /record 968 was created and Save was pressed, but Magento did not confirm it/);
  assert.deepEqual(result.rescue, { plan, recordId: '968', setId: '1110', saved: true });
  assert.equal(result.shopWarning, undefined, 'the rescue box says it');
});

test('batch run (gap 3): the row that stopped after Duplicate keeps its rescue for the card', async t => {
  listTab(t, batchItems());
  const plans = batchPlans(['661', '945']);
  const rescue = { plan: plans[0]!, recordId: '968', setId: '1110' };
  const copy = (async (id: string) => ({ source: 'magento-pp-copy', requestId: id, status: 'failed', reason: 'Stopped at step "duplicate": ...', steps: [],
    created: { setId: '1110', recordId: '968' }, rescue })) as typeof runPpCopy;
  await startPpCopyBatch('g6', plans, true, undefined, copy);
  await ppCopyBatchSettled();
  assert.deepEqual(ppCopyBatchStatus().rows[0]!.rescue, rescue);
  assert.match(ppCopyBatchStatus().reason, /Nothing was undone\.$/);
});

test('leftover set (gap 3): a set named for a copy of the same PP with no record refuses a new copy', () => {
  const records = listOf([...batchItems(), listItem(970, 'AS>PP1000_Pen novo (PP70)', { attribute_set_id: ['1970'], option_title: 'PP_Pen novo' })]);
  const names = ['AS>PP0661_Caneca', 'AS>PP0990_TESTE BOG Helper Save (PP661)', 'AS>PP1000_Pen novo (PP70)', 'AS>PP0991_X (PP6610)'];
  assert.deepEqual(ppCopyLeftoverSets(records.records!, names, '661'), ['AS>PP0990_TESTE BOG Helper Save (PP661)']);
  assert.deepEqual(ppCopyLeftoverSets(records.records!, names, '70'), [], 'a set with its record is a finished copy (refused as already copied)');
  assert.deepEqual(ppCopyLeftoverSets(records.records!, null, '661'), []);
  const refused = ppCopyPlan(records, '661', '945', 'Caneca nova', names);
  assert.equal(refused.plan, undefined);
  assert.ok(refused.problems.includes('Refused: set "AS>PP0990_TESTE BOG Helper Save (PP661)" is left from a stopped copy of PP661 and has no record. Finish that copy or delete the set first.'));
  assert.ok(ppCopyPlan(records, '661', '945', 'Caneca nova').plan, 'without the set names the record checks alone decide');
});

test('leftover set (gap 3): the batch pre-check reads the set names and refuses before any row starts', async t => {
  const globals = globalThis as Record<string, unknown>, old = globals.chrome;
  globals.chrome = { tabs: { query: async () => [{ id: 3, url: gridAt, status: 'complete' }] },
    scripting: { executeScript: async (details: { args?: Array<{ catalogue?: boolean }> }) => [{ result: details.args?.[0]?.catalogue
      ? { ...listRead([okPage(batchItems())]), catalogue: { state: 'ok', entityId: '661', options: [{ value: '12', label: 'Laser' }], sets: ['AS>PP0661_Caneca', 'AS>PP0990_TESTE (PP661)'] } }
      : listRead([okPage(batchItems())]) }] } };
  t.after(() => { globals.chrome = old; });
  const stub = stubCopy();
  const answer = await startPpCopyBatch('g7', batchPlans(['661', '945']), true, undefined, stub.copy);
  assert.equal(answer.status, 'refused');
  assert.match(answer.rows[0]!.problems!.join(' '), /"AS>PP0990_TESTE \(PP661\)" is left from a stopped copy of PP661/);
  assert.deepEqual(stub.log, [], 'no row started');
});

test('leftover set (gap 3): the Add Set form refuses when a set from an earlier copy of the same PP exists', async t => {
  const html = (options: string) => `<!doctype html><body><form id="set-prop-form"><input name="attribute_set_name"><select name="skeleton_set">${options}</select></form><button data-ui-id="page-actions-toolbar-save-button">Save</button></body>`;
  const dom = await magentoPage(`${ADMIN}/catalog/product_set/add/key/${FAKE_KEY}/`, html('<option value="658">AS&gt;PP0661_Caneca</option><option value="1117">AS&gt;PP0990_TESTE (PP661)</option>'), true);
  let pressed = 0; dom.window.document.querySelector('button').addEventListener('click', () => pressed++);
  t.after(() => dom.window.close());
  const args = { setName: 'AS>PP0945_Caneca nova (PP661)', baseSetId: '658', baseSetName: 'AS>PP0661_Caneca', targetCode: '945', sourceCode: '661', readyWait: 200 };
  const result = await inPage(dom, () => fillPpSetForm(args));
  assert.equal(result.ok, false);
  assert.match(result.reason, /A set from an earlier copy of PP661 already exists \(AS>PP0990_TESTE \(PP661\)\)\. Finish or delete that copy first\. Nothing was created\./);
  assert.equal(pressed, 0);
});

// "Finish this copy": the Save step only, for that exact record, after every check.
const rescueFor = (items: Array<Record<string, unknown>>) => ({ plan: planFor(items.filter(item => item.attributesetcustomoptions_id !== '968' && item.attributesetcustomoptions_id !== 968)), recordId: '968', setId: '1110' });

test('finish gates: off, no confirmation, a broken rescue and a running copy are refused before any tab call', async t => {
  const items = [source(), copyRow(968)];
  const rescue = rescueFor(items);
  const globals = globalThis as Record<string, unknown>, old = globals.chrome;
  let touched = 0;
  globals.chrome = new Proxy({}, { get: () => { touched++; return undefined; } });
  try {
    assert.equal((await finishPpCopy('f0', rescue, true, undefined, false)).status, 'off');
    assert.match((await finishPpCopy('f1', rescue, false, undefined, true)).reason, /needs your confirmation/);
    assert.match((await finishPpCopy('f2', { ...rescue, recordId: '96x' }, true, undefined, true)).reason, /not complete/);
    assert.match((await finishPpCopy('f3', { recordId: '968', setId: '1110' }, true, undefined, true)).reason, /not complete/);
  } finally { globals.chrome = old; }
  assert.equal(touched, 0);
  listTab(t, batchItems());
  const stub = stubCopy({}, [1]);
  await startPpCopyBatch('f4', batchPlans(['661', '945']), true, undefined, stub.copy);
  assert.match((await finishPpCopy('f5', rescue, true, undefined, true)).reason, /Another copy is running/);
  stub.release(1); await ppCopyBatchSettled();
});

test('finish check: every way the record is not the untouched copy on the source set is refused', () => {
  const items = [source(), copyRow(968), pen(70, '70')];
  const rescue = rescueFor(items);
  const check = (rows: Array<Record<string, unknown>>, change: Partial<typeof rescue> = {}) => ppCopyFinishCheck(listOf(rows), { ...rescue, ...change }).problems.join(' ');
  assert.equal(check(items), '');
  assert.match(check([source(), pen(70, '70')]), /Record 968 is not in the Options Grid any more/);
  assert.match(check([source(), copyRow(968, { attribute_set_name: rescue.plan.setName, attribute_set_id: ['1110'] }), pen(70, '70')]), /already on the new set/);
  assert.match(check([source(), listItem(968, 'AS>PP0070_Pen 70', { attribute_set_id: ['1070'], option_title: 'PP_Caneca - Copy' })]), /no longer on the source set 658/);
  assert.match(check([source(), copyRow(968, { attribute_set_id: ['658', '1070'] })]), /no longer on the source set 658 alone/);
  assert.match(check([source(), copyRow(968, { option_title: 'PP_Caneca' })]), /does not carry the source title plus " - Copy"/);
  assert.match(check(items, { recordId: '661' }), /record 661 is the source record/);
  assert.match(check([listItem(661, 'AS>PP0661_Caneca', { attribute_set_id: ['658'], option_title: 'PP_Outro' }), copyRow(968)]), /source record 661 is not as confirmed/);
  assert.match(check([...items, listItem(971, 'AS>PP0070_Pen 70', { attribute_set_id: ['1110'] })]), /Set 1110 already has record 971/);
  assert.match(check([...items, listItem(972, 'AS>PP0945_Outro')]), /PP945 already has a Magento record \(972\)/);
  assert.match(check(items, { plan: { ...rescue.plan, targetCode: '429' } }), /PP429 is protected/);
  assert.match(ppCopyFinishCheck(null, rescue).problems.join(' '), /Read the Magento list first/);
});

test('finish run: opens only that record, checks its form, presses Save once, reads back; nothing else is written', async t => {
  const items = [source(), copyRow(968), listItem(42, 'AS>PP0042_Pen')];
  const rescue = rescueFor(items);
  const actions: string[] = [];
  const { calls, helper } = admin(t, items, {
    follow: ({ go, args }) => { actions.push(`${args.action} ${args.entityId}`); go(editAt(968)); return { ok: true, reason: '' }; },
    ready: () => ({ stage: 'ready', identity: 'matching' }),
    fillCopy: ({ args }) => { assert.deepEqual(args, { entityId: '968', setId: '1110', setName: rescue.plan.setName, optionTitle: rescue.plan.optionTitle, expect: { setId: '658', title: 'PP_Caneca - Copy' } }); return { ok: true, reason: '', filled: [] }; },
    save: ({ go, items: rows }) => {
      const index = rows.findIndex((row: Record<string, unknown>) => row.attributesetcustomoptions_id === '968' || row.attributesetcustomoptions_id === 968);
      rows[index] = { ...rows[index], attribute_set_name: rescue.plan.setName, attribute_set_id: ['1110'], option_title: rescue.plan.optionTitle };
      go(gridAt); return { clicked: true, label: 'Save', reason: '' };
    },
    outcome: () => ({ success: ['You saved the attribute set custom option 968'], errors: [] }),
  });
  const result = await finishPpCopy('f6', rescue, true, undefined, true);
  assert.equal(result.status, 'done', result.reason);
  assert.match(result.reason, /Finished: record 968 is PP945 on set 1110\. Set 658 has only its own record again\./);
  assert.equal(result.readBack!.every(check => check.pass), true, JSON.stringify(result.readBack!.filter(check => !check.pass)));
  assert.deepEqual(actions, ['edit 968'], 'no Duplicate, only the copy is opened');
  assert.equal(calls.filter(call => call === 'save@main').length, 1);
  assert.equal(calls.some(call => call === 'goSetAdd@main' || call === 'fillSet@main'), false, 'no new set');
  assert.equal(helper.closed, true);
});

test('finish run: a form that is not the untouched copy is not saved, and the answer says the record is still on the source set', async t => {
  const items = [source(), copyRow(968)];
  const rescue = rescueFor(items);
  const { calls } = admin(t, items, {
    follow: ({ go }) => { go(editAt(968)); return { ok: true, reason: '' }; },
    ready: () => ({ stage: 'ready', identity: 'matching' }),
    fillCopy: () => ({ ok: false, reason: 'Set 1110 is not named "AS>PP0945_Caneca nova (PP661)". Nothing was saved.', filled: [] }),
  });
  const result = await finishPpCopy('f7', rescue, true, undefined, true);
  assert.equal(result.status, 'failed');
  assert.match(result.reason, /Set 1110 is not named .* Record 968 was not changed: it is still on the source set 658, so its options still show twice in the shop/);
  assert.equal(calls.includes('save@main'), false);
});

test('copy card (gap 3): a stopped copy shows in red where it is, and Finish is sent only after the tick', async t => {
  const plans = batchPlans(['661', '945']);
  const rescue = { plan: plans[0]!, recordId: '968', setId: '1110' };
  const ui = await panel(t, type => type === 'READ_PP_COPY_BATCH'
    ? { source: 'magento-pp-copy-batch', requestId: 'b', status: 'failed', reason: 'Stopped at row 1 of 1 (PP661 to PP945). Nothing was undone.',
      rows: [{ sourceCode: '661', targetCode: '945', state: 'failed', detail: 'Stopped at step "duplicate": ...', created: { setId: '1110', recordId: '968' }, rescue }] }
    : type === 'FINISH_PP_COPY' ? { source: 'magento-pp-copy-finish', requestId: 'x', status: 'done', reason: 'Finished: record 968 is PP945 on set 1110.' } : null);
  await ui.show([]);
  await ui.until(() => /Record 968 is live on the real source set 658/.test(ui.text()));
  assert.ok(ui.root.querySelector('.db-warn[role="alert"] strong'), 'said in red, as an alert');
  assert.equal(ui.button('Finish this copy').disabled, true);
  ui.root.querySelector('.db-warn label.db-pair input').click(); await ui.flush();
  ui.button('Finish this copy').click();
  await ui.until(() => /Finished: record 968/.test(ui.text()));
  const sent = ui.payloads.filter(message => message.type === 'FINISH_PP_COPY');
  assert.equal(sent.length, 1);
  assert.deepEqual([sent[0].rescue, sent[0].confirm], [rescue, true]);
  assert.equal(ui.button('Finish this copy'), undefined, 'done: no second Finish');
});

test('copy card (gap 3): Finish stays off while copying is switched off', async t => {
  const plans = batchPlans(['661', '945']);
  const rescue = { plan: plans[0]!, recordId: '968', setId: '1110' };
  const ui = await panel(t, type => type === 'READ_PP_COPY_BATCH'
    ? { source: 'magento-pp-copy-batch', requestId: 'b', status: 'failed', reason: 'Stopped.', rows: [{ sourceCode: '661', targetCode: '945', state: 'failed', detail: '', created: {}, rescue }] } : null);
  await ui.show([], undefined, { enabled: false });
  await ui.until(() => /Record 968 is live/.test(ui.text()));
  assert.equal(ui.root.querySelector('.db-warn label.db-pair input').disabled, true);
  assert.equal(ui.button('Finish this copy').disabled, true);
});

test('copy card (gap 3): Check reads the set names and blocks a PP whose earlier copy stopped', async t => {
  const list = { ...listOf(batchItems()), catalogue: { status: 'ok', reason: 'ok', entityId: '661', entries: [{ id: '12', label: 'Laser' }], copySets: ['AS>PP0990_TESTE (PP661)'] } };
  const ui = await panel(t, type => type === 'READ_PP_LIST' ? list : null);
  await ui.show(['661']);
  ui.type('New code for PP661', '945'); await ui.flush();
  ui.button('Check the rows').click();
  await ui.until(() => /Blocked: fix the rows/.test(ui.text()));
  assert.match(ui.text(), /set "AS>PP0990_TESTE \(PP661\)" is left from a stopped copy of PP661/);
  assert.equal(ui.payloads.find(message => message.type === 'READ_PP_LIST').catalogue, true, 'Check asks for the set names');
});

// Review R1, R2: the copy's id is unknown, so the red warning comes without Finish; an old record is never named.
test('copy run (R1): Duplicate that never opens a page gives the red shop warning and no Finish', async t => {
  const items = [source(), listItem(42, 'AS>PP0042_Pen')];
  const plan = planFor(items);
  const base = duplicateSteps(plan, 968);
  const { calls } = admin(t, items, { ...base, follow: () => ({ ok: true, reason: '' }) });
  const result = await runPpCopy('v1', plan, true);
  assert.equal(result.status, 'failed');
  assert.match(result.reason, /Stopped at step "duplicate": Magento did not open a page after Duplicate in time\./);
  assert.match(result.reason, /may have been created: check the Options Grid .* shows these options twice in the shop/);
  assert.equal(result.shopWarning, 'A copy of PP661 may be live on the real source set 658 (AS>PP0661_Caneca): its products may show these options twice in the shop. '
    + 'In the Options Grid, find "PP_Caneca - Copy" on set 658 and delete it, or move it to set 1110 by hand.');
  assert.equal(result.rescue, undefined);
  assert.equal(calls.includes('fillCopy@main') || calls.includes('save@main'), false);
});

test('copy run (R2): Duplicate landing on a record that existed before never names it as the copy', async t => {
  const items = [source(), listItem(42, 'AS>PP0042_Pen')];
  const plan = planFor(items);
  const { calls } = admin(t, items, duplicateSteps(plan, 661));
  const result = await runPpCopy('v2', plan, true);
  assert.equal(result.status, 'failed');
  assert.match(result.reason, /Magento opened record 661 after Duplicate, but that record existed before\. Not guessed\./);
  assert.doesNotMatch(result.reason, /as record 661|record 661 \(a copy/);
  assert.doesNotMatch(result.shopWarning ?? '', /661\)? and delete|\(record 661/);
  assert.match(result.shopWarning ?? '', /may be live on the real source set 658/);
  assert.equal(result.rescue, undefined);
  assert.deepEqual(result.created, { setId: '1110' });
  assert.equal(calls.includes('fillCopy@main') || calls.includes('save@main'), false);
});

test('batch run (R1): the row keeps the shop warning for the card', async t => {
  listTab(t, batchItems());
  const plans = batchPlans(['661', '945']);
  const copy = (async (id: string) => ({ source: 'magento-pp-copy', requestId: id, status: 'failed', reason: 'Stopped.', steps: [],
    created: { setId: '1110' }, shopWarning: 'A copy of PP661 may be live.' })) as typeof runPpCopy;
  await startPpCopyBatch('v3', plans, true, undefined, copy);
  await ppCopyBatchSettled();
  assert.equal(ppCopyBatchStatus().rows[0]!.shopWarning, 'A copy of PP661 may be live.');
  assert.equal(ppCopyBatchStatus().rows[0]!.rescue, undefined);
});

test('finish check (R3): a plan Copy PP would not make from its codes and title is refused', () => {
  const items = [source(), copyRow(968), pen(70, '70')];
  const rescue = rescueFor(items);
  const refused = (plan: Partial<typeof rescue.plan>) => ppCopyFinishCheck(listOf(items), { ...rescue, plan: { ...rescue.plan, ...plan } }).problems.join(' ');
  const why = /Refused: this copy plan is not what Copy PP makes from its codes and title/;
  assert.equal(refused({}), '');
  assert.match(refused({ setName: 'AS>PP0945_Outra' }), why);
  assert.match(refused({ setName: 'AS>PP0070_Pen 70' }), why, 'never an existing set of another PP');
  assert.match(refused({ optionTitle: 'PP_Outro' }), why);
  assert.match(refused({ title: '661 Caneca', setName: 'AS>PP0945_661 Caneca (PP661)', optionTitle: 'PP_661 Caneca' }), why, 'the title rule');
  assert.match(refused({ title: ' Caneca nova ' }), why);
  assert.match(refused({ targetCode: '0945' }), why);
  assert.match(refused({ targetCode: '661' }), why);
});

test('finish gate (R3): while the background holds the stopped row, only that exact rescue is finished', async t => {
  listTab(t, batchItems());
  const plans = batchPlans(['661', '945']);
  const held = { plan: plans[0]!, recordId: '968', setId: '1110' };
  const copy = (async (id: string) => ({ source: 'magento-pp-copy', requestId: id, status: 'failed', reason: 'Stopped.', steps: [],
    created: { setId: '1110', recordId: '968' }, rescue: held })) as typeof runPpCopy;
  await startPpCopyBatch('v4', plans, true, undefined, copy);
  await ppCopyBatchSettled();
  const not = /Refused: this is not the copy the last run stopped on/;
  assert.match((await finishPpCopy('v5', { ...held, recordId: '969' }, true, undefined, true)).reason, not);
  assert.match((await finishPpCopy('v6', { ...held, setId: '1111' }, true, undefined, true)).reason, not);
  assert.match((await finishPpCopy('v7', { ...held, plan: { ...held.plan, sourceRecordId: '42' } }, true, undefined, true)).reason, not);
  assert.match((await finishPpCopy('v8', { ...held, plan: { ...held.plan, targetCode: '946' } }, true, undefined, true)).reason, not);
  // The held rescue itself passes this gate and goes on to the fresh list checks.
  assert.doesNotMatch((await finishPpCopy('v9', held, true, undefined, true)).reason, not);
  // Leave no stopped row behind for later tests.
  await startPpCopyBatch('v10', plans, true, undefined, stubCopy().copy);
  await ppCopyBatchSettled();
  assert.equal(ppCopyBatchStatus().rows.some(row => row.rescue), false);
});

test('copy card (R1, R4): a warning without a record id is red with no Finish; an unconfirmed Save says "may still be"', async t => {
  const plans = batchPlans(['661', '945']);
  const ui = await panel(t, type => type === 'READ_PP_COPY_BATCH'
    ? { source: 'magento-pp-copy-batch', requestId: 'b', status: 'failed', reason: 'Stopped.', rows: [
      { sourceCode: '661', targetCode: '945', state: 'failed', detail: 'Stopped.', created: { setId: '1110' }, shopWarning: 'A copy of PP661 may be live on the real source set 658.' }] } : null);
  await ui.show([]);
  await ui.until(() => /may be live on the real source set 658/.test(ui.text()));
  assert.ok(ui.root.querySelector('.db-warn[role="alert"] strong'));
  assert.equal(ui.button('Finish this copy'), undefined);
  const saved = await panel(t, type => type === 'READ_PP_COPY_BATCH'
    ? { source: 'magento-pp-copy-batch', requestId: 'b', status: 'failed', reason: 'Stopped.', rows: [
      { sourceCode: '661', targetCode: '945', state: 'failed', detail: '', created: { setId: '1110', recordId: '968' }, rescue: { plan: plans[0], recordId: '968', setId: '1110', saved: true } }] } : null);
  await saved.show([]);
  await saved.until(() => /Record 968 may still be on the real source set 658/.test(saved.text()));
  assert.doesNotMatch(saved.text(), /is live/);
  assert.ok(saved.button('Finish this copy'));
});

// r2 live, record 976: the provider is ready about 5 s before the form's fields exist. Nothing is filled before both do.
test('copy run (fields): fields that appear after the form is ready are waited for, then filled and saved once', async t => {
  const items = [source(), listItem(42, 'AS>PP0042_Pen')];
  const plan = planFor(items);
  let asked = 0;
  const { calls } = admin(t, items, { ...duplicateSteps(plan, 968),
    fields: ({ args }: any) => { assert.equal(args, '968'); return ++asked < 4 ? { ok: false, reason: 'The form field general.attribute_set_id was found 0 time(s).' } : { ok: true, reason: '' }; } });
  const result = await runPpCopy('x1', plan, true);
  assert.equal(result.status, 'done', result.reason);
  assert.equal(asked, 4);
  assert.ok(calls.lastIndexOf('fields@main') < calls.indexOf('fillCopy@main'), 'filled only after the fields exist');
  assert.equal(calls.filter(call => call === 'fillCopy@main').length, 1);
  assert.equal(calls.filter(call => call === 'save@main').length, 1);
});

test('copy run (fields): fields that never appear stop with the red warning and Finish; nothing is filled or saved', async t => {
  const items = [source(), listItem(42, 'AS>PP0042_Pen')];
  const plan = planFor(items);
  const { calls } = admin(t, items, { ...duplicateSteps(plan, 968),
    fields: () => ({ ok: false, reason: 'The form field general.attribute_set_id was found 0 time(s).' }) });
  const result = await runPpCopy('x2', plan, true);
  assert.equal(result.status, 'failed');
  assert.match(result.reason, /Stopped at step "save": The form fields of record 968 were not ready within 0 seconds \(The form field general\.attribute_set_id was found 0 time\(s\)\)\. Nothing was filled\./);
  assert.match(result.reason, /record 968 \(a copy of PP661\) is on the REAL source set 658/);
  assert.deepEqual(result.rescue, { plan, recordId: '968', setId: '1110' });
  assert.equal(calls.includes('fillCopy@main') || calls.includes('save@main'), false);
});

test('finish run (fields): Finish waits for the fields too, and never fills or saves without them', async t => {
  const items = [source(), copyRow(968)];
  const rescue = rescueFor(items);
  const { calls } = admin(t, items, {
    follow: ({ go }) => { go(editAt(968)); return { ok: true, reason: '' }; },
    ready: () => ({ stage: 'ready', identity: 'matching' }),
    fields: () => ({ ok: false, reason: 'The form field general.option_title is not in the page yet.' }),
  });
  const result = await finishPpCopy('x3', rescue, true, undefined, true);
  assert.equal(result.status, 'failed');
  assert.match(result.reason, /were not ready .* Record 968 was not changed: it is still on the source set 658/);
  assert.equal(calls.includes('fillCopy@main') || calls.includes('save@main'), false);
});

test('page step: the copy form fields are ready only when both components and their controls exist', async t => {
  const edit = editAt(968);
  const field = (index: string, extra: Record<string, unknown> = {}) => ({ index, dataScope: 'data.general.' + index, value: () => '', visible: () => true, disabled: () => false, ...extra });
  const registry = (fields: Array<Record<string, unknown>>) => ({ require: (name: string) => name === 'uiRegistry'
    ? { filter: (query: string) => fields.filter(item => query === 'index = ' + item.index) } : undefined });
  const controls = '<select name="general[attribute_set_id][]" multiple></select><input name="general[option_title]">';
  const both = [field('attribute_set_id', { inputName: 'general[attribute_set_id]' }), field('option_title')];
  const cases: Array<[string, string, string, Record<string, unknown>, RegExp]> = [
    ['other record', edit.replace('/968/', '/969/'), controls, registry(both), /not on record 968/],
    ['no registry yet', edit, controls, {}, /registry is not available yet/],
    ['provider ready, no fields (r2)', edit, '', registry([]), /general\.attribute_set_id was found 0 time\(s\)/],
    ['title not built', edit, controls, registry([both[0]!]), /general\.option_title was found 0 time\(s\)/],
    ['not visible', edit, controls, registry([field('attribute_set_id', { visible: () => false }), both[1]!]), /attribute_set_id is not visible yet/],
    ['select not rendered yet', edit, '<input name="general[option_title]">', registry(both), /attribute_set_id is not in the page yet/],
    ['disabled control', edit, '<select name="general[attribute_set_id][]"></select><input name="general[option_title]" disabled>', registry(both), /option_title is disabled/],
  ];
  for (const [name, url, html, extra, why] of cases) {
    await t.test(name, async st => {
      await onPage(st, url, `<!doctype html><body>${html}</body>`, extra);
      const result = readPpCopyFields('968');
      assert.equal(result.ok, false); assert.match(result.reason, why);
    });
  }
  await t.test('ready', async st => {
    await onPage(st, edit, `<!doctype html><body>${controls}</body>`, registry(both));
    assert.deepEqual(readPpCopyFields('968'), { ok: true, reason: '' });
  });
  // The record id may also end the path, as readiness and isPpHelperEditUrl allow; a longer id never matches.
  for (const [name, url, ok] of [
    ['id at the end of the path', edit.replace(/\/968\/.*$/, '/968'), true],
    ['id at the end, with a slash', edit.replace(/\/968\/.*$/, '/968/'), true],
    ['a longer id at the end', edit.replace(/\/968\/.*$/, '/9680'), false],
  ] as const) {
    await t.test(name, async st => {
      await onPage(st, url, `<!doctype html><body>${controls}</body>`, registry(both));
      assert.equal(readPpCopyFields('968').ok, ok);
    });
  }
});

// Front tab: the form is built in 2 s; hidden: 15 s. A helper hidden after Duplicate comes back to the front before the waits.
test('copy run (front): a helper tab hidden after Duplicate is made active and its window focused before the form wait and the fill', async t => {
  const items = [source(), listItem(42, 'AS>PP0042_Pen')];
  const plan = planFor(items);
  const base = duplicateSteps(plan, 968);
  const { calls, helper } = admin(t, items, { ...base, follow: (ctx: any) => { const done = base.follow(ctx); if (ctx.args.action === 'duplicate') helper.active = false; return done; } });
  const result = await runPpCopy('y1', plan, true);
  assert.equal(result.status, 'done', result.reason);
  assert.equal(calls[calls.indexOf('create') + 1], 'focus 7', 'the new helper window is raised');
  const after = calls.slice(calls.indexOf('follow'));
  assert.ok(after.indexOf('front') !== -1 && after.indexOf('front') < after.indexOf('ready@main'), after.join(' '));
  assert.ok(after.indexOf('focus 7') < after.indexOf('ready@main'));
  assert.equal(after.filter(call => call === 'front').length, 1, 'only when it was hidden');
  assert.ok(after.lastIndexOf('focus 7') < after.indexOf('fillCopy@main'));
});

test('finish run (front): Finish brings its helper to the front before the waits too', async t => {
  const items = [source(), copyRow(968)];
  const rescue = rescueFor(items);
  const { calls, helper } = admin(t, items, {
    follow: ({ go }) => { go(editAt(968)); helper.active = false; return { ok: true, reason: '' }; },
    ready: () => ({ stage: 'ready', identity: 'matching' }),
    fields: () => ({ ok: false, reason: 'not yet' }),
  });
  await finishPpCopy('y2', rescue, true, undefined, true);
  const after = calls.slice(calls.indexOf('follow'));
  assert.ok(after.indexOf('front') !== -1 && after.indexOf('front') < after.indexOf('ready@main'), after.join(' '));
});

test('Run window: during a Run the helper tab opens in the Run\'s own window; a closed Run window falls back to the current one', async t => {
  const { calls } = admin(t, [source()], { follow: () => ({ ok: false, reason: 'not found' }) });
  const chrome = (globalThis as { chrome: { tabs: { create: (props: Record<string, unknown>) => Promise<unknown> } } }).chrome;
  const create = chrome.tabs.create, made: Array<Record<string, unknown>> = [];
  chrome.tabs.create = async props => { made.push(props); if (props.windowId === 66) throw new Error('No window with id: 66.'); return create(props); };
  t.after(() => setPpRunWindow(undefined));
  setPpRunWindow(55);
  await openPpEditHelper(new URL(ADMIN).hostname, '700', 'AS>PP1000_X (PP661)');
  assert.equal(made[0]!.windowId, 55);
  setPpRunWindow(66);
  await openPpEditHelper(new URL(ADMIN).hostname, '700', 'AS>PP1000_X (PP661)');
  assert.deepEqual(made.slice(1).map(props => props.windowId), [66, undefined], 'the closed window is dropped, the tab opens in the current window');
  assert.deepEqual(ppRunWindow(), {});
  assert.equal(calls.filter(call => call === 'create').length, 2);
});

// Live r15 (15 Dec): PP42 -> PP1008 (record 986). Item 0 has a blank name and initialize "true"; item 1 has no
// initialize key, and Magento's Save of the copy added "initialize": "true" to it. Nothing else differed.
const PP42_FACES = [{ record_id: '0', key_id: 'k1', name: 'Face 1', sort: '1', store_view: '0' }];
const pp42Items = (savedByMagento: boolean) => [
  { record_id: '0', parent: 'k1', name: '', name_option: '1', sort: '1', initialize: 'true' },
  { record_id: '1', parent: 'k1', name: '11', name_option: '11', sort: '1', ...(savedByMagento ? { initialize: 'true' } : {}) },
];
test('read back (PP42): only the initialize key Magento\'s Save adds is equal; every other options difference still fails', () => {
  const plan = planFor();
  const src42 = { ...source(), options: optionsJson(PP42_FACES, pp42Items(false)) };
  const srcRecord = listOf([src42]).records![0]!;
  const saved = (items: unknown[]) => listItem(968, plan.setName, { attribute_set_id: ['1110'], option_title: plan.optionTitle, translations: LABELS, options: optionsJson(PP42_FACES, items) });
  const failedFields = (items: unknown[], now: unknown = src42) =>
    ppCopyReadBack(listOf([now, saved(items)]).records!, plan, '968', '1110', srcRecord).filter(check => !check.pass).map(check => check.field);
  assert.deepEqual(failedFields(pp42Items(true)), [], 'the r15 copy passes');
  const items = pp42Items(true);
  assert.deepEqual(failedFields([items[0], { ...items[1], initialize: 'false' }]), ['Faces and techniques'], 'another initialize value');
  assert.deepEqual(failedFields([items[0], { ...items[1], sort: '2' }]), ['Faces and techniques'], 'another field');
  assert.deepEqual(failedFields([items[0], { ...items[1], name: '12' }]), ['Faces and techniques'], 'another name');
  assert.deepEqual(failedFields([items[1]]), ['Faces and techniques'], 'a row lost');
  // The source went through no Save: initialize appearing on it is still a change.
  assert.deepEqual(failedFields(pp42Items(true), { ...src42, options: optionsJson(PP42_FACES, pp42Items(true)) }), ['Source record unchanged']);
  assert.equal(ppSavedOptions('not json'), 'not json', 'text that is not JSON is compared as it is');
});
