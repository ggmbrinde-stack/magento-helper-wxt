import test from 'node:test';
import assert from 'node:assert/strict';
import { h, render } from 'preact';
import { act } from 'preact/test-utils';
// @ts-expect-error - untyped transitive dependency
import { JSDOM } from 'jsdom';
import { PpPreview, ppTitleWithoutCode, ppVerdict, type PpVerdictInput } from '../src/dashboard/sections/ui/PpPreview';
import { PpBatchWork, ppBatchCounts, ppPreviewBatchResult, ppAttentionResult, type PpBatchResult } from '../src/dashboard/sections/ui/PpBatchWork';
import { PP_IGNORED_LOCATION_TABLE_WARNING } from '../src/dashboard/sections/ui/ppPreviewModel';
import { ppReviewLabel, ppConfirmGate, ppConfirmedChanged, ppListFresh, catalogProblems, loadPpIndex, ppCatalogueStatus, ppCatalogueReason, PP_NEUTRAL_NOTICE, PP_NOT_LOADED } from '../src/dashboard/sections/ui/ppPreviewModel';
import { handleAuditMessage } from '../src/entrypoints/background/routers/audit';
import type { PpCatalogIndexRow, PpCatalogResponse } from '../src/shared/ppCatalog';
import type { PpFreshFormResponse } from '../src/core/messages';
import { listItem, listRead, respond } from './ppListFixture';

const row = (n: number, code = String(n)): PpCatalogIndexRow => ({ pageId: '00000000-0000-0000-0000-' + String(n).padStart(12, '0'), code, name: 'PP ' + n, reviewStatus: 'A rever' });
const page = (rows: PpCatalogIndexRow[], next: string | null = null) => ({ status: 'page', rows, hasMore: !!next, nextCursor: next, checkedAt: '2026-11-16T10:00:00Z', reason: 'Summary page' });
const desired = (record = row(1, ' 0049 ')): PpCatalogResponse => ({ status: 'found', code: record.code!, checkedAt: '2026-11-16T10:00:00Z', reason: 'Reference read',
  definition: { pageId: record.pageId!, code: record.code!, name: '<img src=x onerror=alert(1)>', reviewStatus: 'A rever', faces: ['Face 1'],
    options: ['Laser'], techniques: null, faceCount: null, locationCount: 6, body: ['No established assignments'], warnings: ['Global lists do not establish per-location assignments'], lastEditedAt: null } });
const fresh = (requestId: string, entityId = '966'): PpFreshFormResponse => ({ source: 'fresh-magento-form-load', requestId, entityId, status: 'partial',
  cleanup: 'closed', reason: 'Fresh form loaded', host: 'bestofgifts.pt', readAt: 1_900_000_000_000,
  snapshot: { version: 1, status: 'partial', entityId, providerEntityId: entityId, providerAttributeSetId: '479', generalAttributeSetId: ['479'],
    routePath: '/toogas_attributesetcustomoptions/attributesetcustomoptions/edit/attributesetcustomoptions_id/' + entityId,
    scannedAt: 1_900_000_000_000, general: { option_title: 'Fresh native title', sort_order: '', price: 0 },
    locations: { state: 'available', rows: [], skippedPositions: [], identifierGaps: 0, truncated: false },
    items: { state: 'missing', rows: [], skippedPositions: [], identifierGaps: 0, truncated: false }, warnings: ['Item collection missing'] } });

const cancelled = (requestId: string, failed = false): PpFreshFormResponse => ({ source: 'fresh-magento-form-load', requestId,
  entityId: '966', status: failed ? 'cleanup-failed' : 'cancelled', cleanup: failed ? 'failed' : 'closed',
  reason: failed ? 'Helper could not close' : 'Helper closed', ...(failed ? { leftoverTabId: 77 } : {}) });

test('index loads pages sequentially, preserves exact identities and certifies coverage only at exhaustion', async () => {
  const calls: (string | undefined)[] = [], progress: number[] = [];
  const result = await loadPpIndex(async cursor => { calls.push(cursor); return cursor ? page([row(2, '0049')]) : page([row(1, ' 0049 ')], 'next'); }, rows => progress.push(rows.length), () => false);
  assert.deepEqual(calls, [undefined, 'next']); assert.deepEqual(progress, [1, 2]); assert.equal(result.coverage, 'complete');
  assert.deepEqual(result.rows.map(r => r.code), [' 0049 ', '0049']); assert.deepEqual(catalogProblems(result.rows), [null, null]);
});

test('duplicate codes and missing/null/invalid identities remain explicit without aliases', () => {
  const rows = [row(1, '49'), row(2, '49'), row(3, '0049'), { ...row(4), code: null }, { ...row(5), pageId: null },
    { ...row(6), name: null }, row(7, ' '), row(8, 'x'.repeat(129))];
  assert.deepEqual(catalogProblems(rows), ['Duplicate exact business code', 'Duplicate exact business code', null,
    'Missing business code', 'Missing or invalid Notion page ID', 'Unreadable title', 'Missing business code', 'Unsupported business code length']);
});

for (const scenario of ['cursor-missing', 'cursor-repeated', 'id-repeated', 'malformed', 'auth', 'network']) {
  test('index incomplete state: ' + scenario, async () => {
    let calls = 0;
    const result = await loadPpIndex(async () => {
      calls++;
      if (scenario === 'malformed') return {};
      if (scenario === 'auth') return { ...page([]), status: 'auth', reason: 'Authentication required' };
      if (scenario === 'network' && calls > 1) throw new Error('PRIVATE');
      if (scenario === 'cursor-missing') return { ...page([row(1)]), hasMore: true };
      return page([row(scenario === 'id-repeated' ? 1 : calls)], 'same-cursor');
    }, () => {}, () => false);
    assert.notEqual(result.coverage, 'complete'); assert.ok(calls <= 2); assert.doesNotMatch(result.reason, /PRIVATE/);
    if (scenario === 'network') assert.equal(result.rows.length, 1);
  });
}

test('cancellation stops page scheduling and ignores the in-flight page result', async () => {
  let stopped = false, calls = 0;
  const result = await loadPpIndex(async () => { calls++; stopped = true; return page([row(1)], 'next'); }, () => assert.fail('late progress'), () => stopped);
  assert.equal(result.coverage, 'cancelled'); assert.equal(calls, 1); assert.deepEqual(result.rows, []);
  stopped = false; calls = 0;
  const kept = await loadPpIndex(async () => { calls++; return page([row(1)], 'next'); }, () => { stopped = true; }, () => stopped);
  assert.equal(kept.coverage, 'cancelled'); assert.equal(kept.rows.length, 1); assert.equal(calls, 1);
});

test('page and wall-clock coverage caps are explicit partial results', async t => {
  let calls = 0;
  const capped = await loadPpIndex(async () => page([row(++calls)], 'cursor-' + calls), () => {}, () => false);
  assert.equal(calls, 50); assert.equal(capped.coverage, 'partial'); assert.match(capped.reason, /50 pages/);
  t.mock.timers.enable({ apis: ['Date'], now: 1_900_000_000_000 });
  const timed = await loadPpIndex(async () => { t.mock.timers.tick(60_001); return page([row(1)]); }, () => assert.fail('expired result'), () => false);
  assert.equal(timed.coverage, 'partial'); assert.match(timed.reason, /time limit/); assert.equal(timed.rows.length, 0);
});

test('index request requires the exact extension dashboard sender', async () => {
  const globals = globalThis as any, old = globals.chrome;
  let storageCalls = 0;
  globals.chrome = { runtime: { getURL: () => 'chrome-extension://fixture/dashboard.html' }, storage: { local: { get: async () => { storageCalls++; return {}; } } } };
  try {
    for (const senderUrl of ['https://bestofgifts.pt/admin/', 'chrome-extension://other/dashboard.html', 'chrome-extension://fixture/sidepanel.html']) {
      const response: any = await new Promise(resolve => handleAuditMessage({ type: 'FETCH_PP_CATALOG_INDEX_PAGE' }, { senderUrl, sendResponse: resolve }));
      assert.equal(response.status, 'unavailable');
    }
    assert.equal(storageCalls, 0);
    const response: any = await new Promise(resolve => handleAuditMessage({ type: 'FETCH_PP_CATALOG_INDEX_PAGE' }, { senderUrl: 'chrome-extension://fixture/dashboard.html#/ppPreview', senderFrameId: 0, sendResponse: resolve }));
    assert.equal(response.status, 'auth'); assert.equal(storageCalls, 1);
  } finally { globals.chrome = old; }
});

// The old helper-tab form read is the fallback now; these tests reach it through its toggle.
function fixture(connectionResult?: any, mode: 'form' | 'list' = 'form') {
  const dom = new JSDOM('<!doctype html><div id="app"></div>', { url: 'chrome-extension://fixture/dashboard.html#/ppPreview' });
  const globals = globalThis as any, previous = new Map<string, PropertyDescriptor | undefined>();
  for (const key of ['window', 'document', 'Event', 'HTMLElement']) { previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key)); Object.defineProperty(globalThis, key, { configurable: true, value: dom.window[key] }); }
  const oldChrome = globals.chrome;
  const pending: { message: any; resolve: (value: any) => void; reject: (reason: Error) => void }[] = [], messages: any[] = [];
  globals.chrome = { runtime: { sendMessage: (message: any) => {
    messages.push(message);
    if (message.type === 'GET_PP_FRESH_FORM_STATE') return Promise.resolve(globals.__helperState ?? { status: 'idle' });
    if (message.type === 'READ_PP_BATCH') return Promise.resolve(globals.__runReply ?? { source: 'pp-batch', requestId: '', status: 'none', reason: '', rows: [] });
    if (message.type === 'READ_PP_COPY_BATCH') return Promise.resolve(globals.__copyReply ?? { source: 'magento-pp-copy-batch', requestId: '', status: 'none', reason: '', rows: [] });
    if (message.type === 'CHECK_PP_CONNECTION' && connectionResult !== 'pending') return Promise.resolve(connectionResult ?? { status: 'ready', reason: 'Connection ready', tabs: [{ tabId: 88, selectionToken: 'a'.repeat(64), host: 'bestofgifts.pt', kind: message.referenceSource === 'options-grid' ? 'options-grid' : 'edit', loading: false }] });
    return new Promise((resolve, reject) => pending.push({ message, resolve, reject }));
  } } };
  const root = document.getElementById('app')!;
  act(() => render(h(PpPreview, {}), root));
  if (mode === 'form') act(() => Array.from(root.querySelectorAll('button')).find(b => b.textContent === 'Use the old form read')!.click());
  const button = (text: string) => Array.from(root.querySelectorAll('button')).find(b => b.textContent === text)!;
  const click = (text: string) => act(() => button(text).click());
  const resolve = async (type: string, value: any, occurrence = 0) => { const item = pending.filter(p => p.message.type === type)[occurrence]!;
    assert.ok(item, type); await act(async () => { item.resolve(value); for (let i = 0; i < 30; i++) await Promise.resolve(); }); };
  const reject = async (type: string, occurrence = 0) => { const item = pending.filter(p => p.message.type === type)[occurrence]!;
    assert.ok(item, type); await act(async () => { item.reject(new Error('Synthetic rejected request')); for (let i = 0; i < 30; i++) await Promise.resolve(); }); };
  const field = (name: string) => Array.from(root.querySelectorAll('label')).find(label => label.textContent!.startsWith(name))!.querySelector<HTMLInputElement | HTMLSelectElement>('input,select')!;
  const change = (name: string, value: string) => act(() => { const control = field(name); control.value = value; control.dispatchEvent(new dom.window.Event(control.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })); });
  const checkRow = (n: number) => act(() => root.querySelectorAll<HTMLInputElement>('table input[type="checkbox"]')[n]!.click());
  // Clicks the title cell of a step 1 row, which picks that record for Single.
  const catalogueRows = () => Array.from(root.querySelectorAll<HTMLTableRowElement>('table.db-table--select tbody tr'));
  const pickRow = (n: number) => act(() => (catalogueRows()[n]!.children[2] as HTMLElement).click());
  const flush = async () => { await act(async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); }); };
  const pair = () => act(() => root.querySelector<HTMLInputElement>('input[type="checkbox"]:not([aria-label])')!.click());
  const connect = async () => { await act(async () => { button('Check Magento connection').click(); for (let i = 0; i < 30; i++) await Promise.resolve(); }); };
  const prepare = async () => { click('Load PP catalogue'); await resolve('FETCH_PP_CATALOG_INDEX_PAGE', page([row(1, ' 0049 '), row(2, '50')])); checkRow(0); checkRow(1);
    pickRow(0); change('Exact Magento custom-option entity ID', '966'); await connect(); pair(); };
  const noWrites = () => assert.equal(messages.some(message => message.type === 'APPLY_PP_PLAN' || message.type === 'SAVE_PP_FORM'), false);
  const previewDisabled = () => root.querySelector<HTMLButtonElement>('button[aria-busy]')!.disabled;
  return { root, pending, messages, click, button, resolve, reject, noWrites, previewDisabled, change, checkRow, pickRow, catalogueRows, flush, field, pair, prepare, connect,
    unmount: () => act(() => render(null, root)),
    close: () => { act(() => render(null, root)); globals.chrome = oldChrome; dom.window.close(); for (const [key, descriptor] of previous) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); } } };
}

