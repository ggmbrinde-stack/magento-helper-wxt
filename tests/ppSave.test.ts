import test from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error - jsdom ships no types and is only used by DOM tests.
import { JSDOM } from 'jsdom';
import { pressPpSave, readPpItemPairs, readPpSaveOutcome, ppItemPair, ppSortCapture } from '../src/page/features/pp-scan/save';
import { isPpHelperEditUrl, savePpForm, helperState, PP_WRITES_OFF_REASON, PP_FORM_NOT_LOADED } from '../src/entrypoints/background/ppFreshForm';
import { activatePpOptionsTab, scanCurrentPpDraft } from '../src/page/features/pp-scan/page';
import { placePpItemRows } from '../src/page/features/pp-scan/apply';
import { ppSavedVerification } from '../src/dashboard/sections/ui/ppPreviewModel';
import { ppCopySetName } from '../src/entrypoints/background/ppCopyPlan';
import { readPpCopyFields } from '../src/page/features/pp-scan/copy';
import { readPpPageVisibility } from '../src/page/features/pp-scan/remove';
import type { ScanPpDraftResponse } from '../src/core/messages';

// The page guard refuses a form whose title or Attribute Set it cannot read, so test pages carry both.
const FORM = '<input name="general[option_title]" value="PP 430 Aventais"><select name="general[attribute_set_id][]" multiple><option value="9" selected>AS&gt;PP0430_Aventais</option></select>';
function withPage(html: string, run: (document: any) => void): void {
  const dom = new JSDOM(`<!doctype html><html><body>${html}${FORM}</body></html>`, {
    url: 'https://bestofgifts.pt/admin/toogas_attributesetcustomoptions/attributesetcustomoptions/edit/attributesetcustomoptions_id/42/',
  });
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { value: dom.window.document, configurable: true });
  try {
    run(dom.window.document);
  } finally {
    dom.window.close();
    if (previous) Object.defineProperty(globalThis, 'document', previous);
    else Reflect.deleteProperty(globalThis, 'document');
  }
}

// chrome.scripting serialises the function alone, so any module-scope name is undefined.
const detach = (fn: unknown): (() => any) => new Function(`return (${String(fn)})`)();

test('Sort diagnostic keeps only row fields across pre-save and stored reads', () => {
  const collection = (rows: ScanPpDraftResponse['items']['rows']): ScanPpDraftResponse['items'] =>
    ({ state: 'available', rows, truncated: false, identifierGaps: 0, skippedPositions: [] });
  const snapshot: ScanPpDraftResponse = {
    version: 1, status: 'ok', entityId: '42', routePath: '/admin/key/secret',
    general: { privateField: 'secret' }, warnings: [],
    locations: collection([{ position: 0, values: { key_id: 'k1', name: '{"1":"Face 1"}' }, translations: {} }]),
    items: collection([{ position: 0, values: { record_id: 'r1', parent: 'k1', name_option: '11', sort: '1', privateField: 'secret' }, translations: {} }]),
    itemLabels: { r1: 'Laser Metal' },
  };
  const before = ppSortCapture(snapshot, 100);
  const after = ppSortCapture({ ...snapshot, items: collection([{ ...snapshot.items.rows[0]!,
    values: { ...snapshot.items.rows[0]!.values, sort: '2' } }]) }, 200);
  assert.deepEqual(before, { at: 100, available: true, truncated: false,
    rows: [{ face: 'Face 1', name: 'Laser Metal', catalogueId: '11', sort: '1' }] });
  assert.equal(after.rows[0]!.sort, '2');
  assert.deepEqual(ppSortCapture(undefined, 300), { at: 300, available: false, truncated: false, rows: [] });
  assert.doesNotMatch(JSON.stringify({ before, after }), /secret|\/admin\/key/);
});

test('the injected Save helpers need no module scope', () => {
  withPage('<button id="save" type="button">Save</button><div class="message-success">Saved.</div>', (document: any) => {
    let clicks = 0;
    document.querySelector('#save').addEventListener('click', () => { clicks += 1; });
    const pressed = detach(pressPpSave)();
    assert.equal(pressed.clicked, true);
    assert.equal(clicks, 1);
    const outcome = detach(readPpSaveOutcome)();
    assert.deepEqual(outcome.success, ['Saved.']);
  });
});

test('the helper address is matched by record, not by key or query', () => {
  const base = 'https://bestofgifts.pt/admin/toogas_attributesetcustomoptions/attributesetcustomoptions/edit/attributesetcustomoptions_id/';
  assert.equal(isPpHelperEditUrl(`${base}42/key/abc123/`, '42'), true);
  assert.equal(isPpHelperEditUrl(`${base}42/?SID=xyz`, '42'), true);
  assert.equal(isPpHelperEditUrl(`${base}42/`, '42'), true);
  assert.equal(isPpHelperEditUrl(`${base}43/key/abc123/`, '42'), false);
  assert.equal(isPpHelperEditUrl('https://bestofgifts.pt/admin/toogas_attributesetcustomoptions/attributesetcustomoptions/index/', '42'), false);
  assert.equal(isPpHelperEditUrl(undefined, '42'), false);
});

test('the native Save is pressed, never Save and Continue', () => {
  withPage('<div class="page-actions"><button id="save" type="button">Save</button>' +
    '<button id="save_and_continue" type="button">Save and Continue Edit</button></div>', (document: any) => {
    const clicked: string[] = [];
    document.querySelector('#save').addEventListener('click', () => clicked.push('save'));
    document.querySelector('#save_and_continue').addEventListener('click', () => clicked.push('continue'));
    const result = pressPpSave();
    assert.equal(result.clicked, true);
    assert.equal(result.label, 'Save');
    assert.deepEqual(clicked, ['save']);
  });
});

test('a disabled Save is refused, not clicked', () => {
  withPage('<button id="save" type="button" disabled>Save</button>', (document: any) => {
    let clicks = 0;
    document.querySelector('#save').addEventListener('click', () => { clicks += 1; });
    const result = pressPpSave();
    assert.equal(result.clicked, false);
    assert.match(result.reason, /disabled/);
    assert.equal(clicks, 0);
  });
});

test('a missing Save is reported instead of guessed', () => {
  withPage('<div class="page-actions"><a href="#">Back</a></div>', () => {
    const result = pressPpSave();
    assert.equal(result.clicked, false);
    assert.match(result.reason, /not found/);
  });
});

test('a Save inside a modal is never used', () => {
  withPage('<div class="modal-popup"><button id="save" type="button">Save</button></div>' +
    '<button data-ui-id="page-actions-buttons-save" type="button">Save</button>', (document: any) => {
    const clicked: string[] = [];
    for (const node of Array.from(document.querySelectorAll('button')) as any[]) {
      node.addEventListener('click', () => clicked.push(node.closest('.modal-popup') ? 'modal' : 'page'));
    }
    const result = pressPpSave();
    assert.equal(result.clicked, true);
    assert.deepEqual(clicked, ['page']);
  });
});

test('Magento success and validation messages are read back', () => {
  withPage('<div class="message-success">You saved the custom option.</div>' +
    '<div class="admin__field-error">Name is required.</div>' +
    '<div id="mhx-pp-catalog"><div class="message-error">extension note</div></div>', (document: any) => {
    const outcome = readPpSaveOutcome();
    assert.deepEqual(outcome.success, ['You saved the custom option.']);
    assert.deepEqual(outcome.errors, ['Name is required.']);
  });
});

test('the read-back compares the written rows with the stored ones', () => {
  const snapshot = {
    version: 1,
    status: 'ok',
    entityId: '42',
    routePath: '/toogas_attributesetcustomoptions/attributesetcustomoptions/edit/attributesetcustomoptions_id/42',
    general: {},
    locations: {
      state: 'available', truncated: false, identifierGaps: 0, skippedPositions: [],
      rows: [{ position: 0, values: { key_id: 'k1', name: { '1': 'Face 1' } }, translations: {} }],
    },
    items: {
      state: 'available', truncated: false, identifierGaps: 0, skippedPositions: [],
      rows: [
        { position: 0, values: { parent: 'k1', name_option: '1', record_id: '0' }, translations: {} },
        { position: 1, values: { parent: 'k1', name_option: '11', record_id: '1' }, translations: {} },
      ],
    },
    warnings: [],
  } as unknown as ScanPpDraftResponse;
  const result = ppSavedVerification([
    { magentoFace: 'Face 1', technique: 'Tampografia 1 Cor', catalogueId: '1' },
    { magentoFace: 'face 1', technique: 'Laser Metal', catalogueId: '11' },
    { magentoFace: 'Face 2', technique: 'Laser Metal', catalogueId: '11' },
  ], snapshot);
  assert.equal(result.checked, 3);
  assert.equal(result.found.length, 2);
  assert.equal(result.missing.length, 1);
  assert.deepEqual(result.misplaced, [], 'the stored rows keep the planned order');
  assert.match(result.missing[0]!, /Face 2/);
});