test('multi-selection preserves exact identities during parallel reads and rendering remains read-only/text-safe', async () => {
  const f = fixture();
  try {
    assert.equal(f.pending.length, 0); assert.equal(f.previewDisabled(), true);
    assert.match(f.root.textContent!, /Reads loaded Grid rows only/);
    assert.doesNotMatch(f.root.textContent!, /No existing Magento edit tab is needed/);
    await f.prepare(); assert.match(f.root.textContent!, /Picked  0049  · 2 ticked for Batch/);
    assert.doesNotMatch(f.root.textContent!, /Selection changed/, 'no stale notice before any preview');
    f.change('Search loaded codes or titles', '50'); assert.match(f.root.textContent!, /Picked  0049  · 2 ticked for Batch/); assert.match(f.root.textContent!, /1 match\(es\), 1 visible/);
    f.change('Search loaded codes or titles', ''); assert.equal(f.root.querySelectorAll('table input:checked').length, 2);
    f.click('Preview selected PP');
    assert.deepEqual(f.pending.find(p => p.message.type === 'FETCH_PP_PREVIEW_CATALOG')!.message, { type: 'FETCH_PP_PREVIEW_CATALOG', code: ' 0049 ' });
    assert.equal(f.pending.filter(p => p.message.type === 'READ_PP_FRESH_FORM').length, 1, 'Magento starts in parallel with Notion');
    assert.doesNotMatch(f.root.textContent!, /Fresh native title/);
    await f.resolve('FETCH_PP_PREVIEW_CATALOG', desired());
    const request = f.pending.find(p => p.message.type === 'READ_PP_FRESH_FORM')!.message;
    assert.equal(request.entityId, '966'); assert.equal('tabId' in request, false);
    assert.equal(request.referenceSource, 'options-grid');
    await f.resolve('READ_PP_FRESH_FORM', fresh(request.requestId));
    assert.match(f.root.textContent!, /Fresh form load, not a saved-server snapshot/);
    assert.match(f.root.textContent!, /Fresh native title/); assert.match(f.root.textContent!, /A rever/);
    assert.match(f.root.textContent!, /Magento fresh form/); assert.match(f.root.textContent!, /<img src=x onerror=alert\(1\)>/);
    assert.match(f.root.textContent!, /Notion lists \(property values/); assert.equal(f.root.querySelector('img'), null);
    assert.equal(f.root.querySelector('img'), null); assert.match(f.root.textContent!, /<img src=x/);
    assert.ok(Array.from(f.root.querySelectorAll('button')).every(b => b.type === 'button'));
    f.noWrites();
    assert.ok(f.messages.every(m => !['LIST_PP_PREVIEW_TABS', 'READ_PP_PREVIEW_DRAFT'].includes(m.type)));
    assert.doesNotMatch(f.root.innerHTML, /PRIVATE|form_key|\/key\//);
  } finally { f.close(); }
});

test('duplicate/missing catalogue rows are blocked; new loads clear selections and discard older pages', async () => {
  const f = fixture();
  try {
    f.click('Load PP catalogue'); f.click('Stop catalogue load'); f.click('Load PP catalogue');
    await f.resolve('FETCH_PP_CATALOG_INDEX_PAGE', page([row(2, 'dup'), row(3, 'dup'), { ...row(4), code: null }]), 1);
    await f.resolve('FETCH_PP_CATALOG_INDEX_PAGE', page([row(1, 'OLD')]), 0);
    assert.doesNotMatch(f.root.textContent!, /OLD/); assert.match(f.root.textContent!, /Duplicate exact business code|Missing business code/);
    assert.ok(Array.from(f.root.querySelectorAll<HTMLInputElement>('table input')).every(input => input.disabled));
    f.click('Load PP catalogue'); await f.resolve('FETCH_PP_CATALOG_INDEX_PAGE', page([row(1)]), 2); f.checkRow(0);
    assert.match(f.root.textContent!, /1 ticked for Batch/); f.click('Load PP catalogue'); assert.match(f.root.textContent!, /0 ticked for Batch/);
  } finally { f.close(); }
});

for (const scenario of ['mismatch', 'multiple', 'rejected'] as const) {
test('abandoned parallel read cancels the same request and retains failed cleanup: ' + scenario, async () => {
  const f = fixture();
  try {
    await f.prepare(); f.click('Preview selected PP');
    const request = f.pending.find(p => p.message.type === 'READ_PP_FRESH_FORM')!.message;
    if (scenario === 'rejected') await f.reject('FETCH_PP_PREVIEW_CATALOG');
    else {
      const wrong = desired(); wrong.definition!.pageId = row(2).pageId!;
      await f.resolve('FETCH_PP_PREVIEW_CATALOG', scenario === 'mismatch' ? wrong :
        { status: 'multiple', code: ' 0049 ', checkedAt: '2026-11-16', reason: 'Multiple exact matches' });
    }
    assert.deepEqual(f.pending.filter(p => p.message.type === 'CANCEL_PP_FRESH_FORM').map(p => p.message),
      [{ type: 'CANCEL_PP_FRESH_FORM', requestId: request.requestId }]);
    await f.resolve('CANCEL_PP_FRESH_FORM', cancelled(request.requestId, true));
    assert.match(f.root.textContent!, /Helper tab 77 could not be closed/);
    assert.equal(f.previewDisabled(), true);
    await f.resolve('READ_PP_FRESH_FORM', fresh(request.requestId));
    assert.match(f.root.textContent!, /Helper tab 77 could not be closed/);
    assert.doesNotMatch(f.root.textContent!, /Fresh native title|Show raw Magento snapshot/);
    assert.equal(f.previewDisabled(), true);
    assert.equal(f.pending.filter(p => p.message.type === 'READ_PP_FRESH_FORM').length, 1);
    f.noWrites();
    f.click('Stop preview / close helper tab');
    assert.equal(f.pending.filter(p => p.message.type === 'CANCEL_PP_FRESH_FORM')[1]!.message.requestId, request.requestId);
    await f.resolve('CANCEL_PP_FRESH_FORM', cancelled(request.requestId), 1);
    assert.doesNotMatch(f.root.textContent!, /Helper tab 77 could not be closed/);
  } finally { f.close(); }
});
}

test('a failed form cleanup remains visible when cancellation replies closed', async () => {
  const f = fixture();
  try {
    await f.prepare(); f.click('Preview selected PP');
    const request = f.pending.find(p => p.message.type === 'READ_PP_FRESH_FORM')!.message;
    await f.reject('FETCH_PP_PREVIEW_CATALOG');
    await f.resolve('READ_PP_FRESH_FORM', cancelled(request.requestId, true));
    await f.resolve('CANCEL_PP_FRESH_FORM', cancelled(request.requestId));
    assert.match(f.root.textContent!, /Helper tab 77 could not be closed/);
    assert.equal(f.previewDisabled(), true); f.noWrites();
  } finally { f.close(); }
});

test('a duplicate discovered on a later page clears the affected selection and active pairing', async () => {
  const f = fixture();
  try {
    f.click('Load PP catalogue'); await f.resolve('FETCH_PP_CATALOG_INDEX_PAGE', page([row(1, '49')], 'next'));
    f.checkRow(0); f.pickRow(0); f.change('Exact Magento custom-option entity ID', '966'); f.pair();
    assert.match(f.root.textContent!, /Picked 49 · 1 ticked for Batch/);
    await f.resolve('FETCH_PP_CATALOG_INDEX_PAGE', page([row(2, '49')]), 1);
    assert.match(f.root.textContent!, /None picked · 0 ticked for Batch/); assert.match(f.root.textContent!, /Duplicate exact business code/);
    assert.equal(f.previewDisabled(), true);
    assert.equal(f.pending.some(p => p.message.type === 'FETCH_PP_PREVIEW_CATALOG'), false);
  } finally { f.close(); }
});

test('identity edits invalidate both sources, prevent overlapping previews, and retain cleanup failure even for stale reads', async () => {
  const f = fixture();
  try {
    await f.prepare(); f.click('Preview selected PP'); await f.resolve('FETCH_PP_PREVIEW_CATALOG', desired());
    const request = f.pending.find(p => p.message.type === 'READ_PP_FRESH_FORM')!.message;
    f.change('Exact Magento custom-option entity ID', '967'); assert.equal(f.root.querySelector<HTMLButtonElement>('button[aria-busy]')!.disabled, true);
    assert.equal(f.pending.find(p => p.message.type === 'CANCEL_PP_FRESH_FORM')!.message.requestId, request.requestId);
    const failed = { ...fresh(request.requestId), status: 'cleanup-failed', cleanup: 'failed', leftoverTabId: 77, reason: 'Helper could not close' };
    await f.resolve('CANCEL_PP_FRESH_FORM', failed); await f.resolve('READ_PP_FRESH_FORM', failed);
    assert.match(f.root.textContent!, /Helper tab 77 could not be closed/); assert.doesNotMatch(f.root.textContent!, /Fresh native title/);
    assert.equal(f.previewDisabled(), true);
    f.click('Stop preview / close helper tab'); await f.resolve('CANCEL_PP_FRESH_FORM', { ...fresh(request.requestId), status: 'cancelled' }, 1);
    await f.connect(); f.pair(); assert.equal(f.previewDisabled(), false);
  } finally { f.close(); }
});

test('Stop settles both parallel replies before a new preview and ignores foreign cancellation identity', async () => {
  const f = fixture();
  try {
    await f.prepare(); f.click('Preview selected PP'); f.click('Stop preview / close helper tab');
    const request = f.pending.find(p => p.message.type === 'READ_PP_FRESH_FORM')!.message;
    assert.equal(f.pending.find(p => p.message.type === 'CANCEL_PP_FRESH_FORM')!.message.requestId, request.requestId);
    await f.resolve('READ_PP_FRESH_FORM', fresh(request.requestId));
    await f.resolve('FETCH_PP_PREVIEW_CATALOG', desired());
    assert.equal(f.previewDisabled(), true, 'the cancellation reply is still pending');
    assert.doesNotMatch(f.root.textContent!, /Fresh native title|Show raw Magento snapshot/);
    await f.resolve('CANCEL_PP_FRESH_FORM', cancelled(request.requestId));
    assert.equal(f.previewDisabled(), false);
    f.click('Preview selected PP');
    const next = f.pending.filter(p => p.message.type === 'READ_PP_FRESH_FORM')[1]!.message;
    assert.notEqual(next.requestId, request.requestId);
    f.click('Stop preview / close helper tab');
    assert.equal(f.pending.filter(p => p.message.type === 'CANCEL_PP_FRESH_FORM')[1]!.message.requestId, next.requestId);
    await f.resolve('CANCEL_PP_FRESH_FORM', cancelled(request.requestId, true), 1);
    assert.doesNotMatch(f.root.textContent!, /Helper tab 77 could not be closed/, 'foreign cleanup cannot replace current helper state');
    await f.resolve('FETCH_PP_PREVIEW_CATALOG', desired(), 1);
    assert.equal(f.previewDisabled(), true, 'the second read is still pending');
    await f.resolve('READ_PP_FRESH_FORM', fresh(next.requestId), 1);
    assert.doesNotMatch(f.root.textContent!, /Fresh native title|Show raw Magento snapshot/); f.noWrites();
    assert.equal(f.pending.filter(p => p.message.type === 'CANCEL_PP_FRESH_FORM').length, 2);
  } finally { f.close(); }
});

test('unmount cancels the same parallel read and discards all late replies', async () => {
  const f = fixture();
  try {
    await f.prepare(); f.click('Preview selected PP');
    const request = f.pending.find(p => p.message.type === 'READ_PP_FRESH_FORM')!.message;
    f.unmount();
    assert.equal(f.pending.find(p => p.message.type === 'CANCEL_PP_FRESH_FORM')!.message.requestId, request.requestId);
    await f.resolve('CANCEL_PP_FRESH_FORM', cancelled(request.requestId, true));
    await f.resolve('READ_PP_FRESH_FORM', fresh(request.requestId));
    await f.resolve('FETCH_PP_PREVIEW_CATALOG', desired());
    assert.equal(f.root.textContent, ''); f.noWrites();
    assert.equal(f.pending.filter(p => p.message.type === 'CANCEL_PP_FRESH_FORM').length, 1);
  } finally { f.close(); }
});

test('a mismatched fresh-form snapshot is rejected without rendering either associated preview', async () => {
  const f = fixture();
  try {
    await f.prepare(); f.click('Preview selected PP'); await f.resolve('FETCH_PP_PREVIEW_CATALOG', desired());
    const request = f.pending.find(p => p.message.type === 'READ_PP_FRESH_FORM')!.message;
    const response = fresh(request.requestId); response.snapshot!.providerEntityId = '49';
    await f.resolve('READ_PP_FRESH_FORM', response);
    assert.match(f.root.textContent!, /did not match the target/);
    assert.doesNotMatch(f.root.textContent!, /Fresh native title|Desired: Notion/);
    await f.resolve('CANCEL_PP_FRESH_FORM', cancelled(request.requestId)); f.noWrites();
  } finally { f.close(); }
});

test('address source is explicit and switching to the exact-record reader clears the old pairing', async () => {
  const f = fixture();
  try {
    await f.prepare(); f.change('Magento address source', 'exact-record');
    assert.equal(f.previewDisabled(), true); assert.match(f.root.textContent!, /2 ticked for Batch/);
    assert.match(f.root.textContent!, /Keep one edit tab open for this entity/);
    await f.connect(); f.pair(); f.click('Preview selected PP'); await f.resolve('FETCH_PP_PREVIEW_CATALOG', desired());
    const request = f.pending.find(p => p.message.type === 'READ_PP_FRESH_FORM')!.message;
    assert.equal(request.referenceSource, 'exact-record');
    await f.resolve('READ_PP_FRESH_FORM', { ...fresh(request.requestId), reference: { kind: 'exact-record' } });
    assert.match(f.root.textContent!, /Address source: exact-record/);
  } finally { f.close(); }
});

test('grid failure and readiness checkpoints render safe diagnostics without a comparison or automatic source switch', async () => {
  const f = fixture();
  try {
    await f.prepare(); f.click('Preview selected PP'); await f.resolve('FETCH_PP_PREVIEW_CATALOG', desired());
    const request = f.pending.find(p => p.message.type === 'READ_PP_FRESH_FORM')!.message;
    await f.resolve('READ_PP_FRESH_FORM', { source: 'fresh-magento-form-load', requestId: request.requestId, entityId: '966', status: 'unavailable', cleanup: 'closed',
      reason: 'No matching snapshot within the readiness budget', reference: { kind: 'options-grid', grid: { status: 'found', loadedRows: 20, totalRows: 20, page: 1, pageSize: 200, filtered: true, freshness: 'loaded-unverified' } },
      readiness: { checks: 60, extractions: 10, elapsedMs: 30000, lastScanStatus: 'unavailable', warningCodes: ['provider-unavailable'],
        last: { document: 'complete', stage: 'provider-unavailable', registry: 'available', provider: 'unavailable', data: 'unknown', identity: 'unknown', blockedAccessor: false } } });
    assert.match(f.root.textContent!, /Readiness checks: 60/); assert.match(f.root.textContent!, /Elapsed: 30.0s/);
    assert.match(f.root.textContent!, /provider-unavailable/); assert.match(f.root.textContent!, /Reads loaded Grid rows only/);
    assert.doesNotMatch(f.root.textContent!, /Fresh native title|Show raw Magento snapshot/);
    assert.match(f.root.textContent!, /No usable Magento snapshot/);
    assert.equal(f.pending.filter(p => p.message.type === 'READ_PP_FRESH_FORM').length, 1);
    assert.equal((Array.from(f.root.querySelectorAll('label')).find(label => label.textContent!.startsWith('Magento address source'))!.querySelector('select')!).value, 'options-grid');
  } finally { f.close(); }
});


test('draft fallback requires an explicit tab and labels unsaved state throughout comparison', async () => {
  const f = fixture();
  try {
    await f.prepare(); f.change('Magento address source', 'current-draft');
    await f.connect(); assert.equal(f.previewDisabled(), true);
    // Picking the tab re-checks the connection by itself, with that tab's token.
    const checks = () => f.messages.filter(m => m.type === 'CHECK_PP_CONNECTION');
    const before = checks().length;
    f.change('Detected source tab', '88'); await f.flush();
    assert.equal(checks().length, before + 1);
    assert.deepEqual(checks().at(-1)!.selection.tabId, 88); assert.equal(checks().at(-1)!.selection.selectionToken, 'a'.repeat(64));
    assert.match(f.root.textContent!, /Magento address ready/);
    f.pair();
    f.click('Preview selected PP'); await f.resolve('FETCH_PP_PREVIEW_CATALOG', desired());
    const request = f.pending.find(p => p.message.type === 'READ_PP_FRESH_FORM')!.message;
    assert.equal(request.referenceSource, 'current-draft'); assert.equal(request.selection.tabId, 88);
    const response = fresh(request.requestId);
    response.source = 'current-open-page-draft'; response.cleanup = 'not-created'; response.reason = 'Unsaved draft';
    response.reference = { kind: 'current-draft' }; response.snapshot!.general.option_title = 'Unsaved edit';
    await f.resolve('READ_PP_FRESH_FORM', response);
    assert.match(f.root.textContent!, /This is the open draft, with unsaved edits/);
    assert.match(f.root.textContent!, /Magento title: Unsaved edit/);
    assert.match(f.root.textContent!, /This is the open draft, with unsaved edits. Source changes need a new preview/);
    assert.match(f.root.textContent!, /Magento current draft/);
    assert.doesNotMatch(f.root.textContent!, /Current: FRESH MAGENTO FORM LOAD|Not an existing user draft/);
    assert.ok(Array.from(f.root.querySelectorAll('details summary')).some(node => node.textContent === 'Show raw Magento snapshot'));
    f.change('Magento address source', 'options-grid');
    assert.doesNotMatch(f.root.textContent!, /Magento title: Unsaved edit/);
    assert.equal(f.previewDisabled(), true);
  } finally { f.close(); }
});


test('no eligible Grid connection blocks preview before Notion details or Magento read', async () => {
  const f = fixture({ status: 'no-source', reason: 'No eligible Options Grid tab. Open the Grid or explicitly choose CURRENT DRAFT.', tabs: [] });
  try {
    await f.prepare();
    assert.match(f.root.textContent!, /Connection no-source\./);
    assert.equal(f.previewDisabled(), true);
    f.click('Preview selected PP');
    assert.equal(f.messages.some(m => m.type === 'FETCH_PP_PREVIEW_CATALOG' || m.type === 'READ_PP_FRESH_FORM'), false);
  } finally { f.close(); }
});

test('connection replies after entity changes cannot enable or relabel a stale selection', async () => {
  const f = fixture('pending');
  try {
    await f.prepare();
    f.change('Exact Magento custom-option entity ID', '967');
    await f.resolve('CHECK_PP_CONNECTION', { status: 'ready', reason: 'STALE CONNECTION', tabs: [{ tabId: 88, selectionToken: 'a'.repeat(64), host: 'bestofgifts.pt', kind: 'options-grid', loading: false }] });
    assert.doesNotMatch(f.root.textContent!, /STALE CONNECTION/);
    assert.equal(f.previewDisabled(), true);
  } finally { f.close(); }
});

test('the merged page has no Single/Batch tabs; ticked codes sit in one results table and a row opens that PP', async () => {
  const f = fixture();
  try {
    await f.prepare();
    assert.equal(f.root.querySelectorAll('[role="tab"]').length, 0);
    for (const gone of ['Current code', 'Open this code in Single', 'Next code', 'Choose codes in Single']) assert.doesNotMatch(f.root.textContent!, new RegExp(gone));
    assert.match(f.root.textContent!, /0 of 2 done/);
    assert.match(f.root.textContent!, /2 queued/);
    assert.match(f.root.textContent!, /2 left/);
    assert.deepEqual(queueStatus(f.root), [[' 0049 ', 'Waiting'], ['50', 'Waiting']]);
    // Skip is offered for flagged rows only, and Open is only a pick, never a write.
    assert.equal(Array.from(f.root.querySelectorAll('button')).some(b => b.textContent === 'Skip'), false);
    openRow(f.root, '50');
    assert.equal(f.catalogueRows()[1]!.getAttribute('aria-current'), 'true');
    assert.equal(resultRows(f.root)[1]!.getAttribute('aria-current'), 'true', 'the open row is marked');
    assert.match(f.root.textContent!, /Pairing 50 · PP 2 with Magento entity \(not entered\)/);
    assert.equal(f.messages.some(m => m.type === 'APPLY_PP_PLAN' || m.type === 'SAVE_PP_FORM' ||
      m.type === 'READ_PP_FRESH_FORM'), false);
  } finally { f.close(); }
});

test('opening a batch code keeps the source and tab, clears the entity ID and pairing, and re-validates the tab', async () => {
  const f = fixture();
  try {
    await f.prepare(); f.change('Magento address source', 'exact-record'); await f.connect(); f.pair();
    f.click('Preview selected PP'); await f.resolve('FETCH_PP_PREVIEW_CATALOG', desired());
    const request = f.pending.find(p => p.message.type === 'READ_PP_FRESH_FORM')!.message;
    await f.resolve('READ_PP_FRESH_FORM', { ...fresh(request.requestId), reference: { kind: 'exact-record' } });
    assert.match(f.root.textContent!, /Fresh native title/);
    openRow(f.root, '50');
    assert.equal((f.field('Magento address source') as HTMLSelectElement).value, 'exact-record');
    assert.equal((f.field('Exact Magento custom-option entity ID') as HTMLInputElement).value, '');
    assert.equal(f.root.querySelector<HTMLInputElement>('input[type="checkbox"]:not([aria-label])')!.checked, false);
    assert.doesNotMatch(f.root.textContent!, /Fresh native title/);
    assert.match(f.root.textContent!, /Not checked/);
    assert.equal(f.previewDisabled(), true);
    // The kept tab goes into the next check with its token; preview stays blocked until it passes.
    f.change('Exact Magento custom-option entity ID', '970');
    assert.equal(f.previewDisabled(), true);
    await f.connect();
    const check = f.messages.filter(m => m.type === 'CHECK_PP_CONNECTION').at(-1)!;
    assert.equal(check.entityId, '970'); assert.equal(check.referenceSource, 'exact-record');
    assert.equal(check.selection.tabId, 88); assert.equal(check.selection.selectionToken, 'a'.repeat(64));
    f.pair(); assert.equal(f.previewDisabled(), false);
    f.noWrites();
  } finally { f.close(); }
});

test('a kept tab that no longer qualifies for the new entity ID is dropped and preview stays blocked', async () => {
  const f = fixture('pending');
  try {
    f.click('Load PP catalogue'); await f.resolve('FETCH_PP_CATALOG_INDEX_PAGE', page([row(1, '49'), row(2, '50')]));
    f.pickRow(0); f.change('Exact Magento custom-option entity ID', '966');
    await f.connect();
    await f.resolve('CHECK_PP_CONNECTION', { status: 'ready', reason: 'Connection ready', tabs: [{ tabId: 88, selectionToken: 'a'.repeat(64), host: 'bestofgifts.pt', kind: 'options-grid', loading: false }] });
    // Picking another record keeps the tab but drops the connection verdict.
    f.pickRow(1);
    assert.match(f.root.textContent!, /Not checked/);
    assert.match(f.root.textContent!, /Kept tab 88\. Check the connection again for this entity ID\./);
    f.change('Exact Magento custom-option entity ID', '970'); await f.connect();
    assert.doesNotMatch(f.root.textContent!, /Kept tab 88/, 'hidden while the check runs');
    const check = f.messages.filter(m => m.type === 'CHECK_PP_CONNECTION').at(-1)!;
    assert.equal(check.selection.tabId, 88);
    await f.resolve('CHECK_PP_CONNECTION', { status: 'changed', reason: 'Select the detected source tab explicitly. If it changed, check the connection again.', tabs: [] }, 1);
    assert.equal((f.field('Detected source tab') as HTMLSelectElement).value, '');
    assert.equal(f.previewDisabled(), true);
    assert.match(f.root.textContent!, /Next: Check the connection in Point at Magento: Select the detected source tab explicitly/);
  } finally { f.close(); }
});

test('clicking a row picks the record; ticks only queue; a new pick clears the entity ID, pairing and preview', async () => {
  const f = fixture();
  try {
    f.click('Load PP catalogue');
    await f.resolve('FETCH_PP_CATALOG_INDEX_PAGE', page([row(1, '49'), row(2, '50'), row(3, '50x'), { ...row(4), code: null }]));
    assert.match(f.root.textContent!, /Next: Pick a PP row above\./);
    // A tick queues the row for Batch without picking it.
    f.checkRow(1);
    assert.match(f.root.textContent!, /None picked · 1 ticked for Batch/);
    assert.equal(f.root.querySelector('tr[aria-current]'), null);
    // A problem row can be neither picked nor focused.
    f.pickRow(3);
    assert.equal(f.root.querySelector('tr[aria-current]'), null);
    assert.equal(f.catalogueRows()[3]!.hasAttribute('tabindex'), false);
    f.pickRow(0);
    assert.match(f.root.textContent!, /Picked 49 · 1 ticked for Batch/);
    assert.match(f.root.textContent!, /Next: Enter the Magento entity ID in Point at Magento\./);
    f.change('Exact Magento custom-option entity ID', '966'); await f.connect(); f.pair();
    f.click('Preview selected PP'); await f.resolve('FETCH_PP_PREVIEW_CATALOG', desired(row(1, '49')));
    const request = f.pending.find(p => p.message.type === 'READ_PP_FRESH_FORM')!.message;
    await f.resolve('READ_PP_FRESH_FORM', fresh(request.requestId));
    assert.match(f.root.textContent!, /Fresh native title/);
    // Clicking the picked row again changes nothing.
    f.pickRow(0);
    assert.match(f.root.textContent!, /Fresh native title/);
    // Unticking a row never touches the pick.
    f.checkRow(1);
    assert.match(f.root.textContent!, /Picked 49 · 0 ticked for Batch/); assert.match(f.root.textContent!, /Fresh native title/);
    // Roving focus: only the picked row is a Tab stop, and it carries an accessible name and state.
    const stops = () => f.catalogueRows().map(tr => tr.getAttribute('tabindex'));
    assert.deepEqual(stops(), ['0', '-1', '-1', null]);
    assert.equal(f.catalogueRows()[0]!.getAttribute('aria-label'), 'PP 49 · PP 1, picked');
    assert.equal(f.catalogueRows()[1]!.getAttribute('aria-label'), 'PP 50 · PP 2, press Enter to pick');
    const key = (target: Element, name: string) => act(() => { target.dispatchEvent(new (globalThis as any).window.KeyboardEvent('keydown', { key: name, bubbles: true })); });
    // Arrows move focus without picking, and skip the problem row.
    act(() => f.catalogueRows()[0]!.focus());
    key(f.catalogueRows()[0]!, 'ArrowDown');
    assert.equal(document.activeElement, f.catalogueRows()[1]);
    key(f.catalogueRows()[1]!, 'ArrowDown');
    assert.equal(document.activeElement, f.catalogueRows()[2]);
    key(f.catalogueRows()[2]!, 'ArrowDown');
    assert.equal(document.activeElement, f.catalogueRows()[2], 'the problem row below is not focusable, so focus stays');
    key(f.catalogueRows()[2]!, 'ArrowUp');
    assert.equal(document.activeElement, f.catalogueRows()[1]);
    assert.match(f.root.textContent!, /Picked 49 · /); assert.match(f.root.textContent!, /Fresh native title/);
    // Enter and Space on a row's Batch checkbox never pick that row.
    const box = f.catalogueRows()[1]!.querySelector('input')!;
    key(box, 'Enter'); key(box, ' ');
    assert.match(f.root.textContent!, /Picked 49 · /); assert.match(f.root.textContent!, /Fresh native title/);
    // Space on a row picks it, and the old preview, ID and pairing are gone.
    key(f.catalogueRows()[1]!, ' ');
    assert.match(f.root.textContent!, /Picked 50 · /);
    assert.deepEqual(stops(), ['-1', '0', '-1', null]);
    assert.doesNotMatch(f.root.textContent!, /Fresh native title/);
    assert.match(f.root.textContent!, /Selection changed\. The preview is stale/);
    assert.equal((f.field('Exact Magento custom-option entity ID') as HTMLInputElement).value, '');
    assert.equal(f.root.querySelector<HTMLInputElement>('input[type="checkbox"]:not([aria-label])')!.checked, false);
    assert.equal(f.previewDisabled(), true);
    f.noWrites();
  } finally { f.close(); }
});

test('picking another record while a preview is reading cancels that read and accepts neither reply', async () => {
  const f = fixture();
  try {
    await f.prepare(); f.click('Preview selected PP');
    const request = f.pending.find(p => p.message.type === 'READ_PP_FRESH_FORM')!.message;
    f.pickRow(1);
    assert.deepEqual(f.pending.filter(p => p.message.type === 'CANCEL_PP_FRESH_FORM').map(p => p.message),
      [{ type: 'CANCEL_PP_FRESH_FORM', requestId: request.requestId }]);
    await f.resolve('FETCH_PP_PREVIEW_CATALOG', desired());
    await f.resolve('READ_PP_FRESH_FORM', fresh(request.requestId));
    await f.resolve('CANCEL_PP_FRESH_FORM', cancelled(request.requestId));
    assert.doesNotMatch(f.root.textContent!, /Fresh native title|Magento record \d+ ·/);
    assert.match(f.root.textContent!, /Picked 50 · /);
    assert.equal((f.field('Exact Magento custom-option entity ID') as HTMLInputElement).value, '');
    assert.equal(f.previewDisabled(), true);
    // Neither the old record nor the new one is marked previewed.
    assert.deepEqual(queueStatus(f.root), [[' 0049 ', 'Waiting'], ['50', 'Waiting']]);
    f.noWrites();
  } finally { f.close(); }
});

test('picking a detected tab checks the connection again by itself and ignores a superseded reply', async () => {
  const f = fixture('pending');
  try {
    f.click('Load PP catalogue'); await f.resolve('FETCH_PP_CATALOG_INDEX_PAGE', page([row(1, '49')]));
    f.pickRow(0); f.change('Magento address source', 'current-draft'); f.change('Exact Magento custom-option entity ID', '966');
    await f.connect();
    const tabs = [88, 89].map(tabId => ({ tabId, selectionToken: String(tabId % 10).repeat(64), host: 'bestofgifts.pt', kind: 'edit', loading: false }));
    await f.resolve('CHECK_PP_CONNECTION', { status: 'ambiguous', reason: 'Select the detected source tab explicitly.', tabs });
    f.change('Detected source tab', '88'); await f.flush();
    const checks = () => f.messages.filter(m => m.type === 'CHECK_PP_CONNECTION');
    assert.equal(checks().length, 2);
    assert.deepEqual([checks()[1]!.selection.tabId, checks()[1]!.selection.selectionToken], [88, '8'.repeat(64)]);
    // The tab list stays on screen while the check runs, and the picker is locked.
    assert.equal((f.field('Detected source tab') as HTMLSelectElement).disabled, true);
    assert.match(f.root.textContent!, /Checking/);
    // An entity edit during the check supersedes it: its late "ready" must not unlock preview.
    f.change('Exact Magento custom-option entity ID', '967');
    await f.resolve('CHECK_PP_CONNECTION', { status: 'ready', reason: 'STALE READY', tabs }, 1);
    assert.doesNotMatch(f.root.textContent!, /STALE READY/);
    assert.equal(f.previewDisabled(), true);
    // Choosing the empty option runs no check.
    await f.connect();
    await f.resolve('CHECK_PP_CONNECTION', { status: 'changed', reason: 'Select the detected source tab explicitly.', tabs }, 2);
    f.change('Detected source tab', '');
    assert.equal(checks().length, 3);
    assert.equal(f.previewDisabled(), true);
  } finally { f.close(); }
});

test('with the PP lane switched off, Preview still works and every Apply, Save, Remove and Order control is disabled', async () => {
  const f = fixture();
  try {
    await f.prepare();
    f.click('Preview selected PP');
    await f.resolve('FETCH_PP_PREVIEW_CATALOG', { ...desired(), definition: { ...desired().definition!,
      body: ['Face / local | Opções | Nota', 'Face 1 | Laser Metal; Tampografia; Serigrafia | note'] } });
    const request = f.pending.find(p => p.message.type === 'READ_PP_FRESH_FORM')!.message;
    const base = fresh(request.requestId);
    const item = (position: number, record: string, option: string, sort: string) => ({ position,
      values: { record_id: record, parent: 'k1', name_option: option, sort, store_view: '0' }, translations: {} });
    await f.resolve('READ_PP_FRESH_FORM', { ...base, status: 'ok', snapshot: { ...base.snapshot!, status: 'ok',
      locations: { state: 'available', rows: [{ position: 0, values: { key_id: 'k1', name: 'Face 1' }, translations: {} }], skippedPositions: [], identifierGaps: 0, truncated: false },
      items: { state: 'available', rows: [item(0, 'r1', '2', '1'), item(1, 'r2', '1', '2'), item(2, 'r3', '1', '3')], skippedPositions: [], identifierGaps: 0, truncated: false },
      catalogue: [{ id: '1', label: 'Tampografia' }, { id: '2', label: 'Serigrafia' }, { id: '11', label: 'Laser Metal' }], warnings: [] } });
    assert.match(f.root.textContent!, /Planned changes/);
    assert.match(f.root.textContent!, /1 missing in Magento.*2 already present/);
    assert.match(f.root.querySelector('.db-verdict')!.textContent!, /1 missing/); assert.doesNotMatch(f.root.querySelector('.db-verdict')!.textContent!, /Matches Notion/);
    assert.ok(Array.from(f.root.querySelectorAll('th')).some(th => th.textContent === 'Notion option'), 'the per-face table');
    assert.match(f.root.querySelector('.db-verdict')!.textContent!, /1 extra in Magento/);
    assert.match(f.root.textContent!, /Already present/); assert.doesNotMatch(f.root.textContent!, /already on this face/i);
    assert.match(f.root.textContent!, /Also in Magento, not in Notion: 1 row \(id 1\)/);
    assert.match(f.root.textContent!, /Apply and Save are switched off in this version \(preview only\)\./);
    const named = (pattern: RegExp) => Array.from(f.root.querySelectorAll('button')).filter(b => pattern.test(b.textContent!));
    const writers = named(/missing technique|Notion does not ask for|Set the row order|Rebuild row order|^Remove \d|Save PP|^Confirm:/);
    assert.match(f.root.textContent!, /1 missing in Magento/);
    // With the lane off no write control, tick helper, confirm box or Save section is rendered.
    assert.equal(writers.length, 0);
    assert.equal(f.root.querySelectorAll('.db-remove, .db-save').length, 0);
    assert.doesNotMatch(f.root.textContent!, /Confirm: fill the form|Reconcile sources|duplicate-and-reduce/i);
    f.noWrites();
    // Preview itself stays usable.
    assert.equal(named(/^Refresh$/).length, 0, 'the duplicate Refresh is gone'); assert.equal(f.previewDisabled(), false);
  } finally { f.close(); }
});

const resultRows = (root: HTMLElement) => Array.from(root.querySelectorAll<HTMLElement>('table.db-results tbody tr'));
const queueStatus = (root: HTMLElement) => resultRows(root).map(tr => [tr.children[0]!.textContent, tr.children[3]!.querySelector('.db-pill')!.textContent]);
// Clicking a result row opens that PP (and previews it with the list read).
const openRow = (root: HTMLElement, code: string) => act(() => resultRows(root).find(tr => tr.children[0]!.textContent === code)!.click());

test('a successful preview marks the code it ran for as Previewed, and the queue moves on while writes are off', async () => {
  const f = fixture();
  try {
    await f.prepare();
    f.click('Preview selected PP');
    // A converted page with a New and an Old table: the reference carries the ignored-table warning.
    await f.resolve('FETCH_PP_PREVIEW_CATALOG', { ...desired(), definition: { ...desired().definition!, body: [
      'Face / local | Opções', 'Face 1 | Laser Metal', 'Face / local | Opções', 'Face 1 | Tampografia'] } });
    const request = f.pending.find(p => p.message.type === 'READ_PP_FRESH_FORM')!.message;
    await f.resolve('READ_PP_FRESH_FORM', fresh(request.requestId));
    assert.ok(f.root.textContent!.includes(PP_IGNORED_LOCATION_TABLE_WARNING));
    assert.match(f.root.textContent!, /Notion reference details and warnings \(2\)/);
    // Choosing another code afterwards does not move the mark to it.
    f.pickRow(1);
    assert.match(f.root.textContent!, /1 of 2 done/);
    assert.deepEqual(queueStatus(f.root), [[' 0049 ', 'Previewed'], ['50', 'Waiting']]);
    assert.match(f.root.textContent!, /Previewed · Magento read partly/);
    assert.doesNotMatch(f.root.textContent!, /Incomplete coverage|PreviewedNotion|Previewed Previewed/);
    // Preview only: a previewed code is done, so the current code moves on to the next one.
    assert.match(f.root.textContent!, /1 of 2 done/);
    assert.match(f.root.textContent!, /1 left/);
    assert.match(f.root.textContent!, /A code is done once previewed/);
    assert.doesNotMatch(f.root.textContent!, /preview, apply, order and save/);
    f.noWrites();
  } finally { f.close(); }
});

test('a preview that does not complete records nothing in the queue', async () => {
  const f = fixture();
  try {
    await f.prepare();
    f.click('Preview selected PP');
    await f.resolve('FETCH_PP_PREVIEW_CATALOG', { status: 'not-found', code: ' 0049 ', checkedAt: '2026-11-16T10:00:00Z', reason: 'No catalogue record matched' });
    assert.match(f.root.textContent!, /0 of 2 done/);
    assert.deepEqual(queueStatus(f.root), [[' 0049 ', 'Waiting'], ['50', 'Waiting']]);
  } finally { f.close(); }
});

test('the results table shows the open row by page id, Skip only on flagged rows, and sends nothing itself', () => {
  const dom = new JSDOM('<!doctype html><div id="app"></div>');
  const previous = new Map<string, PropertyDescriptor | undefined>();
  for (const key of ['window', 'document', 'Event', 'HTMLElement']) { previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key)); Object.defineProperty(globalThis, key, { configurable: true, value: dom.window[key] }); }
  const root: HTMLElement = dom.window.document.getElementById('app')!;
  const [a, b, c] = [row(11, '11'), row(12, '12'), row(13, '13')];
  const opened: string[] = [], skipped: string[] = [];
  const view = (rows: PpCatalogIndexRow[], openId: string, results: Record<string, PpBatchResult> = {}) => act(() => render(h(PpBatchWork, {
    rows, results, summaries: {}, openId, onOpen: r => opened.push(r.code!), onSkip: r => skipped.push(r.code!) }), root));
  const selected = () => root.querySelector('tr.db-row--selected')!.children[0]!.textContent;
  const click = (code: string) => act(() => Array.from(root.querySelectorAll<HTMLElement>('tbody tr')).find(tr => tr.children[0]!.textContent === code)!.click());
  try {
    view([a, b, c], b.pageId!);
    assert.equal(selected(), '12');
    // Unticking 11 shifts every position; the open row stays PP 12 because it is kept by id.
    view([b, c], b.pageId!); assert.equal(selected(), '12');
    view([a, b, c], b.pageId!); assert.equal(selected(), '12');
    view([a, c], b.pageId!); assert.equal(root.querySelector('tr.db-row--selected'), null);
    click('13'); assert.deepEqual(opened, ['13']);
    assert.equal(Array.from(root.querySelectorAll('button')).some(x => x.textContent === 'Skip'), false);
    view([a, b, c], '', { [a.pageId!]: { status: 'previewed', note: 'Nothing was changed.', at: 1 }, [b.pageId!]: { status: 'attention', note: 'Needs review.', at: 1 } });
    act(() => Array.from(root.querySelectorAll('button')).find(x => x.textContent === 'Skip')!.click());
    assert.deepEqual(skipped, ['12'], 'only the flagged row offers Skip');
    assert.deepEqual(opened, ['13'], 'Skip does not open the row');
    assert.match(root.textContent!, /1 of 3 done/); assert.match(root.textContent!, /2 left/); assert.match(root.textContent!, /1 need attention/);
  } finally {
    act(() => render(null, root)); dom.window.close();
    for (const [key, descriptor] of previous) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); }
  }
});