test('the injected row reader uses the same keys as the plan, so a reloaded form is caught', () => {
  withPage('<table><tr><td>' +
    '<select name="groups[0][options][sub_options_items][0][parent]"><option value="k1" selected>Face 1</option></select>' +
    '<select name="groups[0][options][sub_options_items][0][name_option]"><option value="">-- Please Select --</option>' +
    '<option value="11" selected>Laser Metal</option></select>' +
    '</td></tr></table>', () => {
    const read = detach(readPpItemPairs);
    assert.deepEqual(read(), [ppItemPair('Face 1', '11')]);
    assert.deepEqual(read(), [ppItemPair('face  1', '11')]);
    assert.notDeepEqual(read(), [ppItemPair('Face 2', '11')]);
  });
});

test('the save pre-check reader reports a repeated pair once per row', () => {
  withPage('<table><tr><td>' +
    '<select name="groups[0][options][sub_options_items][0][parent]"><option value="k1" selected>Caixa</option></select>' +
    '<select name="groups[0][options][sub_options_items][0][name_option]"><option value="19" selected>Laser</option></select>' +
    '</td></tr><tr><td>' +
    '<select name="groups[0][options][sub_options_items][1][parent]"><option value="k1" selected>Caixa</option></select>' +
    '<select name="groups[0][options][sub_options_items][1][name_option]"><option value="19" selected>Laser</option></select>' +
    '</td></tr></table>', () => {
    const read = detach(readPpItemPairs);
    assert.deepEqual(read(), [ppItemPair('Caixa', '19'), ppItemPair('Caixa', '19')]);
  });
});

test('the read-back needs one stored copy for each written row', () => {
  const stored = (ids: string[]): ScanPpDraftResponse => ({
    version: 1, status: 'ok', entityId: '42',
    routePath: '/toogas_attributesetcustomoptions/attributesetcustomoptions/edit/attributesetcustomoptions_id/42',
    general: {},
    locations: { state: 'available', truncated: false, identifierGaps: 0, skippedPositions: [],
      rows: [{ position: 0, values: { key_id: 'k1', name: { '1': 'Caixa' } }, translations: {} }] },
    items: { state: 'available', truncated: false, identifierGaps: 0, skippedPositions: [],
      rows: ids.map((id, position) => ({ position, values: { parent: 'k1', name_option: id, record_id: String(position) }, translations: {} })) },
    warnings: [],
  } as unknown as ScanPpDraftResponse);
  const rows = [
    { magentoFace: 'Caixa', technique: 'Laser', catalogueId: '19' },
    { magentoFace: 'Caixa', technique: 'Laser', catalogueId: '19' },
  ];
  const two = ppSavedVerification(rows, stored(['19', '19']));
  assert.equal(two.found.length, 2); assert.equal(two.missing.length, 0);
  assert.deepEqual(two.misplaced, []);
  // One stored copy can only answer for one written row.
  const one = ppSavedVerification(rows, stored(['19']));
  assert.equal(one.found.length, 1); assert.equal(one.missing.length, 1);
});

// PP429 is UNCERTAIN (possibly partially applied) and PP601 is protected: Save is never pressed.
for (const [where, html, code] of [
  ['paired code', '', 'PP429'],
  ['form title', '<input name="general[option_title]" value="AS>PP0601 Canetas">', '430'],
  ['attribute set', '<select name="general[attribute_set_id]"><option value="1">AS>PP0430_X</option><option value="2" selected>AS>PP0601_Y</option></select>', '430'],
] as const) {
  test(`the injected Save refuses PP429/PP601 from the ${where} without pressing`, () => {
    withPage(`${html}<button id="save" type="button">Save</button>`, (document: any) => {
      let clicks = 0;
      document.querySelector('#save').addEventListener('click', () => { clicks += 1; });
      const pressed = (detach(pressPpSave) as (ppCode: string) => any)(code);
      assert.equal(pressed.clicked, false);
      assert.match(pressed.reason, /^Refused: .*PP(429|601)\..*Save was not pressed\./);
      assert.equal(clicks, 0);
    });
  });
}