test('a preview is recorded in the queue only while writes are off, and never over a saved code', () => {
  const at = 5;
  const was = (status: PpBatchResult['status']): PpBatchResult => ({ status, note: 'earlier', at: 1 });
  // Writes off (this release): waiting, applied, attention and skipped become Previewed; saved stays.
  assert.deepEqual(ppPreviewBatchResult(undefined, 'Previewed.', at), { status: 'previewed', note: 'Previewed.', at });
  for (const status of ['waiting', 'previewed', 'applied', 'attention', 'skipped'] as const) {
    assert.equal(ppPreviewBatchResult(was(status), 'Previewed.', at, false)!.status, 'previewed', status);
  }
  assert.equal(ppPreviewBatchResult(was('saved'), 'Previewed.', at, false), null);
  // Writes on: a preview records nothing, so "Applied, unsaved" and "Needs attention" stay visible.
  for (const previous of [undefined, was('waiting'), was('applied'), was('attention'), was('saved'), was('skipped')]) {
    assert.equal(ppPreviewBatchResult(previous, 'Previewed.', at, true), null, previous?.status ?? 'none');
  }
});

test('the batch counter counts skipped codes as done and says so', () => {
  assert.equal(ppBatchCounts([undefined, 'previewed', 'skipped', 'skipped'], false).label, '3 of 4 done (2 skipped)');
  assert.equal(ppBatchCounts(['saved', 'previewed', undefined], true).label, '1 of 3 done');
  assert.equal(ppBatchCounts([], false).label, '0 of 0 done');
});

test('a failed catalogue load reads as an error with its reason, even when the first page failed', async () => {
  const load = await loadPpIndex(async () => ({ status: 'auth', rows: [], hasMore: false, nextCursor: null, checkedAt: '2030-01-01T00:00:00Z', reason: 'Configure the existing Notion integration in Settings.' }), () => {}, () => false);
  assert.equal(load.coverage, 'error');
  assert.equal(load.reason, 'Configure the existing Notion integration in Settings.');
  assert.equal(ppCatalogueStatus(load, false), 'Catalogue error');
  assert.equal(ppCatalogueStatus({ coverage: 'partial' }, false), 'Catalogue not loaded');
  assert.equal(ppCatalogueStatus({ coverage: 'complete', checkedAt: 'x' }, false), 'Catalogue complete');
  assert.equal(ppCatalogueStatus(load, true), 'Loading catalogue');
});

test('the step 1 reason shows for every finished load that is not complete, and not before a load', () => {
  assert.equal(ppCatalogueReason(PP_NOT_LOADED, false), null);
  assert.equal(ppCatalogueReason({ coverage: 'complete', reason: 'All pages', checkedAt: 'x' }, false), null);
  assert.equal(ppCatalogueReason({ coverage: 'partial', reason: 'Catalogue time limit reached.', checkedAt: 'x' }, false), 'Catalogue time limit reached.');
  assert.equal(ppCatalogueReason({ coverage: 'partial', reason: 'Catalogue time limit reached.' }, false), 'Catalogue time limit reached.');
  assert.equal(ppCatalogueReason({ coverage: 'cancelled', reason: 'Catalogue load stopped.' }, false), 'Catalogue load stopped.');
  assert.equal(ppCatalogueReason({ coverage: 'error', reason: 'Configure Notion.' }, false), 'Configure Notion.');
  assert.equal(ppCatalogueReason({ coverage: 'error', reason: 'Configure Notion.' }, true), null);
});