test('the injected Save still presses for a non-protected PP', () => {
  withPage('<input name="general[option_title]" value="PP 430"><button id="save" type="button">Save</button>', (document: any) => {
    let clicks = 0;
    document.querySelector('#save').addEventListener('click', () => { clicks += 1; });
    assert.equal((detach(pressPpSave) as (ppCode: string) => any)('430').clicked, true);
    assert.equal(clicks, 1);
  });
});

const helperUrl = 'https://bestofgifts.pt/admin_fixture/toogas_attributesetcustomoptions/attributesetcustomoptions/edit/attributesetcustomoptions_id/42/key/PRIVATE/';
function saveChrome(title: string | null, fields = true): { calls: string[]; restore: () => void } {
  const globals = globalThis as any, previous = globals.chrome, calls: string[] = [];
  const empty = { state: 'available', rows: [], truncated: false, identifierGaps: 0, skippedPositions: [] };
  globals.chrome = {
    storage: { session: { get: async () => ({ ppFilledHelperTab: { tabId: 5, entityId: '42' } }), set: async () => undefined, remove: async () => undefined } },
    tabs: { get: async () => ({ id: 5, url: helperUrl, status: 'complete' }), update: async (id: number) => { calls.push('front ' + id); return { id, windowId: 2 }; } },
    windows: { update: async (id: number) => { calls.push('window ' + id); return {}; } },
    scripting: { executeScript: async (options: any) => {
      const name = options.func === activatePpOptionsTab ? 'activate' : options.func === placePpItemRows ? 'place'
        : options.func === scanCurrentPpDraft ? 'scan' : options.func === pressPpSave ? 'press'
        : options.func === readPpCopyFields ? 'fields' : 'other';
      calls.push(name);
      if (name === 'fields') return [{ frameId: 0, result: fields ? { ok: true, reason: '' } : { ok: false, reason: 'not built' } }];
      if (name === 'place') return [{ frameId: 0, result: { total: 0, ordered: 0 } }];
      if (name === 'scan' && title === null) throw new Error('scan failed');
      if (name === 'scan') return [{ frameId: 0, result: { version: 1, status: 'ok', entityId: '42', providerEntityId: '42',
        routePath: '/x', general: { option_title: title }, locations: empty, items: empty, warnings: [] } }];
      if (name === 'press') return [{ frameId: 0, result: { clicked: false, label: '', reason: 'test stops here' } }];
      return [{ frameId: 0, result: null }];
    } },
  };
  return { calls, restore: () => { globals.chrome = previous; } };
}

test('the background Save refuses an unconfirmed request, PP429, PP601 and a missing code before touching a tab', async () => {
  const fake = saveChrome('PP 430');
  try {
    const cases: Array<[unknown, RegExp]> = [
      [{ ppCode: '430' }, /needs your confirmation/],
      [{ ppCode: '430', confirm: 'true' }, /needs your confirmation/],
      [{ ppCode: 'PP429', confirm: true }, /PP429 is UNCERTAIN/],
      [{ ppCode: '601', confirm: true }, /PP601 is protected/],
      [{ confirm: true }, /paired Notion PP code is missing/],
    ];
    for (const [gate, reason] of cases) {
      const response = await savePpForm('save-1', '42', 5, [], undefined, 'append', gate as any, true);
      assert.equal(response.status, 'invalid');
      assert.match(response.reason, reason);
    }
    const entity = await savePpForm('save-1', '601', 5, [], undefined, 'append', { ppCode: '430', confirm: true }, true);
    assert.match(entity.reason, /Magento entity 601 is a protected PP record/);
    assert.deepEqual(fake.calls, []);
  } finally { fake.restore(); }
});