test('the Review column shows the mapped label, and the stale notice depends on a real preview', async () => {
  const f = fixture();
  try {
    await f.prepare();
    assert.match(f.root.textContent!, /Needs review/);
    assert.doesNotMatch(f.root.textContent!, /A rever/);
    // No preview yet: a selection change resets to the neutral text, not to "stale".
    f.change('Exact Magento custom-option entity ID', '967');
    assert.match(f.root.textContent!, new RegExp(PP_NEUTRAL_NOTICE));
    assert.doesNotMatch(f.root.textContent!, /Selection changed|Manual pairing only/);
    f.change('Exact Magento custom-option entity ID', '966'); await f.connect(); f.pair();
    f.click('Preview selected PP');
    await f.resolve('FETCH_PP_PREVIEW_CATALOG', desired());
    const request = f.pending.find(p => p.message.type === 'READ_PP_FRESH_FORM')!.message;
    await f.resolve('READ_PP_FRESH_FORM', fresh(request.requestId));
    assert.match(f.root.textContent!, /Manual pairing only/);
    f.change('Magento address source', 'exact-record');
    assert.match(f.root.textContent!, /Selection changed\. The preview is stale/);
  } finally { f.close(); }
});

test('the page shows Run, then the four numbered steps in a closed Details, with Technical details closed at the end', async () => {
  const f = fixture();
  try {
    const steps = Array.from(f.root.querySelectorAll<HTMLDetailsElement>('details.db-stepblock'));
    assert.deepEqual(steps.map(d => d.querySelector('summary')!.textContent!.replace(/\s+/g, ' ').trim()), ['1 Migration list', '2 Copy PPs', '3 Apply: preview and fill the form', '4 Save in Magento']);
    assert.deepEqual(steps.map(d => d.open), [true, false, false, false], 'only step 1 is open at first');
    const tech = f.root.querySelector<HTMLDetailsElement>('details.db-tech')!;
    assert.equal(tech.open, false); assert.equal(tech.querySelector('summary')!.textContent, 'Technical details');
    // Run comes first; the four steps sit, unchanged, in a closed Details section before Technical details.
    const details = tech.previousElementSibling as HTMLDetailsElement;
    assert.equal(details.querySelector('summary')!.textContent, 'Details'); assert.equal(details.open, false);
    assert.ok(steps.every(step => step.parentElement === details), 'the four steps are inside Details');
    assert.equal(details.previousElementSibling!.querySelector('h2')!.textContent, 'Run', 'the Run card is right before Details');
    await f.prepare();
    assert.deepEqual(Array.from(f.root.querySelectorAll<HTMLDetailsElement>('details.db-stepblock')).map(d => d.open), [false, false, true, false], 'a pick opens step 3');
  } finally { f.close(); }
});