test('the background Save refuses a PP601 form title before any row is placed again', async () => {
  const fake = saveChrome('AS>PP0601 Canetas');
  try {
    const response = await savePpForm('save-2', '42', 5, [], undefined, 'append', { ppCode: '430', confirm: true }, true);
    assert.equal(response.status, 'blocked');
    assert.match(response.reason, /the Magento form title names PP601/);
    assert.equal(response.keptOpen, true);
    assert.deepEqual(fake.calls.filter(call => ['activate', 'fields'].indexOf(call) === -1 && !/^(front|window) /.test(call)), ['scan']);
  } finally { fake.restore(); }
});

test('the background Save refuses a form it cannot read for its PP code, before any row is placed', async () => {
  const fake = saveChrome(null);
  try {
    const response = await savePpForm('save-4', '42', 5, [], undefined, 'append', { ppCode: '430', confirm: true }, true);
    assert.equal(response.status, 'blocked');
    assert.match(response.reason, /could not be read to check its PP code/);
    assert.equal(fake.calls.includes('place'), false);
    assert.equal(fake.calls.includes('press'), false);
  } finally { fake.restore(); }
});

test('the background Save hands the paired code to the page press for a non-protected PP', async () => {
  const fake = saveChrome('PP 430');
  try {
    const response = await savePpForm('save-3', '42', 5, [], undefined, 'append', { ppCode: 'PP430', confirm: true }, true);
    assert.deepEqual(fake.calls.filter(call => ['activate', 'fields'].indexOf(call) === -1 && !/^(front|window) /.test(call)).slice(0, 2), ['scan', 'place']);
    assert.deepEqual(fake.calls.slice(0, 3), ['front 5', 'window 2', 'fields'], 'in front and the fields ready before anything else');
    assert.equal(fake.calls.includes('press'), true);
    assert.equal(response.status, 'blocked');
    assert.equal(response.reason, 'test stops here');
  } finally { fake.restore(); }
});

test('background Save refuses at once while the lane is off, before confirm and PP checks, with no tab or script call', async () => {
  const fake = saveChrome('PP 430');
  const globals = globalThis as any, chrome = globals.chrome, touched: string[] = [];
  globals.chrome = new Proxy(chrome, { get: (target, key) => { touched.push(String(key)); return target[key]; } });
  try {
    for (const gate of [{ ppCode: '430', confirm: true }, { ppCode: '601', confirm: true }, {}]) {
      for (const response of [
        await savePpForm('save-off', '42', 5, [], undefined, 'append', gate),
        await savePpForm('save-off', '42', 5, [], undefined, 'append', gate, false),
      ]) {
        assert.equal(response.status, 'invalid');
        assert.equal(response.reason, PP_WRITES_OFF_REASON);
        assert.equal(response.keptOpen, false);
      }
    }
    assert.deepEqual(touched, []);
    assert.deepEqual(fake.calls, []);
  } finally { globals.chrome = chrome; fake.restore(); }
});

// Copy PP presses this same Save on the Duplicate page: title PP_<title>, Attribute Set = the new set only.
test('the injected Save on a Copy PP form: allowed when its fields are read, refused before they render', () => {
  const setName = ppCopySetName('1001', 'Aventais', '558');
  const run = (rendered: boolean) => {
    const dom = new JSDOM('<!doctype html><body><button id="save" type="button">Save</button></body>', { url:
      'https://bestofgifts.pt/admin/toogas_attributesetcustomoptions/attributesetcustomoptions/edit/attributesetcustomoptions_id/977/' });
    const globals = globalThis as any, previous = Object.getOwnPropertyDescriptor(globalThis, 'document'), oldRequire = globals.require;
    Object.defineProperty(globalThis, 'document', { value: dom.window.document, configurable: true });
    const fields = [{ index: 'option_title', dataScope: 'data.general.option_title', value: () => 'PP_Aventais' },
      { index: 'attribute_set_id', dataScope: 'data.general.attribute_set_id', value: () => ['812'],
        options: () => [{ value: '555', label: 'AS>PP0558_Aventais' }, { value: '812', label: setName }] }];
    globals.require = rendered ? (name: string) => name === 'uiRegistry' ? { filter: (query: string) => fields.filter(item => query === 'index = ' + item.index) } : undefined : undefined;
    let clicks = 0;
    dom.window.document.querySelector('#save')!.addEventListener('click', () => { clicks += 1; });
    try { return { ...(detach(pressPpSave) as (ppCode: string) => any)('1001'), clicks }; }
    finally {
      globals.require = oldRequire; dom.window.close();
      if (previous) Object.defineProperty(globalThis, 'document', previous); else Reflect.deleteProperty(globalThis, 'document');
    }
  };
  assert.match(setName, /^AS>PP1001_Aventais \(PP558\)$/);
  const allowed = run(true);
  assert.equal(allowed.clicked, true); assert.equal(allowed.clicks, 1);
  const early = run(false);
  assert.equal(early.clicked, false); assert.equal(early.clicks, 0);
  assert.match(early.reason, /^Refused: the Magento form title could not be read\..*Save was not pressed\./);
});