test('step 4 says Apply and Save are off, and Preview PP from Copy opens step 3 but keeps step 2 open', async () => {
  const g = globalThis as any;
  g.__copyReply = { source: 'magento-pp-copy-batch', requestId: 'b1', status: 'done', reason: 'Done.', rows: [
    { sourceCode: '661', targetCode: '945', state: 'done', detail: 'ok', created: { setId: '2001', recordId: '3001' } }] };
  const f = fixture();
  try {
    await f.flush();
    const steps = () => Array.from(f.root.querySelectorAll<HTMLDetailsElement>('details.db-stepblock'));
    assert.match(steps()[3]!.textContent!, /Apply and Save are off in this version/);
    // The operator opens step 2 by hand, then previews a copied code from it.
    act(() => { steps()[1]!.open = true; steps()[1]!.dispatchEvent(new (g.window.Event)('toggle')); });
    assert.equal(steps()[1]!.open, true);
    f.click('Preview PP945');
    assert.deepEqual(steps().map(d => d.open), [true, true, true, false], 'step 3 opens, step 2 stays open');
  } finally { delete g.__copyReply; f.close(); }
});

test('the folded How box keeps the key safety lines', async () => {
  const f = fixture();
  try {
    await f.prepare();
    const box = f.root.querySelector('summary[aria-label="How this works and its limits"]')!.parentElement!.textContent!;
    assert.match(box, /A ready address proves the tab and the entity ID only/);
    assert.match(box, /Unsaved edits are read/);
    assert.match(box, /never navigated, reloaded or closed/);
    assert.match(f.root.textContent!, /Pair this PP with this Magento entity \(not verified\)/);
  } finally { f.close(); }
});

// The list read (default): a click on a PP reads the list, matches the record by label and previews; no tab pairing, no helper.
const listReply = (items: Record<string, unknown>[], extra: Record<string, unknown> = {}) =>
  respond(listRead([{ status: 200, contentType: 'application/json', redirected: false, json: { items, totalRecords: items.length } }], extra), Date.now());
const listItems = () => [listItem(49, 'AS>PP0049_Mug'), listItem(50, 'AS>PP0050_Pen'), listItem(365, 'AS>PP0365_Bag'), listItem(605, 'AS>PP0365_Bag copy'),
  listItem(429, 'AS>PP0429_Old')];
async function listFixture() {
  const f = fixture(undefined, 'list');
  f.click('Load PP catalogue');
  await f.resolve('FETCH_PP_CATALOG_INDEX_PAGE', page([row(1, ' 0049 '), row(2, '50'), row(3, '365'), row(4, '429'), row(5, '77')]));
  return f;
}
const readList = async (f: ReturnType<typeof fixture>, reply: unknown, occurrence = 0) => {
  f.click('Read the Magento list');
  await f.resolve('READ_PP_LIST', reply, occurrence);
};
const confirmBox = (f: ReturnType<typeof fixture>) => f.root.querySelector<HTMLInputElement>('label.db-pair input[type="checkbox"]');

test('list read: a click on PP 49 reads the list, matches record 49 and previews at once, with no confirm tick; the next code reuses the list', async () => {
  const f = await listFixture();
  try {
    assert.match(f.root.textContent!, /Match in Magento/);
    assert.doesNotMatch(f.root.textContent!, /Exact Magento custom-option entity ID/);
    f.pickRow(0);
    assert.deepEqual(f.pending.find(p => p.message.type === 'READ_PP_LIST')!.message, { type: 'READ_PP_LIST', catalogue: true });
    await f.resolve('READ_PP_LIST', listReply(listItems(), { catalogue: { state: 'ok', entityId: '49', options: [{ value: '12', label: 'Laser' }] } }));
    await f.resolve('FETCH_PP_PREVIEW_CATALOG', desired(row(1, ' 0049 ')));
    assert.match(f.root.textContent!, /Magento record 49 · matched by label \(AS>PP0049_Mug\)/);
    assert.match(f.root.textContent!, /Magento list \(saved data\) and Notion read now\. Previewing changes nothing\./);
    assert.match(f.root.textContent!, /Magento record \d+ ·/);
    assert.match(f.root.textContent!, /Read once this session for bestofgifts\.pt/);
    assert.equal(confirmBox(f), null); assert.equal(f.previewDisabled(), false);
    assert.equal(f.messages.some(m => ['CHECK_PP_CONNECTION', 'READ_PP_FRESH_FORM'].includes(m.type)), false);
    f.noWrites();
    // The next code finds its record in the fresh list: no second read, and no tick in between.
    f.pickRow(1);
    await f.resolve('FETCH_PP_PREVIEW_CATALOG', desired(row(2, '50')), 1);
    assert.equal(f.pending.filter(p => p.message.type === 'READ_PP_LIST').length, 1, 'the fresh list is reused');
    assert.match(f.root.textContent!, /Magento record 50 · matched by label/);
    // "Preview again" asks Magento once more.
    f.click('Preview again');
    assert.equal(f.pending.filter(p => p.message.type === 'READ_PP_LIST').length, 2);
  } finally { f.close(); }
});

test('list read: duplicate records, a missing record and protected codes stop with their reason and never reach Notion', async () => {
  const f = await listFixture();
  try {
    f.pickRow(2);
    await f.resolve('READ_PP_LIST', listReply(listItems()));
    assert.match(f.root.textContent!, /PP 365 has 2 Magento records \(365, 605\)\. Needs review/);
    assert.equal(confirmBox(f), null); assert.equal(f.previewDisabled(), true);
    f.pickRow(3);
    assert.match(f.root.textContent!, /Refused: PP429 is protected/);
    assert.equal(confirmBox(f), null); assert.equal(f.previewDisabled(), true);
    f.pickRow(4);
    assert.match(f.root.textContent!, /No Magento record is labelled AS>PP0077\. Needs review/);
    assert.equal(confirmBox(f), null); assert.equal(f.previewDisabled(), true);
    assert.equal(f.messages.some(m => m.type === 'FETCH_PP_PREVIEW_CATALOG'), false);
    assert.equal(f.pending.filter(p => p.message.type === 'READ_PP_LIST').length, 1);
  } finally { f.close(); }
});

test('list read: a sign-in reply never reads as an empty list', async () => {
  const f = await listFixture();
  try {
    f.pickRow(0);
    await f.resolve('READ_PP_LIST', respond(listRead([{ status: 200, contentType: 'text/html', redirected: false, parseError: true }]), 1));
    assert.match(f.root.textContent!, /Sign in to Magento/);
    assert.doesNotMatch(f.root.textContent!, /0 records/);
    assert.equal(confirmBox(f), null); assert.equal(f.previewDisabled(), true);
    assert.equal(f.messages.some(m => m.type === 'FETCH_PP_PREVIEW_CATALOG'), false);
    await readList(f, { source: 'magento-options-list', status: 'ok', reason: 'forged', host: 'bestofgifts.pt', readAt: 1, totalRecords: 1, records: [] }, 1);
    assert.match(f.root.textContent!, /Invalid Magento list reply/);
    assert.equal(f.previewDisabled(), true);
  } finally { f.close(); }
});

test('the confirm tick gates Preview only on the Apply/Save path, and a list read stays fresh for a few minutes', () => {
  assert.equal(ppConfirmGate(false, false), '', 'preview-only: no tick');
  assert.equal(ppConfirmGate(true, false), 'Confirm the Magento record in Match in Magento.');
  assert.equal(ppConfirmGate(true, true), '');
  assert.equal(ppListFresh({ status: 'ok', readAt: 1_000 }, 1_000 + 60_000), true);
  assert.equal(ppListFresh({ status: 'ok', readAt: 1_000 }, 1_000 + 4 * 60_000), false);
  assert.equal(ppListFresh({ status: 'signed-out', readAt: 1_000 }, 1_000), false);
  assert.equal(ppListFresh(null), false);
});

test('with Apply on, a record that changed between confirmation and preview is not accepted (id or label)', () => {
  assert.equal(ppConfirmedChanged('', '', { entityId: '49', label: 'AS>PP0049_Mug' }), false, 'nothing confirmed');
  assert.equal(ppConfirmedChanged('49', 'AS>PP0049_Mug', { entityId: '49', label: 'AS>PP0049_Mug' }), false);
  assert.equal(ppConfirmedChanged('49', 'AS>PP0049_Mug', { entityId: '50', label: 'AS>PP0049_Mug' }), true, 'another record');
  assert.equal(ppConfirmedChanged('49', 'AS>PP0049_Mug', { entityId: '49', label: 'AS>PP0049_Cup' }), true, 'same id, new label');
  assert.equal(ppConfirmedChanged('49', 'AS>PP0049_Mug', { entityId: '49' }), true, 'label gone');
  assert.equal(ppConfirmGate(true, false) !== '', true, 'and the tick is still needed');
});

test('a run flags a code only over a waiting or flagged one', () => {
  assert.equal(ppAttentionResult(undefined, 'x', 1)?.status, 'attention');
  assert.equal(ppAttentionResult({ status: 'waiting', note: '', at: 0 }, 'x', 1)?.status, 'attention');
  for (const status of ['previewed', 'applied', 'saved', 'skipped'] as const) assert.equal(ppAttentionResult({ status, note: '', at: 0 }, 'x', 1), null, status);
});

test('list read: the old form read stays reachable behind its toggle', async () => {
  const f = await listFixture();
  try {
    f.click('Use the old form read');
    assert.match(f.root.textContent!, /Exact Magento custom-option entity ID/);
    f.click('Use the Magento list read');
    assert.match(f.root.textContent!, /Match in Magento/);
  } finally { f.close(); }
});

test('list read: technique labels from one host are never used for another', async () => {
  const f = await listFixture();
  try {
    f.pickRow(0);
    await f.resolve('READ_PP_LIST', listReply(listItems(), { catalog: undefined, catalogue: { state: 'ok', entityId: '49', options: [{ value: '12', label: 'Laser' }] } }));
    await f.resolve('FETCH_PP_PREVIEW_CATALOG', desired(row(1, ' 0049 ')));
    assert.match(f.root.textContent!, /Read once this session for bestofgifts\.pt/);
    f.click('Preview again');
    assert.deepEqual(f.pending.filter(p => p.message.type === 'READ_PP_LIST')[1]!.message, { type: 'READ_PP_LIST', catalogue: true, labelsFor: 'bestofgifts.pt' });
    // The second read came from the QA host and brought no labels: the production labels stay out.
    await f.resolve('READ_PP_LIST', respond(listRead([{ status: 200, contentType: 'application/json', redirected: false, json: { items: listItems(), totalRecords: 5 } }]),
      Date.now(), 'bestofgifts-pt-qa.toogas.net'), 1);
    await f.resolve('FETCH_PP_PREVIEW_CATALOG', desired(row(1, ' 0049 ')), 1);
    assert.match(f.root.textContent!, /Magento record \d+ ·/);
    assert.match(f.root.textContent!, /No labels: the technique labels were not read/);
    assert.doesNotMatch(f.root.textContent!, /Frente\s*12\s*Laser/);
  } finally { f.close(); }
});

test('the verdict is green only when nothing is off, and otherwise lists what is, worst first', () => {
  const clean: PpVerdictInput = { magento: 'ok', notion: 'found', notionReview: 'Approved', setConsistency: 'matching', hasPlan: true, add: 0, review: 0, extras: 0, orderOk: true, warnings: 0 };
  assert.deepEqual(ppVerdict(clean), { ok: true, text: 'Matches Notion' });
  for (const [change, text] of [
    [{ magento: 'partial' }, 'Magento read partial'], [{ notion: 'partial' }, 'Notion partial'], [{ notionReview: 'Needs review' }, 'Notion needs review'], [{ notionReview: 'Partial' }, 'Notion review partial'], [{ notionReview: 'Unknown' }, 'Notion review unknown'],
    [{ hasPlan: false }, 'no comparison'], [{ add: 2 }, '2 missing'], [{ review: 1 }, '1 need review'], [{ extras: 3 }, '3 extra in Magento'],
    [{ orderOk: false }, 'order off'], [{ setConsistency: 'different' }, 'attribute set differs'], [{ setConsistency: 'unknown' }, 'attribute set unknown'], [{ warnings: 1 }, '1 warning'],
  ] as Array<[Partial<PpVerdictInput>, string]>) {
    const verdict = ppVerdict({ ...clean, ...change });
    assert.equal(verdict.ok, false, text); assert.equal(verdict.text, text);
  }
  assert.equal(ppVerdict({ ...clean, magento: 'partial', add: 2, extras: 1, orderOk: false }).text, 'Magento read partial · 2 missing · 1 extra in Magento · order off');
});

test('Notion review "Validado" counts as approved, and a Validado PP with everything matching gets the green verdict', () => {
  for (const raw of ['Validado', ' validado ', 'Validated', 'Aprovado']) assert.equal(ppReviewLabel(raw).label, 'Approved', raw);
  assert.equal(ppReviewLabel('Validado').raw, 'Validado');
  assert.equal(ppReviewLabel('A rever').label, 'Needs review');
  const verdict = ppVerdict({ magento: 'ok', notion: 'found', notionReview: ppReviewLabel('Validado').label, setConsistency: 'matching',
    hasPlan: true, add: 0, review: 0, extras: 0, orderOk: true, warnings: 0 });
  assert.deepEqual(verdict, { ok: true, text: 'Matches Notion' });
});

test('a leading "code —" is dropped from the Notion title only when it is the same code', () => {
  assert.equal(ppTitleWithoutCode('661 — Brinde têxtil', ' 0661 '), 'Brinde têxtil');
  assert.equal(ppTitleWithoutCode('661 - Brinde', '661'), 'Brinde');
  assert.equal(ppTitleWithoutCode('662 — Brinde', '661'), '662 — Brinde');
  assert.equal(ppTitleWithoutCode('PP 2', '2'), 'PP 2');
  assert.equal(ppTitleWithoutCode('661-2 Bolsos', '661'), '661-2 Bolsos');
  assert.equal(ppTitleWithoutCode('661—Brinde', '661'), '661—Brinde');
  assert.equal(ppTitleWithoutCode(null, '661'), '');
});

async function batchListFixture(ticks: number[]) {
  const f = fixture(undefined, 'list');
  f.click('Load PP catalogue');
  await f.resolve('FETCH_PP_CATALOG_INDEX_PAGE', page([{ ...row(1, ' 0049 '), name: '0049 — Mug' }, row(2, '50'), row(3, '365'), row(4, '429'), row(5, '77')]));
  for (const n of ticks) f.checkRow(n);
  const toBatch = () => {};
  const queue = () => queueStatus(f.root);
  const select = (n: number) => act(() => resultRows(f.root)[n]!.click());
  return { f, toBatch, queue, select };
}

test('batch with the list read: three ticked codes previewed in turn end at "3 of 3 done", reusing the one list read', async () => {
  const { f, toBatch, queue } = await batchListFixture([0, 1, 4]);
  try {
    const items = [...listItems(), listItem(77, 'AS>PP0077_Cup')];
    const rows = [row(1, ' 0049 '), row(2, '50'), row(5, '77')];
    toBatch();
    assert.match(f.root.textContent!, /3 queued/); assert.match(f.root.textContent!, /0 of 3 done/);
    assert.match(f.root.textContent!, /Mug/); assert.doesNotMatch(resultRows(f.root).map(tr => tr.textContent).join(' '), /0049 — Mug/, 'the same-code prefix is dropped');
    for (let i = 0; i < 3; i++) {
      openRow(f.root, [' 0049 ', '50', '77'][i]!);
      // The list is read once, for the first code; the others find their record in it.
      if (i === 0) await f.resolve('READ_PP_LIST', listReply(items));
      assert.equal(f.pending.filter(p => p.message.type === 'READ_PP_LIST').length, 1, 'one list read for the whole batch');
      await f.resolve('FETCH_PP_PREVIEW_CATALOG', desired(rows[i]), i);
      assert.match(f.root.textContent!, /Magento record \d+ ·/);
      toBatch();
      assert.match(f.root.textContent!, new RegExp(i + 1 + ' of 3 done'));
    }
    assert.deepEqual(queue(), [[' 0049 ', 'Previewed'], ['50', 'Previewed'], ['77', 'Previewed']]);
    assert.doesNotMatch(f.root.textContent!, /Previewed\s*Previewed/);
    f.noWrites();
  } finally { f.close(); }
});

test('batch with the list read: several records, a protected code and a missing record are marked "Needs attention" with the reason', async () => {
  const { f, toBatch, queue, select } = await batchListFixture([2, 3, 4]);
  try {
    openRow(f.root, '365');
    await f.resolve('READ_PP_LIST', listReply(listItems()));
    openRow(f.root, '429'); openRow(f.root, '77');
    assert.deepEqual(queue().map(entry => entry[1]), ['Needs attention', 'Needs attention', 'Needs attention']);
    assert.match(f.root.textContent!, /PP 365 has 2 Magento records/);
    assert.match(f.root.textContent!, /Refused: PP429 is protected/);
    assert.match(f.root.textContent!, /No Magento record for this PP/);
    assert.match(f.root.textContent!, /0 of 3 done/); assert.match(f.root.textContent!, /3 need attention/);
    f.noWrites();
  } finally { f.close(); }
});