test('the background Save brings the helper to the front, waits for the fields, and refuses when they never appear', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_900_000_000_000 });
  const fake = saveChrome('PP 430', false);
  try {
    const pending = savePpForm('save-never', '42', 5, [], 3, 'append', { ppCode: '430', confirm: true }, true);
    let done = false; void pending.then(() => { done = true; });
    for (let i = 0; i < 400 && !done; i++) { for (let j = 0; j < 20; j++) await Promise.resolve(); t.mock.timers.tick(500); }
    const response = await pending;
    assert.equal(response.status, 'unavailable');
    assert.equal(response.reason, PP_FORM_NOT_LOADED);
    assert.equal(response.keptOpen, true);
    assert.deepEqual(fake.calls.slice(0, 3), ['front 5', 'window 2', 'fields'], 'focus comes before the first field read');
    assert.equal(fake.calls.some(call => ['activate', 'place', 'press', 'scan'].includes(call)), false, 'nothing was clicked or read further');
    assert.deepEqual(fake.calls.slice(-2), ['front 3', 'window 2'], 'the dashboard comes back to the front');
  } finally { fake.restore(); }
});

// Reviewer N3 (2026-12-10): a state read while Save is on the save address must not drop the marker,
// and a save Magento rejects (back on edit/<id> with the posted values) keeps the form named.
test('the background Save keeps a rejected form named, also when the state is read mid-save', async () => {
  const globals = globalThis as any, previous = globals.chrome;
  const empty = { state: 'available', rows: [], truncated: false, identifierGaps: 0, skippedPositions: [] };
  let stored: any = { tabId: 5, entityId: '42', requestId: 'apply-n3' }, url = helperUrl, midSave: any;
  globals.chrome = {
    storage: { session: { get: async () => (stored ? { ppFilledHelperTab: stored } : {}),
      set: async (value: any) => { stored = value.ppFilledHelperTab; }, remove: async () => { stored = undefined; } } },
    tabs: { get: async () => ({ id: 5, url, status: 'complete' }), update: async (id: number) => ({ id, windowId: 2 }), remove: async () => assert.fail('never closed') },
    windows: { update: async () => ({}) },
    scripting: { executeScript: async (options: any) => {
      if (options.func === readPpCopyFields) return [{ frameId: 0, result: { ok: true, reason: '' } }];
      if (options.func === placePpItemRows) return [{ frameId: 0, result: { total: 0, ordered: 0 } }];
      if (options.func === scanCurrentPpDraft) return [{ frameId: 0, result: { version: 1, status: 'ok', entityId: '42', providerEntityId: '42',
        routePath: '/x', general: { option_title: 'PP 430' }, locations: empty, items: empty, warnings: [] } }];
      if (options.func === pressPpSave) { url = helperUrl.replace('/edit/', '/save/'); return [{ frameId: 0, result: { clicked: true, label: 'Save', reason: '' } }]; }
      if (options.func === readPpSaveOutcome) {
        midSave = await helperState(9);
        url = helperUrl;
        return [{ frameId: 0, result: { success: [], errors: ['Synthetic Magento rejection'] } }];
      }
      return [{ frameId: 0, result: null }];
    } },
  };
  try {
    // Earlier tests in this bundle leave tab 5 in memory: a read on another address forgets it first.
    const kept = stored; stored = undefined; url = 'https://bestofgifts.pt/admin_fixture/sales/order/';
    assert.deepEqual(await helperState(9), { status: 'idle' });
    stored = kept; url = helperUrl;
    const response = await savePpForm('save-n3', '42', 5, [], undefined, 'append', { ppCode: '430', confirm: true }, true);
    assert.equal(response.status, 'rejected'); assert.equal(response.keptOpen, true);
    assert.deepEqual(midSave, { status: 'unsaved-form', requestId: 'apply-n3', keptTabId: 5 }, 'the save address does not drop the marker');
    assert.deepEqual(stored, { tabId: 5, entityId: '42', requestId: 'apply-n3' });
    assert.deepEqual(await helperState(9), { status: 'unsaved-form', requestId: 'apply-n3', keptTabId: 5 });
    // Once no Save runs, the same tab on another address is forgotten (N1 still holds).
    url = helperUrl.replace('/edit/', '/save/');
    assert.deepEqual(await helperState(9), { status: 'idle' });
  } finally { globals.chrome = previous; }
});

// Live r11: the read-back after Save reloads the form, and Magento draws the technique list only after its Options
// tab opens. The read-back opens it again (every 3 s, at most 3 times) and reads until the list is there.
function savedChrome(catalogueAfter: number, listedBeforePress = true, hidden = false) {
  const globals = globalThis as any, previous = globals.chrome;
  const rows = { state: 'available', rows: [{ position: 0, values: { record_id: 'r1', parent: 'k1', name_option: '11', sort: '1' }, translations: {} }],
    truncated: false, identifierGaps: 0, skippedPositions: [] };
  const locations = { ...rows, rows: [{ position: 0, values: { key_id: 'k1', name: '{"1":"Face 1"}' }, translations: {} }] };
  const state = { pressed: false, readBackActivations: 0, readBackScans: 0, looks: 0 };
  globals.chrome = {
    storage: { session: { get: async () => ({ ppFilledHelperTab: { tabId: 5, entityId: '42' } }), set: async () => undefined, remove: async () => undefined } },
    tabs: { get: async () => ({ id: 5, url: helperUrl, status: 'complete' }), update: async (id: number) => ({ id, windowId: 2 }), remove: async () => undefined },
    windows: { update: async () => ({}) },
    scripting: { executeScript: async (options: any) => {
      if (options.func === readPpCopyFields) return [{ frameId: 0, result: { ok: true, reason: '' } }];
      if (options.func === readPpPageVisibility) { state.looks++; return [{ frameId: 0, result: hidden ? 'hidden' : 'visible' }]; }
      if (options.func === placePpItemRows) return [{ frameId: 0, result: { total: 0, ordered: 0 } }];
      if (options.func === pressPpSave) { state.pressed = true; return [{ frameId: 0, result: { clicked: true, label: 'Save', reason: '' } }]; }
      if (options.func === readPpSaveOutcome) return [{ frameId: 0, result: { success: ['You saved the record.'], errors: [] } }];
      if (options.func === activatePpOptionsTab && state.pressed) state.readBackActivations++;
      if (options.func === scanCurrentPpDraft) {
        if (state.pressed) state.readBackScans++;
        const listed = state.pressed ? state.readBackActivations >= catalogueAfter : listedBeforePress;
        return [{ frameId: 0, result: { version: 1, status: 'ok', entityId: '42', providerEntityId: '42', routePath: '/x',
          general: { option_title: 'PP 430' }, locations, items: rows, warnings: [], ...(listed ? { catalogue: [{ id: '11', label: 'Laser Metal' }] } : {}) } }];
      }
      return [{ frameId: 0, result: null }];
    } },
  };
  return { state, restore: () => { globals.chrome = previous; } };
}
async function savedWithTimers(t: any, catalogueAfter: number) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_900_000_000_000 });
  const fake = savedChrome(catalogueAfter);
  try {
    const pending = savePpForm('save-rb', '42', 5, [], undefined, 'append', { ppCode: '430', confirm: true }, true);
    let done = false; void pending.then(() => { done = true; });
    for (let i = 0; i < 400 && !done; i++) { for (let j = 0; j < 20; j++) await Promise.resolve(); t.mock.timers.tick(150); }
    return { response: await pending, state: fake.state, elapsed: Date.now() - 1_900_000_000_000 };
  } finally { fake.restore(); }
}