test('batch with the list read: an attention code whose block is cleared and then previewed becomes "Previewed" and counts as done', async () => {
  const { f, toBatch, queue } = await batchListFixture([2]);
  try {
    openRow(f.root, '365');
    await f.resolve('READ_PP_LIST', listReply(listItems()));
    assert.deepEqual(queue().map(entry => entry[1]), ['Needs attention']); assert.match(f.root.textContent!, /0 of 1 done/);
    // The duplicate record is gone from the list: one record is left for 365.
    const fixed = listItems().filter(item => !JSON.stringify(item).includes('PP0365_Bag copy'));
    f.click('Read the Magento list again'); await f.resolve('READ_PP_LIST', listReply(fixed), 1);
    f.click('Preview selected PP');
    await f.resolve('READ_PP_LIST', listReply(fixed), 2);
    await f.resolve('FETCH_PP_PREVIEW_CATALOG', desired(row(3, '365')), 0);
    assert.match(f.root.textContent!, /Magento record 365/);
    toBatch();
    assert.deepEqual(queue().map(entry => entry[1]), ['Previewed']); assert.match(f.root.textContent!, /1 of 1 done/);
    f.noWrites();
  } finally { f.close(); }
});

test('batch with the list read: skipping an attention code counts it as skipped', async () => {
  const { f, toBatch, queue } = await batchListFixture([2, 4]);
  try {
    openRow(f.root, '365');
    await f.resolve('READ_PP_LIST', listReply(listItems()));
    assert.equal(queue()[0]![1], 'Needs attention');
    f.click('Skip');
    assert.deepEqual(queue().map(entry => entry[1]), ['Skipped', 'Waiting']);
    assert.match(f.root.textContent!, /1 of 2 done \(1 skipped\)/);
  } finally { f.close(); }
});

test('batch Preview all: one list read, each code in turn, 868 stops with its reason, and a results table', async () => {
  const { f, toBatch, queue } = await batchListFixture([0, 1, 2]);
  try {
    toBatch();
    f.click('Preview ticked (3)');
    assert.equal(f.pending.filter(p => p.message.type === 'READ_PP_LIST').length, 1);
    await f.resolve('READ_PP_LIST', listReply(listItems()));
    // Sequential: the second code is not asked for before the first one is answered.
    assert.equal(f.pending.filter(p => p.message.type === 'FETCH_PP_PREVIEW_CATALOG').length, 1);
    assert.match(f.root.textContent!, /Previewing 1 of 3/);
    assert.equal(f.root.querySelector('details.db-pick')!.textContent!.includes('Change selection'), true, 'the long list folds when a run starts');
    await f.resolve('FETCH_PP_PREVIEW_CATALOG', desired(row(1, ' 0049 ')), 0);
    assert.equal(f.pending.filter(p => p.message.type === 'FETCH_PP_PREVIEW_CATALOG').length, 2);
    await f.resolve('FETCH_PP_PREVIEW_CATALOG', desired(row(2, '50')), 1);
    assert.equal(f.pending.filter(p => p.message.type === 'READ_PP_LIST').length, 1, 'one list read for the run');
    assert.deepEqual(queue().map(entry => entry[1]), ['Previewed', 'Previewed', 'Needs attention']);
    assert.match(f.root.textContent!, /Finished\. 3 of 3 checked/);
    assert.match(f.root.textContent!, /PP 365 has 2 Magento records/);
    assert.match(f.root.textContent!, /2 of 3 done/);
    const headers = Array.from(f.root.querySelectorAll('thead th')).map(th => th.textContent);
    for (const name of ['Missing', 'Present', 'Needs review', 'Extras', 'Verdict']) assert.ok(headers.includes(name), name);
    const first = resultRows(f.root)[0]!;
    assert.equal(first.children[4]!.textContent, '0'); assert.match(first.children[8]!.textContent!, /no comparison/);
    assert.ok(Array.from(first.querySelectorAll('button')).some(b => b.textContent === 'Open'));
    // A click on the row opens that PP: its full preview is shown from the same fresh list, with one Notion read.
    act(() => first.click());
    await f.resolve('FETCH_PP_PREVIEW_CATALOG', desired(row(1, ' 0049 ')), 2);
    assert.match(f.root.textContent!, /Magento record 49 · matched by label/);
    assert.equal(f.pending.filter(p => p.message.type === 'READ_PP_LIST').length, 1, 'the cached list is reused');
    assert.equal(resultRows(f.root)[0]!.getAttribute('aria-current'), 'true');
    f.noWrites();
  } finally { f.close(); }
});

test('batch Preview all: a signed-out list ends the run once, flags nothing, and summaries are cleared at each run', async () => {
  const { f, toBatch, queue } = await batchListFixture([0, 1, 2]);
  try {
    toBatch();
    f.click('Preview ticked (3)');
    await f.resolve('READ_PP_LIST', respond(listRead([{ status: 200, contentType: 'text/html', redirected: false, parseError: true }]), 1));
    assert.equal(f.pending.filter(p => p.message.type === 'READ_PP_LIST').length, 1, 'no read per code');
    assert.equal(f.pending.some(p => p.message.type === 'FETCH_PP_PREVIEW_CATALOG'), false);
    assert.match(f.root.textContent!, /Stopped: .*Sign in to Magento/);
    assert.deepEqual(queue().map(entry => entry[1]), ['Waiting', 'Waiting', 'Waiting']);
  } finally { f.close(); }
});

test('merged page: a click-preview adds its row to the results, and a blocked click adds a flagged row with Skip', async () => {
  const { f, queue } = await batchListFixture([]);
  try {
    assert.deepEqual(queue(), []);
    f.pickRow(0);
    await f.resolve('READ_PP_LIST', listReply(listItems()));
    await f.resolve('FETCH_PP_PREVIEW_CATALOG', desired(row(1, ' 0049 ')));
    assert.deepEqual(queue(), [[' 0049 ', 'Previewed']]);
    assert.match(f.root.textContent!, /Change PP/);
    f.pickRow(2); await f.flush();
    assert.deepEqual(queue(), [[' 0049 ', 'Previewed'], ['365', 'Needs attention']]);
    assert.match(f.root.textContent!, /PP 365 has 2 Magento records/);
    f.click('Skip');
    assert.deepEqual(queue().map(e => e[1]), ['Previewed', 'Skipped']);
    f.noWrites();
  } finally { f.close(); }
});

test('batch Preview all: Stop halts the run before the next code', async () => {
  const { f, toBatch, queue } = await batchListFixture([0, 1]);
  try {
    toBatch();
    f.click('Preview ticked (2)');
    await f.resolve('READ_PP_LIST', listReply(listItems()));
    f.click('Stop');
    await f.resolve('FETCH_PP_PREVIEW_CATALOG', desired(row(1, ' 0049 ')), 0);
    assert.equal(f.pending.filter(p => p.message.type === 'FETCH_PP_PREVIEW_CATALOG').length, 1, 'no second code after Stop');
    assert.match(f.root.textContent!, /Stopped\./);
    assert.deepEqual(queue().map(entry => entry[1]), ['Waiting', 'Waiting']);
    assert.equal(Array.from(f.root.querySelectorAll('button')).some(b => b.textContent === 'Stop'), false);
    f.noWrites();
  } finally { f.close(); }
});

// Live step 3 (2026-12-10): on the form path these pairings ran a preview. Now: refused, no helper, no Notion read.
for (const [notion, entity] of [['429', '429'], ['558', '429'], ['558', '601']] as const) {
  test(`form path: Notion ${notion} with entity ${entity} is refused before any helper tab or Notion read`, async () => {
    const f = fixture();
    try {
      f.click('Load PP catalogue'); await f.resolve('FETCH_PP_CATALOG_INDEX_PAGE', page([row(1, '429'), row(2, '558')]));
      f.pickRow(notion === '429' ? 0 : 1);
      f.change('Exact Magento custom-option entity ID', entity); await f.connect(); f.pair();
      const code = notion === '429' ? '429' : entity;
      assert.match(f.root.textContent!, new RegExp(`Refused: PP${code} is protected\\. .*No preview is offered for it\\.`));
      assert.match(f.root.textContent!, new RegExp(`Next: PP${code} is protected; no preview is offered\\.`));
      assert.equal(f.previewDisabled(), true);
      f.button('Preview selected PP').click(); await f.flush();
      assert.equal(f.messages.some(message => ['READ_PP_FRESH_FORM', 'FETCH_PP_PREVIEW_CATALOG'].includes(message.type)), false);
      f.noWrites();
    } finally { f.close(); }
  });
}

test('form path: a fresh form whose title names PP601 is refused and nothing can be planned on it', async () => {
  const f = fixture();
  try {
    await f.prepare(); f.click('Preview selected PP'); await f.resolve('FETCH_PP_PREVIEW_CATALOG', desired());
    const request = f.pending.find(p => p.message.type === 'READ_PP_FRESH_FORM')!.message;
    const response = fresh(request.requestId); response.snapshot!.general.option_title = 'AS>PP0601 Canetas';
    await f.resolve('READ_PP_FRESH_FORM', response);
    assert.match(f.root.textContent!, /Refused: PP601 is protected\. PP601 is protected and must not be changed\. No preview is offered for it\./);
    assert.doesNotMatch(f.root.textContent!, /Fresh native title|Desired: Notion|Show raw Magento snapshot/);
    await f.resolve('CANCEL_PP_FRESH_FORM', cancelled(request.requestId)); f.noWrites();
  } finally { f.close(); }
});

// Reviewer R1 (2026-12-10): a preview refused because a helper tab still holds an unsaved form must
// leave Stop usable in the same view, with the request id of the Apply that filled it.
test('a preview refused by a kept unsaved form shows it and Stop closes it in the same view', async () => {
  const f = fixture(), globals = globalThis as any;
  try {
    await f.prepare(); f.click('Preview selected PP'); await f.resolve('FETCH_PP_PREVIEW_CATALOG', desired());
    const request = f.pending.find(p => p.message.type === 'READ_PP_FRESH_FORM')!.message;
    globals.__helperState = { status: 'unsaved-form', requestId: 'kept-apply', keptTabId: 77 };
    await f.resolve('READ_PP_FRESH_FORM', { source: 'fresh-magento-form-load', requestId: request.requestId, entityId: '966', status: 'busy', cleanup: 'not-created',
      reason: 'Helper tab 77 still holds an unsaved form. Press Stop to close it without saving.' });
    await f.flush();
    assert.match(f.root.textContent!, /Helper tab 77 still holds an unsaved form\. No preview reads it/);
    assert.equal(f.button('Stop preview / close helper tab').disabled, false, 'Stop is usable');
    assert.equal(f.previewDisabled(), true, 'no new preview while the form is kept');
    f.click('Stop preview / close helper tab');
    const stop = f.pending.filter(p => p.message.type === 'CANCEL_PP_FRESH_FORM').at(-1)!;
    assert.deepEqual(stop.message, { type: 'CANCEL_PP_FRESH_FORM', requestId: 'kept-apply' });
    globals.__helperState = { status: 'idle' };
    await f.resolve('CANCEL_PP_FRESH_FORM', { ...cancelled('kept-apply'), reason: 'Helper tab 77 closed without saving.' }, f.pending.filter(p => p.message.type === 'CANCEL_PP_FRESH_FORM').length - 1);
    await f.flush();
    assert.doesNotMatch(f.root.textContent!, /still holds an unsaved form/);
    assert.equal(f.button('Stop preview / close helper tab').disabled, true);
    f.noWrites();
  } finally { delete globals.__helperState; f.close(); }
});