test('the Save read-back opens the Options tab again until the technique list is there', async t => {
  const { response, state } = await savedWithTimers(t, 2);
  assert.equal(response.status, 'saved');
  assert.deepEqual(response.snapshot?.catalogue, [{ id: '11', label: 'Laser Metal' }], 'the saved form comes back with its technique list');
  assert.equal(state.readBackActivations, 2, 'opened a second time, then read');
});

test('a Save read-back whose technique list never shows is returned as read after the deadline, with no list', async t => {
  const { response, state, elapsed } = await savedWithTimers(t, 99);
  assert.equal(response.status, 'saved', 'the stored rows are still checked by their ids');
  assert.ok(response.snapshot && !response.snapshot.catalogue, 'no list: a caller comparing labels must refuse it');
  assert.equal(state.readBackActivations, 3, 'at most 3 times');
  assert.ok(state.readBackScans > 3, 'read until the deadline');
  assert.ok(elapsed >= 30_000, `bounded by the 30-second read-back deadline (${elapsed} ms)`);
});

// Reviewer (r12): a Run's Save is pressed only when the form read right before the press is exactly the plan.
async function runSave(t: any, check: (form: any) => string, listedBeforePress = true, hidden = false) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_900_000_000_000 });
  const fake = savedChrome(1, listedBeforePress, hidden), seen: any[] = [];
  try {
    const pending = savePpForm('save-run', '42', 5, [], undefined, 'append', { ppCode: '430', confirm: true, check: form => { seen.push(form); return check(form); } }, true);
    let done = false; void pending.then(() => { done = true; });
    for (let i = 0; i < 400 && !done; i++) { for (let j = 0; j < 20; j++) await Promise.resolve(); t.mock.timers.tick(150); }
    return { response: await pending, pressed: fake.state.pressed, seen, looks: fake.state.looks };
  } finally { fake.restore(); }
}
test('Run Save: the form read right before the press is judged by the Run; exactly the plan is saved', async t => {
  const { response, pressed, seen } = await runSave(t, () => '');
  assert.deepEqual([response.status, pressed], ['saved', true]);
  assert.equal(seen.length, 1, 'judged once, before the press');
  assert.deepEqual(seen[0].catalogue, [{ id: '11', label: 'Laser Metal' }]);
});
test('Run Save: a form that differs from the plan right before the press is not saved; the form stays open', async t => {
  const { response, pressed } = await runSave(t, () => 'The form does not hold exactly the planned options right before Save.');
  assert.deepEqual([response.status, pressed, response.keptOpen, response.tabId], ['blocked', false, true, 5]);
  assert.equal(response.reason, 'The form does not hold exactly the planned options right before Save. Save was not pressed.');
});
test('Run Save: a form read without its technique list right before the press is not judged and not saved', async t => {
  const { response, pressed, seen } = await runSave(t, () => '', false);
  assert.deepEqual([response.status, pressed, seen.length], ['blocked', false, 0]);
  assert.match(response.reason, /technique list.*Save was not pressed\.$/);
});

test('Run Save: Save is never pressed in a hidden helper page; the form stays open', async t => {
  const { response, pressed, looks } = await runSave(t, () => '', true, true);
  assert.deepEqual([response.status, pressed, response.keptOpen, response.visibility], ['blocked', false, true, 'hidden']);
  assert.match(response.reason, /Run window was hidden.*Save was not pressed\. Nothing was changed\.$/);
  assert.ok(looks > 2, 'looked again for up to 10 s');
});
test('Run Save: a shown helper page is pressed, and the visibility goes with the answer', async t => {
  const { response, pressed } = await runSave(t, () => '');
  assert.deepEqual([response.status, pressed, response.visibility], ['saved', true, 'visible']);
});

// Review N1 (14 Dec): the page is shown first, so the form judged by the Run is the page as shown at the press.
test('Run Save: a hidden helper page is never read and judged (checked before the form)', async t => {
  let judged = 0;
  const { response, pressed } = await runSave(t, () => { judged++; return ''; }, true, true);
  assert.deepEqual([response.status, pressed, judged], ['blocked', false, 0]);
});
