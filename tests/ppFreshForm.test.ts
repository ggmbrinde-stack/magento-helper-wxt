import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { PP_HIDDEN_REASON, ppRemoveBound, freshFormUrl, freshFormIssue, isNativePpReference, readFreshForm, cancelFreshForm, freshFormState, helperState, ppLaneFailure, ppApplyStatus, applyPpPlan, savePpForm, updatePpCopyForm, PP_WRITES_OFF_REASON, PP_FORM_NOT_LOADED, PP_NO_CATALOGUE_REASON } from '../src/entrypoints/background/ppFreshForm';
import { PP_WRITES_ENABLED } from '../src/shared/flags';
import { applyPpPlanRows, placePpItemRows } from '../src/page/features/pp-scan/apply';
import { readPpPageVisibility, readPpRemoveProgress, removePpItemRows } from '../src/page/features/pp-scan/remove';
import { pressPpSave } from '../src/page/features/pp-scan/save';
import { activatePpOptionsTab, scanCurrentPpDraft } from '../src/page/features/pp-scan/page';
import { ppTabSelectionToken } from '../src/entrypoints/background/ppPreview';
import { handleUiMessage } from '../src/entrypoints/background/routers/ui';
import type { PpFreshFormResponse } from '../src/core/messages';
import { readPpReadiness } from '../src/page/features/pp-scan/readiness';
import { readPpCopyFields } from '../src/page/features/pp-scan/copy';
// The PP list read tests run in this bundle (test:pp-selection).
import './ppList.test';

const base = 'https://bestofgifts.pt/admin_fixture';
const full = base + '/toogas_attributesetcustomoptions/attributesetcustomoptions/edit/attributesetcustomoptions_id/966/key/PRIVATE_SESSION/';
const globals = globalThis as unknown as Record<string, unknown>;
const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };
async function settle<T>(t: TestContext, promise: Promise<T>): Promise<T> {
  let done = false; void promise.then(() => { done = true; }, () => { done = true; });
  for (let i = 0; i < 90 && !done; i++) { await flush(); t.mock.timers.tick(500); }
  await flush(); assert.equal(done, true, 'bounded lifecycle completed'); return promise;
}

function fixture(t: TestContext, config: { scenario?: string; removeFail?: boolean; createWait?: Promise<any>; injectionWait?: Promise<any>; queryWait?: Promise<any>; referenceWait?: Promise<any>; providerReadyAfterMs?: number; fieldsAfterMs?: number;
  catalogue?: Array<{ id: string; label: string }>; catalogueAfter?: number; removeResult?: unknown; removeWait?: Promise<any>; progressResult?: unknown; hiddenLooks?: number; addResult?: unknown } = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_900_000_000_000 });
  const started = Date.now();
  const previous = globals.chrome, removedListeners = new Set<(id: number) => void>();
  const focus: string[] = [], fieldReads: number[] = [];
  let helperGone = false, activations = 0;
  const created: any[] = [], removed: number[] = [], injected: any[] = [], probes: any[] = [], queries: any[] = [], sourceGets: number[] = [], extractionAt: number[] = [];
  let gets = 0, loaderCalls = 0, looks = 0;
  const nativeData: any = { attributesetcustomoptions_id: '966', attribute_set_id: '479', general: { option_title: 'Fresh native form', attribute_set_id: ['479'] },
    options: { sub_options: { sub_options: [] }, sub_options_items: { sub_options_items: [] } } };
  if (config.scenario === 'identity') nativeData.attributesetcustomoptions_id = '49';
  if (config.scenario === 'partial') delete nativeData.options.sub_options_items;
  if (config.scenario === 'missing-id') delete nativeData.attributesetcustomoptions_id;
  if (config.scenario === 'invalid-id') nativeData.attributesetcustomoptions_id = { toString: () => assert.fail('never coerce unknown identity') };
  const provider: any = config.scenario === 'missing-data' ? {} : { data: nativeData };
  const registry = Object.create({ get: () => config.scenario === 'provider' || Date.now() - started < (config.providerReadyAfterMs ?? 0) ? undefined : provider });
  const requireFn = Object.assign(() => { loaderCalls++; }, { s: { contexts: { _: { defined: { 'Magento_Ui/js/lib/registry/registry': registry } } } } });
  if (config.scenario === 'missing-registry') delete (requireFn.s.contexts._.defined as any)['Magento_Ui/js/lib/registry/registry'];
  globals.chrome = { runtime: { getURL: () => 'chrome-extension://fixture/dashboard.html' },
    storage: { local: { get: async (keys: string[]) => { assert.deepEqual(keys, ['adminBaseUrl']); return { adminBaseUrl: config.scenario === 'base' ? 'https://example.org/admin' : config.scenario === 'no-base' ? '' : base }; } } },
    tabs: { create: async (options: any) => { created.push(options); if (config.scenario === 'create') throw new Error('PRIVATE_SESSION'); return config.createWait ?? { id: 77 }; },
      get: async (id: number) => {
        if (id === 88) {
          sourceGets.push(id);
          if (config.scenario === 'source-closed') throw new Error('PRIVATE_SESSION');
          return config.referenceWait ?? { id, status: 'complete', url: config.scenario === 'source-changed' ? full.replace('PRIVATE_SESSION', 'CHANGED_SESSION') : full };
        }
        assert.equal(id, 77); if (helperGone) throw new Error('No tab with id 77'); gets++;
        const url = config.scenario === 'login' ? base + '/admin/auth/login/' :
          config.scenario === 'redirect' ? 'https://example.org/admin/' :
          config.scenario === 'entity-route' || (config.scenario === 'stale' && gets > 1) ? full.replace('/966/', '/49/') : full;
        return { id, url, status: config.scenario === 'timeout' ? 'loading' : 'complete' };
      }, remove: async (id: number) => { assert.equal(id, 77); removed.push(id); if (config.removeFail) throw new Error('remove failed');
        for (const listener of [...removedListeners]) listener(id);
      }, onRemoved: { addListener: (fn: (id: number) => void) => removedListeners.add(fn), removeListener: (fn: (id: number) => void) => removedListeners.delete(fn) },
      query: async (options: any) => {
        queries.push(options);
        assert.deepEqual(options, { url: [full.replace('/key/PRIVATE_SESSION/', ''), full.replace('key/PRIVATE_SESSION/', '*')] });
        if (config.queryWait) return config.queryWait;
        if (config.scenario === 'no-source') return [];
        const source = { id: 88, url: full, status: 'complete' };
        if (config.scenario === 'multiple-sources') return [source, { ...source, id: 89 }];
        if (config.scenario === 'source-wrong-record') return [{ ...source, url: full.replace('/966/', '/49/') }];
        if (config.scenario === 'source-wrong-action') return [{ ...source, url: full.replace('/edit/', '/save/') }];
        if (config.scenario === 'source-wrong-host') return [{ ...source, url: full.replace('bestofgifts.pt', 'example.org') }];
        if (config.scenario === 'source-pending') return [{ ...source, pendingUrl: full }];
        return [source];
      }, update: async (id: number, props: any) => {
        if (props?.url !== undefined || props?.active !== true) throw new Error('No tab navigation');
        focus.push('tab ' + id); return { id, windowId: 9 };
      } },
    windows: { update: async (id: number, props: any) => {
      // The Run's window comes back maximized and focused when its helper page is hidden.
      if (props?.state !== undefined) { assert.deepEqual(props, { state: 'maximized', focused: true }); focus.push('restore ' + id); return {}; }
      assert.deepEqual(props, { focused: true }); focus.push('window ' + id); return {}; } },
    scripting: { executeScript: async (options: any) => {
      // The helper page is hidden for its first `hiddenLooks` reads (Infinity: it never comes back).
      if (options.func === readPpPageVisibility) { looks++; return [{ frameId: 0, result: looks <= (config.hiddenLooks ?? 0) ? 'hidden' : 'visible' }]; }
      // The form title and Attribute Set: built late (fieldsAfterMs) or never (Infinity).
      if (options.func === readPpCopyFields) {
        fieldReads.push(Date.now() - started); focus.push('fields');
        return [{ frameId: 0, result: Date.now() - started >= (config.fieldsAfterMs ?? 0)
          ? { ok: true, reason: '' } : { ok: false, reason: 'The form field general.option_title was found 0 time(s).' } }];
      }
      const probe = options.func === readPpReadiness;
      // The technique list (the name_option dropdowns) shows only after the Options tab opened catalogueAfter times.
      if (options.func === activatePpOptionsTab) activations++;
      (probe ? probes : injected).push(options); assert.deepEqual(options.target, { tabId: 77, frameIds: [0] }); assert.equal(options.world, 'MAIN');
      if (!probe) extractionAt.push(Date.now() - started);
      if (!probe && config.injectionWait) return config.injectionWait;
      if (probe && config.scenario === 'no-checkpoint') return [];
      if (!probe && config.scenario === 'no-result') return [{ frameId: 0 }];
      if (!probe && config.scenario === 'invalid-result') return [{ frameId: 0, result: { unexpected: 'SYNTHETIC_PRIVATE/key/secret' } }];
      if (!probe && config.scenario === 'scan-throws') throw new Error('SYNTHETIC_PRIVATE/key/secret');
      if (options.func === removePpItemRows && config.removeWait) return config.removeWait;
      if (options.func === readPpRemoveProgress && config.progressResult) return [{ frameId: 0, result: config.progressResult }];
      if (options.func === removePpItemRows && config.removeResult) return [{ frameId: 0, result: config.removeResult }];
      if (options.func === applyPpPlanRows && config.addResult) return [{ frameId: 0, result: config.addResult }];
      const result = runInNewContext('(' + options.func.toString() + ')(...args)', { args: options.args ?? [], document: { readyState: 'complete' }, window: { location: { pathname: new URL(full).pathname }, require: requireFn } });
      if (probe) result.extraUrl = 'SYNTHETIC_PRIVATE/key/secret';
      if (options.func === scanCurrentPpDraft && config.catalogue && activations >= (config.catalogueAfter ?? 1)) result.catalogue = config.catalogue;
      if (!probe && config.scenario === 'unknown-warning') { result.status = 'unavailable'; result.warnings = ['SYNTHETIC_PRIVATE/key/secret']; }
      return [{ frameId: config.scenario === 'frame' ? 2 : 0,
        result }];
    } } };
  t.after(() => { globals.chrome = previous; });
  return { closeHelper: () => { helperGone = true; }, focus, fieldReads, config, created, removed, injected, probes, extractionAt, queries, sourceGets, nativeData, elapsed: () => Date.now() - started, loaderCalls: () => loaderCalls, looks: () => looks, manualClose: () => { for (const fn of [...removedListeners]) fn(77); }, listeners: removedListeners };
}

test('fresh target accepts only a configured allowed HTTPS admin base and exact positive entity', () => {
  assert.equal(freshFormUrl(base, '966'), full.replace('/key/PRIVATE_SESSION/', '/'));
  for (const invalid of ['http://bestofgifts.pt/admin', 'https://example.org/admin', 'https://bestofgifts.pt:444/admin',
    base + '/key/SECRET/', base + '?key=SECRET', base + '#SECRET', 'https://user:pass@bestofgifts.pt/admin', 'https://bestofgifts.pt/']) assert.equal(freshFormUrl(invalid, '966'), null);
  for (const id of ['', '0', '0966', ' 966', '966/49', '-1', 966]) assert.equal(freshFormUrl(base, id), null);
});

test('invalid input reports the exact failing field instead of one shared message', () => {
  assert.equal(freshFormIssue(base, '966'), null);
  for (const id of ['', '0', '0966', ' 966', '966/49', '-1', 'PP0482', 966]) assert.equal(freshFormIssue(base, id), 'entity');
  for (const missing of ['', '   ', undefined, null]) assert.equal(freshFormIssue(missing, '966'), 'missing-base');
  for (const rejected of ['http://bestofgifts.pt/admin', 'https://example.org/admin', 'https://www.bestofgifts.pt/admin',
    'https://bestofgifts.pt:444/admin', base + '/key/SECRET/', base + '?key=SECRET', base + '#SECRET',
    'https://user:pass@bestofgifts.pt/admin', 'https://bestofgifts.pt/', 'not a url']) assert.equal(freshFormIssue(rejected, '966'), 'rejected-base');
  assert.equal(freshFormUrl(base, '966'), full.replace('/key/PRIVATE_SESSION/', '/'));
  assert.equal(freshFormUrl('https://example.org/admin', '966'), null);
});

test('native reference accepts only the entire exact edit address and optional native key segment', () => {
  const target = freshFormUrl(base, '966')!;
  for (const valid of [full, target, target.replace(/\/$/, '')]) assert.equal(isNativePpReference(valid, target), true);
  for (const invalid of [
    full.replace('bestofgifts.pt', 'example.org'), full.replace('https:', 'http:'), full.replace('/966/', '/49/'),
    full.replace('/edit/', '/save/'), full.replace('/edit/', '/delete/'), full.replace('/admin_fixture/', '/other_admin/'),
    full + '?form_key=PRIVATE_QUERY', full + '#PRIVATE_FRAGMENT', full + '?', full + '#',
    full.replace('https://', 'https://user:PRIVATE_PASSWORD@'), full + 'back/edit/',
    full.replace('PRIVATE_SESSION', 'PRIVATE%2FSESSION'), full.replace('PRIVATE_SESSION', 'x'.repeat(257)),
    full.replace('key/PRIVATE_SESSION/', 'key/PRIVATE_SESSION/key/OTHER/'),
  ]) assert.equal(isNativePpReference(invalid, target), false);
});

for (const scenario of ['no-source', 'multiple-sources', 'source-wrong-record', 'source-wrong-action', 'source-wrong-host', 'source-pending', 'source-changed', 'source-closed']) {
  test(`native reference: ${scenario} blocks before opening or inspecting any page`, async t => {
    const f = fixture(t, { scenario });
    const response = await settle(t, readFreshForm('reference-' + scenario, '966', 1));
    assert.equal(response.status, 'unavailable'); assert.equal(response.cleanup, 'not-created');
    assert.equal(f.created.length, 0); assert.equal(f.injected.length, 0); assert.equal(f.removed.length, 0);
    assert.doesNotMatch(JSON.stringify(response), /PRIVATE|admin_fixture|key\//);
    if (scenario === 'no-source') assert.match(response.reason, /Open Magento record 966.*draft remains untouched/);
    if (scenario === 'multiple-sources') assert.match(response.reason, /Keep only one reference/);
    if (scenario === 'source-changed') assert.match(response.reason, /reference tab changed/);
  });
}

test('cancelling during reference discovery or final source recheck creates no helper and touches no draft', async t => {
  let resolveQuery!: (value: any) => void;
  const f = fixture(t, { queryWait: new Promise(resolve => { resolveQuery = resolve; }) });
  const pending = readFreshForm('cancel-query', '966', 1); await flush();
  const stopped = cancelFreshForm('cancel-query', 1);
  resolveQuery([{ id: 88, status: 'complete', url: full }]);
  assert.equal((await settle(t, pending)).status, 'cancelled'); await stopped;
  assert.equal(f.created.length, 0); assert.equal(f.sourceGets.length, 0); assert.equal(f.injected.length, 0);
  let resolveSource!: (value: any) => void;
  f.config.queryWait = Promise.resolve([{ id: 88, status: 'complete', url: full }]);
  f.config.referenceWait = new Promise(resolve => { resolveSource = resolve; });
  const recheck = readFreshForm('cancel-recheck', '966', 1); await flush();
  const stoppedAgain = cancelFreshForm('cancel-recheck', 1);
  resolveSource({ id: 88, status: 'complete', url: full });
  assert.equal((await settle(t, recheck)).status, 'cancelled'); await stoppedAgain;
  assert.equal(f.created.length, 0); assert.equal(f.removed.length, 0); assert.equal(f.injected.length, 0);
});

test('fresh load uses a new inactive tab and serialized inherited-registry reader, then closes only the owned tab', async t => {
  const f = fixture(t);
  const response = await settle(t, readFreshForm('positive', '966', 1));
  assert.equal(response.status, 'ok'); assert.equal(response.source, 'fresh-magento-form-load'); assert.equal(response.cleanup, 'closed');
  assert.equal(response.snapshot!.general.option_title, 'Fresh native form'); assert.equal(f.loaderCalls(), 0);
  assert.equal(f.created.length, 1); assert.equal(f.created[0].active, false); assert.equal(f.created[0].url, full, 'native address copied byte-for-byte without key or entity substitution');
  assert.equal(f.queries.length, 1); assert.deepEqual(f.sourceGets, [88]);
  assert.deepEqual(f.removed, [77]); assert.equal(f.listeners.size, 0); assert.equal(freshFormState(1).status, 'idle');
  assert.doesNotMatch(JSON.stringify(response), /PRIVATE|admin_fixture|key\//);
});

test('a provider initialized after twenty seconds still gets the documented readiness budget', async t => {
  const f = fixture(t, { providerReadyAfterMs: 20_000 });
  const response = await settle(t, readFreshForm('late-provider', '966', 1));
  assert.equal(response.status, 'ok', 'provider became ready inside the thirty-second budget');
  assert.ok(f.elapsed() >= 20_000 && f.elapsed() <= 31_000);
  assert.equal(response.cleanup, 'closed');
});

test('an unavailable provider uses the readiness window rather than stopping after five seconds', async t => {
  const f = fixture(t, { scenario: 'provider' });
  const response = await settle(t, readFreshForm('full-readiness-window', '966', 1));
  assert.equal(response.status, 'unavailable');
  assert.ok(f.elapsed() >= 29_000, 'elapsed readiness time: ' + f.elapsed());
  assert.ok(f.elapsed() <= 31_000); assert.equal(response.cleanup, 'closed');
  assert.ok(f.probes.length <= 61); assert.ok(f.injected.length <= 10);
  assert.ok(f.extractionAt.at(-1)! - f.extractionAt[0]! >= 28_000, 'extraction attempts span the readiness budget');
  assert.equal(response.readiness!.last!.stage, 'provider-unavailable'); assert.equal(response.readiness!.lastScanStatus, 'unavailable');
  assert.ok(response.readiness!.warningCodes.includes('provider-unavailable'));
});

for (const [scenario, stage, scan] of [
  ['missing-registry', 'registry-unavailable', 'unavailable'], ['missing-data', 'data-unavailable', 'unavailable'],
  ['missing-id', 'identity-missing', 'ok'], ['invalid-id', 'identity-invalid', undefined],
  ['no-result', 'ready', 'no-result'], ['invalid-result', 'ready', 'invalid-result'],
  ['scan-throws', 'ready', 'injection-error'], ['unknown-warning', 'ready', 'unavailable'],
] as const) {
  test('safe helper diagnostics distinguish ' + scenario, async t => {
    const f = fixture(t, { scenario });
    const response = await settle(t, readFreshForm('diagnostic-' + scenario, '966', 1));
    assert.equal(response.status, 'unavailable'); assert.equal(response.readiness!.last!.stage, stage); assert.equal(response.readiness!.lastScanStatus, scan);
    assert.equal(response.snapshot, undefined); assert.equal(response.cleanup, 'closed');
    assert.doesNotMatch(JSON.stringify(response), /SYNTHETIC|PRIVATE|key\//);
    if (scenario === 'missing-id') assert.ok(response.readiness!.warningCodes.includes('identity-missing'));
    if (scenario === 'no-result') assert.deepEqual(response.readiness!.warningCodes, ['no-scan-result']);
    if (scenario === 'unknown-warning') assert.deepEqual(response.readiness!.warningCodes, ['scan-error']);
    assert.ok(f.injected.length <= 10);
  });
}

test('a missing diagnostic-probe result does not disable the original full scanner', async t => {
  fixture(t, { scenario: 'no-checkpoint' });
  const response = await settle(t, readFreshForm('probe-unavailable', '966', 1));
  assert.equal(response.status, 'ok'); assert.equal(response.readiness!.last!.stage, 'read-error'); assert.equal(response.readiness!.lastScanStatus, 'ok');
});

test('cancelling a never-settling extraction promptly closes only the helper and releases the reader', async t => {
  const f = fixture(t, { injectionWait: new Promise(() => {}) });
  const pending = readFreshForm('cancel-hung-extraction', '966', 1); await flush();
  const response = await settle(t, cancelFreshForm('cancel-hung-extraction', 1));
  assert.equal(response.status, 'cancelled'); assert.equal(response.cleanup, 'closed'); assert.ok(f.elapsed() < 2000);
  assert.deepEqual(f.removed, [77]); assert.equal((await pending).status, 'cancelled');
});

for (const scenario of ['base', 'no-base', 'create', 'login', 'redirect', 'entity-route', 'identity', 'provider', 'timeout', 'stale', 'frame', 'partial']) {
  test(`fresh lifecycle: ${scenario} is explicit and always cleans up created tabs`, async t => {
    const f = fixture(t, { scenario });
    const response = await settle(t, readFreshForm('case-' + scenario, '966', 1));
    assert.equal(response.status, ['base', 'no-base'].includes(scenario) ? 'invalid' : scenario === 'login' ? 'auth' : scenario === 'partial' ? 'partial' : 'unavailable');
    assert.equal(response.cleanup, ['base', 'no-base', 'create'].includes(scenario) ? 'not-created' : 'closed');
    assert.equal(f.removed.length, ['base', 'no-base', 'create'].includes(scenario) ? 0 : 1);
    assert.ok(f.injected.length <= 10); assert.doesNotMatch(JSON.stringify(response), /PRIVATE|key\//);
    if (scenario === 'base') assert.match(response.reason, /saved admin base URL is not accepted/);
    if (scenario === 'no-base') assert.match(response.reason, /Admin base URL is not set/);
    if (scenario !== 'partial') assert.equal(response.snapshot, undefined);
  });
}

test('cancellation before creation resolves closes the owned tab without injection; duplicate reads are blocked', async t => {
  let resolveCreate!: (value: any) => void;
  const f = fixture(t, { createWait: new Promise(resolve => { resolveCreate = resolve; }) });
  const pending = readFreshForm('cancel-create', '966', 1); await flush();
  assert.equal((await readFreshForm('duplicate', '966', 1)).status, 'busy');
  const cancelled = cancelFreshForm('cancel-create', 1); resolveCreate({ id: 77 });
  const response = await settle(t, pending);
  assert.equal(response.status, 'cancelled'); assert.equal(response.cleanup, 'closed'); assert.equal(f.injected.length, 0);
  assert.deepEqual(f.removed, [77]); assert.equal((await cancelled).cleanup, 'closed');
});

test('cancellation during a pending injection closes immediately and ignores late extraction', async t => {
  let resolveInjection!: (value: any) => void;
  const f = fixture(t, { injectionWait: new Promise(resolve => { resolveInjection = resolve; }) });
  const pending = readFreshForm('cancel-injection', '966', 1); await flush();
  const cancelled = cancelFreshForm('cancel-injection', 1); await flush(); assert.deepEqual(f.removed, [77]);
  resolveInjection([{ frameId: 0, result: {} }]);
  const response = await settle(t, pending); assert.equal(response.status, 'cancelled'); assert.equal(response.snapshot, undefined);
  assert.equal((await cancelled).cleanup, 'closed'); assert.equal(f.removed.length, 1);
});

test('cancel arriving before read prevents an unrequested tab; a different dashboard cannot cancel another job', async t => {
  const f = fixture(t, { scenario: 'timeout' });
  await cancelFreshForm('early-cancel', 1);
  assert.equal((await readFreshForm('early-cancel', '966', 1)).status, 'cancelled'); assert.equal(f.created.length, 0);
  const pending = readFreshForm('owner', '966', 1); await flush();
  assert.equal((await cancelFreshForm('owner', 2)).status, 'unavailable'); assert.equal(f.removed.length, 0);
  const cancelled = cancelFreshForm('owner', 1); await settle(t, pending); await cancelled;
  assert.deepEqual(f.removed, [77]);
});

test('cleanup failure is returned, blocks further reads, and can be retried or manually closed', async t => {
  const f = fixture(t, { removeFail: true });
  const response = await settle(t, readFreshForm('cleanup', '966', 1));
  assert.equal(response.status, 'cleanup-failed'); assert.equal(response.leftoverTabId, 77); assert.equal(response.cleanup, 'failed');
  assert.equal(freshFormState(1).status, 'cleanup-failed');
  assert.equal(freshFormState(2).status, 'cleanup-failed', 'leftover helper remains visible in another own dashboard');
  assert.equal((await readFreshForm('blocked', '966', 1)).status, 'cleanup-failed'); assert.equal(f.created.length, 1);
  assert.equal((await cancelFreshForm('cleanup', 1)).cleanup, 'failed');
  f.config.removeFail = false;
  assert.equal((await cancelFreshForm('cleanup', 2)).cleanup, 'closed'); assert.equal(freshFormState(1).status, 'idle');
  f.config.removeFail = true;
  await settle(t, readFreshForm('manual-cleanup', '966', 1)); f.manualClose();
  assert.equal(freshFormState(1).status, 'idle'); assert.equal(f.listeners.size, 0);
});

test('an apply that had nothing to do is not a failure', () => {
  assert.equal(ppApplyStatus(0, 0, 7), 'applied');
  assert.equal(ppApplyStatus(3, 0, 2), 'applied');
  assert.equal(ppApplyStatus(2, 1, 0), 'partial');
  assert.equal(ppApplyStatus(0, 1, 0), 'failed');
  assert.equal(ppApplyStatus(0, 0, 0), 'failed');
});

test('a lane failure names the step and never echoes the admin session key', () => {
  assert.match(ppLaneFailure('order', new Error('Read timed out')), /order step did not answer within 90 seconds/);
  assert.match(ppLaneFailure('fill', new Error('Read timed out'), 200), /fill step did not answer within 200 seconds/);
  const thrown = ppLaneFailure('fill', new Error('TypeError: cannot read x at ' + full));
  assert.match(thrown, /fill step stopped with a script error/);
  assert.doesNotMatch(thrown, /PRIVATE_SESSION/);
  assert.match(thrown, /key\/\[redacted\]/);
  assert.match(ppLaneFailure('remove', new Error('')), /remove step stopped with a script error\./);
  assert.doesNotMatch(ppLaneFailure('fill', 'x'.repeat(400)), /x{300}/);
});

test('fresh messages reject non-dashboard senders before browser or settings access', async t => {
  const f = fixture(t);
  for (const type of ['READ_PP_FRESH_FORM', 'CANCEL_PP_FRESH_FORM', 'GET_PP_FRESH_FORM_STATE']) {
    for (const senderUrl of [full, 'chrome-extension://other/dashboard.html', 'chrome-extension://fixture/sidepanel.html']) {
      let response: PpFreshFormResponse | undefined;
      assert.equal(handleUiMessage({ type, requestId: 'guard', entityId: '966' }, { senderUrl, senderFrameId: 0, sendResponse: raw => { response = raw as PpFreshFormResponse; } }), true);
      assert.equal(response?.status, 'unavailable');
    }
  }
  assert.equal(f.created.length, 0); assert.equal(f.removed.length, 0);
});


test('explicit exact-record address choice works with multiple open references and rejects a stale choice', async t => {
  const f = fixture(t, { scenario: 'multiple-sources' });
  const selection = { tabId: 88, selectionToken: await ppTabSelectionToken({ id: 88, url: full } as chrome.tabs.Tab) };
  const response = await readFreshForm('selected-reference', '966', 1, 'exact-record', selection);
  assert.equal(response.status, 'ok'); assert.equal(response.source, 'fresh-magento-form-load');
  assert.equal(f.created.length, 1); assert.deepEqual(f.removed, [77]);
  selection.selectionToken = 'a'.repeat(64);
  const stale = await readFreshForm('stale-reference', '966', 1, 'exact-record', selection);
  assert.equal(stale.status, 'unavailable'); assert.equal(f.created.length, 1);
});

// PP429 is UNCERTAIN (possibly partially applied) and PP601 is protected: Apply never touches them.
const applyRows = [{ face: '1 Face', magentoFace: 'Face 1', technique: 'Laser Metal', catalogueId: '11' }];
const changers = new Set<unknown>([applyPpPlanRows, removePpItemRows, placePpItemRows, activatePpOptionsTab]);
/** The Run's update opens the Options tab before it reads the form (it holds the technique list); only these change rows. */
const rowWriters = new Set<unknown>([applyPpPlanRows, removePpItemRows, placePpItemRows]);

test('background Apply refuses an unconfirmed request, PP429, PP601 and a missing code before any tab', async t => {
  const f = fixture(t);
  const cases: Array<[unknown, string, RegExp]> = [
    [{ ppCode: '430' }, '966', /needs your confirmation/],
    [{ ppCode: '430', confirm: 1 }, '966', /needs your confirmation/],
    [{ ppCode: '429', confirm: true }, '966', /PP429 is UNCERTAIN/],
    [{ ppCode: 'PP0601', confirm: true }, '966', /PP601 is protected/],
    [{ ppCode: ' ', confirm: true }, '966', /paired Notion PP code is missing/],
    [{ ppCode: '430', confirm: true }, '429', /Magento entity 429 is a protected PP record/],
    [{ ppCode: '430', confirm: true }, '601', /Magento entity 601 is a protected PP record/],
  ];
  for (const [gate, entity, reason] of cases) {
    for (const mode of ['add', 'remove', 'order', 'rebuild'] as const) {
      const response = await applyPpPlan('apply-1', entity, undefined, 'exact-record', undefined, applyRows, mode, gate as any, true);
      assert.equal(response.status, 'invalid');
      assert.match(response.reason, reason);
      assert.equal(response.keptOpen, false);
    }
  }
  assert.equal(f.created.length, 0); assert.equal(f.queries.length, 0); assert.equal(f.injected.length, 0);
});

for (const [title, code] of [['PP 429 Aventais', '429'], ['AS>PP0601_CANETAS', '601']] as const) {
  test(`background Apply closes the helper when the Magento form title names PP${code}, before any change`, async t => {
    const f = fixture(t);
    f.nativeData.general.option_title = title;
    const response = await settle(t, applyPpPlan('apply-2', '966', undefined, 'exact-record', undefined, applyRows, 'add', { ppCode: '430', confirm: true }, true));
    assert.equal(response.status, 'invalid');
    assert.match(response.reason, new RegExp(`the Magento form title names PP${code}`));
    assert.equal(response.keptOpen, false);
    assert.deepEqual(f.removed, [77]);
    assert.equal(f.injected.some(options => changers.has(options.func)), false);
  });
}

test('background Apply refuses a helper form it cannot read for its PP code', async t => {
  const f = fixture(t, { scenario: 'scan-throws' });
  const response = await settle(t, applyPpPlan('apply-3', '966', undefined, 'exact-record', undefined, applyRows, 'add', { ppCode: '430', confirm: true }, true));
  assert.equal(response.status, 'unavailable');
  assert.match(response.reason, /could not be read to check its PP code/);
  assert.deepEqual(f.removed, [77]);
  assert.equal(f.injected.some(options => changers.has(options.func)), false);
});

// A Run's update step on the copy's form, in the helper tab the Run opened (tab 77, record 966).
test('Run update: PP429 and PP601 are refused before the form is read; nothing is injected', async t => {
  const f = fixture(t);
  // N1: its own write switch comes first, as in Apply and Save.
  assert.deepEqual(await updatePpCopyForm('run-u0', 77, '966', '430', applyRows, [], () => assert.fail('never checked'), false), { ok: false, reason: PP_WRITES_OFF_REASON });
  for (const [code, entity] of [['429', '966'], ['601', '966'], ['430', '429'], ['430', '601']]) {
    const answer = await updatePpCopyForm('run-u1', 77, entity!, code!, applyRows, [], () => assert.fail('never checked'), true);
    assert.equal(answer.ok, false);
    assert.match(answer.reason, /PP429 is UNCERTAIN|PP601 is protected|protected PP record/);
  }
  assert.equal(f.injected.length, 0);
});

test('Run update: a form that does not hold what was confirmed is left unchanged; a form naming PP601 is refused', async t => {
  const f = fixture(t);
  const seen: boolean[] = [];
  const answer = await settle(t, updatePpCopyForm('run-u2', 77, '966', '430', applyRows, applyRows, (_form, after) => { seen.push(after); return 'The form of PP1000 does not hold the options you confirmed.'; }, true));
  assert.deepEqual(answer, { ok: false, reason: 'The form of PP1000 does not hold the options you confirmed. Nothing was changed.' });
  assert.deepEqual(seen, [false], 'checked once, before any change');
  assert.equal(f.injected.some(options => rowWriters.has(options.func)), false, 'nothing was removed or added');
  f.nativeData.general.option_title = 'AS>PP0601_CANETAS';
  const named = await settle(t, updatePpCopyForm('run-u3', 77, '966', '430', applyRows, [], () => assert.fail('never checked'), true));
  assert.equal(named.ok, false);
  assert.match(named.reason, /PP601/);
  assert.equal(f.injected.some(options => rowWriters.has(options.func)), false);
  assert.deepEqual(f.removed, [], 'the Run, not this step, closes its own tab');
});

// Run 1 (2026-12-14): the copy's form was read before its Options tab showed the technique list.
const withItem = (f: { nativeData: any }): void => {
  f.nativeData.options = { sub_options: { sub_options: [{ record_id: '1', key_id: 'f1', name: '1 Face' }] },
    sub_options_items: { sub_options_items: [{ record_id: '10', parent: 'f1', name_option: '1' }] } };
};
test('Run update: a form with option rows but no technique list is refused after a bounded wait; nothing is checked or changed', async t => {
  const f = fixture(t);
  withItem(f);
  const answer = await settle(t, updatePpCopyForm('run-u4', 77, '966', '33', applyRows, applyRows, () => assert.fail('never planned without labels'), true));
  assert.deepEqual(answer, { ok: false, reason: `${PP_NO_CATALOGUE_REASON} Nothing was changed.` });
  assert.equal(f.injected.filter(options => options.func === activatePpOptionsTab).length, 3, 'the Options tab is opened, then twice more');
  assert.ok(f.elapsed() >= 20_000 && f.elapsed() <= 31_000, `bounded wait (${f.elapsed()} ms)`);
  assert.equal(f.injected.some(options => rowWriters.has(options.func)), false, 'nothing was removed or added');
});

test('Run update: the form is planned only once its technique list is there, even when it shows after the tab is opened again', async t => {
  const catalogue = [{ id: '1', label: 'Tampografia 1 Cor' }, { id: '2', label: 'Tampografia 2 Cores' }];
  const f = fixture(t, { catalogue, catalogueAfter: 2 });
  withItem(f);
  const seen: unknown[] = [];
  const answer = await settle(t, updatePpCopyForm('run-u5', 77, '966', '33', applyRows, applyRows, (form, after) => { seen.push([after, form.catalogue]); return 'Stop here.'; }, true));
  assert.deepEqual(answer, { ok: false, reason: 'Stop here. Nothing was changed.' });
  assert.deepEqual(seen, [[false, catalogue]], 'checked once, with the technique list');
  assert.equal(f.injected.filter(options => options.func === activatePpOptionsTab).length, 2);
  assert.equal(f.injected.some(options => rowWriters.has(options.func)), false);
});

// Live r12 (PP49 -> PP1005): "Not every row could be removed" named no row. The reason now names each one.
test('Run update: every row that stayed is named with its face, catalogue id and grid row, then the reasons; nothing is added or saved', async t => {
  const catalogue = [{ id: '1', label: 'Tampografia 1 Cor' }];
  const row = (face: string, catalogueId: string, outcome: string, reason: string, at?: number) => ({ face, technique: 'T', catalogueId, outcome, reason, row: at,
    settleMs: 1_000, proofMs: outcome === 'removed' ? 200 : 3_400, ...(outcome === 'removed' ? { proof: 'list' } : {}) });
  const f = fixture(t, { catalogue, removeResult: { reason: '1 removed, 3 failed, 1 skipped.', results: [
    row('Frente', '75', 'removed', 'Removed from the form, not saved.', 0), row('Costas', '77', 'skipped', 'That row is not in this form.'),
    row('Costas', '78', 'failed', 'Magento did not remove the row.', 30), row('Manga Esquerda', '72', 'failed', 'Magento did not remove the row.', 45),
    row('Manga Direita', '111', 'failed', 'x', 52)] } });
  withItem(f);
  const remove = Array.from({ length: 5 }, () => applyRows[0]!);
  const answer = await settle(t, updatePpCopyForm('run-u6', 77, '966', '49', applyRows, remove, () => '', true));
  assert.equal(answer.reason, 'Not every row could be removed from the form (1 removed, 4 of 5 stayed: Costas #77 (not found), Costas #78 row 31, ' +
    'Manga Esquerda #72 row 46, Manga Direita #111 row 53. That row is not in this form. Magento did not remove the row. ' +
    'Per row: wait for the grid 1000 ms, proof 2760 ms on average.). Nothing was saved.');
  // The run log gets every planned row: outcome, grid row, times and proof.
  assert.deepEqual(answer.removal?.rows[0], { face: 'Frente', catalogueId: '75', outcome: 'removed', row: 0, settleMs: 1_000, proofMs: 200, proof: 'list', reason: undefined });
  assert.deepEqual([answer.removal?.planned, answer.removal?.removed, answer.removal?.rows.length, answer.removal?.rows[2]?.reason], [5, 1, 5, 'Magento did not remove the row.']);
  assert.equal(f.injected.some(options => options.func === applyPpPlanRows), false, 'nothing is added after a failed removal');
});

// Live r17 (PP63): "Not every row could be added" named no row. Each add row is named with the page's reason and logged.
test('Run update: an add that fails names the row and the page\'s reason, and every add row goes into the log; nothing is saved', async t => {
  const catalogue = [{ id: '1', label: 'Tampografia 1 Cor' }];
  const co2 = (face: string) => ({ face, magentoFace: face, technique: 'Laser CO2 (Madeira) - Ate 7 cm2', catalogueId: '77' });
  const f = fixture(t, { catalogue, removeResult: { reason: '', results: [] }, addResult: { reason: '1 added, 1 failed, 0 skipped.', results: [
    { ...co2('Face 1'), outcome: 'added', reason: 'Added to the form, not saved.', row: 16, settleMs: 800, ms: 2_100 },
    { ...co2('Face 2'), outcome: 'failed', reason: 'Magento did not add an item row.', settleMs: 300, ms: 3_400 }] } });
  withItem(f);
  const answer = await settle(t, updatePpCopyForm('run-a1', 77, '966', '63', [co2('Face 1'), co2('Face 2')], [], () => '', true));
  assert.equal(answer.reason, 'Not every row could be added to the form (1 added, 1 of 2 not added: Face 2 #77 "Laser CO2 (Madeira) - Ate 7 cm2". '
    + 'Magento did not add an item row.). Nothing was saved.');
  assert.deepEqual([answer.addition?.planned, answer.addition?.added], [2, 1]);
  assert.deepEqual(answer.addition?.rows, [
    { face: 'Face 1', catalogueId: '77', technique: 'Laser CO2 (Madeira) - Ate 7 cm2', outcome: 'added', row: 16, settleMs: 800, ms: 2_100, reason: undefined },
    { face: 'Face 2', catalogueId: '77', technique: 'Laser CO2 (Madeira) - Ate 7 cm2', outcome: 'failed', row: undefined, settleMs: 300, ms: 3_400, reason: 'Magento did not add an item row.' }]);
});
test('Run update: an add the page answers with no rows says so, with its reason', async t => {
  const f = fixture(t, { catalogue: [{ id: '1', label: 'Tampografia 1 Cor' }], removeResult: { reason: '', results: [] }, addResult: { reason: 'No Items table.' } });
  withItem(f);
  const answer = await settle(t, updatePpCopyForm('run-a2', 77, '966', '63', applyRows, [], () => '', true));
  assert.equal(answer.reason, 'Not every row could be added to the form (the page gave no answer: No Items table.). Nothing was saved.');
});

// Reviewer R1 (r12): 36 rows at up to 2.5 s each could pass a fixed 90 s limit; the limit grows with the rows.
test('Run update: the remove time limit grows with the planned rows, capped at 5 minutes; the page gets 10 s less', async t => {
  assert.deepEqual([0, 1, 10, 36, 60, 100].map(ppRemoveBound), [20_000, 25_000, 70_000, 200_000, 300_000, 300_000]);
  const f = fixture(t, { catalogue: [{ id: '1', label: 'Tampografia 1 Cor' }], removeResult: { reason: '', results: [] } });
  withItem(f);
  await settle(t, updatePpCopyForm('run-u8', 77, '966', '49', applyRows, [applyRows[0]!, applyRows[0]!], () => '', true));
  assert.deepEqual(f.injected.find(options => options.func === removePpItemRows)?.args?.[2], 20_000, 'the page stops 10 s before the 30 s limit');
});
test('Run update: a removal still running at its limit fails clearly; nothing is added', async t => {
  const f = fixture(t, { catalogue: [{ id: '1', label: 'Tampografia 1 Cor' }], removeWait: new Promise(() => undefined) });
  withItem(f);
  const began = f.elapsed();
  const answer = await settle(t, updatePpCopyForm('run-u7', 77, '966', '49', applyRows, [applyRows[0]!], () => '', true));
  assert.deepEqual([answer.ok, answer.reason], [false, 'The form change did not finish in time (the page\'s rows could not be read). Nothing was saved.']);
  assert.equal(f.injected.filter(options => options.func === readPpRemoveProgress).length, 1, 'the page\'s rows so far were asked for');
  assert.ok(f.elapsed() - began >= 25_000, `waited the limit for 1 row (${f.elapsed() - began} ms)`);
  assert.equal(f.injected.some(options => options.func === applyPpPlanRows), false);
});

// Live r14: the step timed out and the log got no row. The page's rows so far are read and go into the answer.
test('Run update: a removal cut off by its limit still answers with the rows done so far, named, timed and ready for the log', async t => {
  const result = (catalogueId: string, outcome: string, reason: string, row?: number) => ({ face: 'Face 1', technique: 'T', catalogueId, outcome, reason, row,
    settleMs: 500, ...(outcome === 'removed' ? { proofMs: 300, proof: 'list' } : {}) });
  const f = fixture(t, { catalogue: [{ id: '1', label: 'Tampografia 1 Cor' }], removeWait: new Promise(() => undefined), progressResult: { reason: 'Read while running.', results: [
    result('76', 'removed', 'Removed from the form, not saved.', 1), result('77', 'failed', 'Not attempted.', 1), result('79', 'failed', 'Not attempted.')] } });
  withItem(f);
  const answer = await settle(t, updatePpCopyForm('run-u9', 77, '966', '41', applyRows, [applyRows[0]!, applyRows[0]!, applyRows[0]!], () => '', true));
  assert.equal(answer.reason, 'The form change did not finish in time (1 removed, 2 of 3 stayed: Face 1 #77 row 2, Face 1 #79 (not found). Not attempted. ' +
    'Per row: wait for the grid 500 ms, proof 100 ms on average.). Nothing was saved.');
  assert.deepEqual([answer.removal?.planned, answer.removal?.removed, answer.removal?.rows.map(row => [row.catalogueId, row.outcome, row.row])],
    [3, 1, [['76', 'removed', 1], ['77', 'failed', 1], ['79', 'failed', undefined]]]);
  assert.equal(f.injected.some(options => options.func === applyPpPlanRows), false, 'nothing is added');
});

// Design review (14 Dec): Chrome runs a hidden page's timers about once a second. The Run writes nothing in one.
test('Run update: a hidden helper page is brought back first (tab, window restored); one that stays hidden is not touched', async t => {
  const catalogue = [{ id: '1', label: 'Tampografia 1 Cor' }];
  const back = fixture(t, { catalogue, removeResult: { reason: '', results: [{ face: '1 Face', technique: 'T', catalogueId: '11', outcome: 'removed', reason: '' }] }, hiddenLooks: 2 });
  withItem(back);
  // The form check after the change refuses, so no filled form is left for the tests after this one.
  const answer = await settle(t, updatePpCopyForm('run-v1', 77, '966', '41', [], [applyRows[0]!], (_form, after) => after ? 'Stop here.' : '', true));
  assert.deepEqual([answer.reason, answer.page?.visibility], ['Stop here. Nothing was saved.', 'restored']);
  assert.ok(back.focus.includes('tab 77') && back.focus.includes('restore 9'), back.focus.join(','));
  assert.equal(back.looks(), 3, 'hidden twice, then shown');
  assert.ok(back.injected.some(options => options.func === removePpItemRows), 'then the removal ran');
});
test('Run update: a helper page still hidden after 10 s stops the step before any write', async t => {
  const f = fixture(t, { catalogue: [{ id: '1', label: 'Tampografia 1 Cor' }], removeResult: { reason: '', results: [] }, hiddenLooks: Infinity });
  withItem(f);
  const began = f.elapsed();
  const answer = await settle(t, updatePpCopyForm('run-v2', 77, '966', '41', applyRows, [applyRows[0]!], () => '', true));
  assert.deepEqual([answer.ok, answer.reason, answer.page?.visibility], [false, `${PP_HIDDEN_REASON} Nothing was changed.`, 'hidden']);
  assert.ok(f.elapsed() - began >= 10_000, 'waited up to 10 s for it');
  assert.equal(f.injected.some(options => rowWriters.has(options.func)), false, 'nothing was removed or added');
});

// The PP Apply/Save lane is switched off for this release. With the switch off the handler answers
// at once: no storage, tab or script call of any kind.
const lockedChrome = (allowed: Record<string, unknown> = {}): { touched: string[]; restore: () => void } => {
  const globals = globalThis as any, previous = globals.chrome, touched: string[] = [];
  const trap = (path: string): any => new Proxy(() => undefined, {
    get: (_target, key) => {
      const next = path ? `${path}.${String(key)}` : String(key);
      if (next in allowed) return allowed[next];
      touched.push(next);
      return trap(next);
    },
    apply: () => { touched.push(path + '()'); throw new Error('chrome call while PP writes are off: ' + path); },
  });
  globals.chrome = trap('');
  return { touched, restore: () => { globals.chrome = previous; } };
};

test('this release ships with the PP Apply/Save lane switched off', () => {
  // Turning the lane on is a release decision: update this test together with the flag.
  assert.equal(PP_WRITES_ENABLED, false);
});

test('background Apply refuses at once while the lane is off, before confirm and PP checks, with zero chrome calls', async () => {
  const locked = lockedChrome();
  try {
    for (const gate of [{ ppCode: '430', confirm: true }, { ppCode: '429', confirm: true }, {}]) {
      for (const response of [
        await applyPpPlan('apply-off', '966', undefined, 'exact-record', undefined, applyRows, 'add', gate),
        await applyPpPlan('apply-off', '966', undefined, 'exact-record', undefined, applyRows, 'remove', gate, false),
      ]) {
        assert.equal(response.status, 'invalid');
        assert.equal(response.reason, PP_WRITES_OFF_REASON);
        assert.equal(response.keptOpen, false);
        assert.deepEqual(response.results, []);
      }
    }
    assert.deepEqual(locked.touched, []);
  } finally { locked.restore(); }
});

test('the APPLY_PP_PLAN and SAVE_PP_FORM messages are refused while the lane is off, with no tab or script call', async () => {
  const locked = lockedChrome({ 'runtime': { getURL: () => 'chrome-extension://fixture/dashboard.html' } });
  try {
    const send = (message: any): Promise<any> => new Promise(resolve => handleUiMessage(message,
      { senderUrl: 'chrome-extension://fixture/dashboard.html', senderFrameId: 0, senderTabId: 3, sendResponse: resolve } as any));
    const applied = await send({ type: 'APPLY_PP_PLAN', requestId: 'apply-msg', entityId: '966', referenceSource: 'exact-record',
      rows: applyRows, mode: 'add', ppCode: '430', confirm: true });
    assert.equal(applied.reason, PP_WRITES_OFF_REASON);
    const saved = await send({ type: 'SAVE_PP_FORM', requestId: 'save-msg', entityId: '966', tabId: 77, rows: applyRows,
      arrangement: 'append', ppCode: '430', confirm: true });
    assert.equal(saved.source, 'pp-save');
    assert.equal(saved.reason, PP_WRITES_OFF_REASON);
    assert.deepEqual(locked.touched, []);
  } finally { locked.restore(); }
});

// PP429/PP601 on the form path (live step 3, 2026-12-10): a protected record never gets a helper tab.
for (const entityId of ['429', '601']) {
  test(`form read: protected entity ${entityId} is refused before any tab call`, async t => {
    const old = globals.chrome;
    let touched = 0;
    globals.chrome = new Proxy({}, { get: () => { touched++; return undefined; } });
    t.after(() => { globals.chrome = old; });
    for (const source of ['exact-record', 'options-grid'] as const) {
      const response = await readFreshForm(`protected-${entityId}-${source}`, entityId, 1, source);
      assert.equal(response.status, 'invalid');
      assert.match(response.reason, new RegExp(`^Refused: PP${entityId} is protected\\. .* No preview is offered for it\\.$`));
      assert.equal(response.snapshot, undefined);
    }
    assert.equal(touched, 0, 'no storage, tab or script call');
  });
}

for (const [title, code] of [['PP 429 Aventais', '429'], ['AS>PP0601_CANETAS', '601']] as const) {
  test(`form read: a form whose own title names PP${code} gives no snapshot, and the helper closes`, async t => {
    const f = fixture(t);
    f.nativeData.general.option_title = title;
    const response = await settle(t, readFreshForm('protected-title-' + code, '966', 1));
    assert.equal(response.status, 'invalid');
    assert.match(response.reason, new RegExp(`^Refused: PP${code} is protected\\. .* No preview is offered for it\\.$`));
    assert.equal(response.snapshot, undefined); assert.equal(response.readAt, undefined);
    assert.deepEqual(f.removed, [77]);
  });
}

// Live r4 (2026-12-10): a hidden helper built general.option_title about 15 s after readiness, and the
// fail-closed page guard refused all 5 removals. The helper now comes to the front and the fields are awaited.
async function settleLong<T>(t: TestContext, promise: Promise<T>): Promise<T> {
  let done = false; void promise.then(() => { done = true; }, () => { done = true; });
  for (let i = 0; i < 400 && !done; i++) { await flush(); t.mock.timers.tick(500); }
  await flush(); assert.equal(done, true, 'bounded lifecycle completed'); return promise;
}

for (const mode of ['add', 'remove'] as const) {
  test(`background ${mode}: the helper comes to the front, then waits for fields built late, then acts`, async t => {
    const f = fixture(t, { fieldsAfterMs: 20_000 });
    const response = await settleLong(t, applyPpPlan('front-' + mode, '966', 3, 'exact-record', undefined, applyRows, mode, { ppCode: '430', confirm: true }, true));
    assert.notEqual(response.reason, PP_FORM_NOT_LOADED);
    assert.deepEqual(f.focus.slice(0, 3), ['tab 77', 'window 9', 'fields'], 'focus comes before the first field read');
    assert.ok(f.fieldReads.length > 1 && f.fieldReads[f.fieldReads.length - 1]! >= 20_000, 'it waited for the fields');
    const acted = f.injected.find(options => options.func === (mode === 'add' ? applyPpPlanRows : removePpItemRows));
    assert.ok(acted, 'the page function ran after the wait');
    assert.deepEqual(f.focus.slice(-2), ['tab 3', 'window 9'], 'the dashboard comes back to the front');
    // The kept helper is closed, and the next save request forgets it, so later tests start clean.
    f.closeHelper();
    assert.equal((await savePpForm('forget-' + mode, '966', 77, [], undefined, 'append', { ppCode: '430', confirm: true }, true)).status, 'invalid');
  });
}

test('background Apply: fields that never appear are refused within the bound, nothing clicked, helper closed', async t => {
  const f = fixture(t, { fieldsAfterMs: Infinity });
  const response = await settleLong(t, applyPpPlan('front-never', '966', 3, 'exact-record', undefined, applyRows, 'remove', { ppCode: '430', confirm: true }, true));
  assert.equal(response.status, 'unavailable');
  assert.equal(response.reason, PP_FORM_NOT_LOADED);
  assert.equal(response.keptOpen, false);
  assert.deepEqual(f.removed, [77]);
  assert.equal(f.injected.some(options => changers.has(options.func)), false, 'no page function that clicks ran');
  const last = f.fieldReads[f.fieldReads.length - 1]!;
  assert.ok(last >= 120_000 && last < 130_000, `bounded wait, last read at ${last} ms`);
});

test('a Save refused while an Apply runs moves no focus and does not stop the Apply bringing the dashboard back', async t => {
  const f = fixture(t, { fieldsAfterMs: 20_000 });
  const pending = applyPpPlan('front-w1', '966', 3, 'exact-record', undefined, applyRows, 'add', { ppCode: '430', confirm: true }, true);
  // Run until the helper is in front and the fields are being awaited.
  for (let i = 0; i < 40 && !f.focus.includes('fields'); i++) { await flush(); t.mock.timers.tick(500); }
  assert.ok(f.focus.includes('fields'), 'the Apply is waiting for the fields');
  const before = f.focus.filter(entry => entry !== 'fields').length;
  const refused = await savePpForm('save-during-apply', '966', 77, [], 3, 'append', { ppCode: '430', confirm: true }, true);
  assert.notEqual(refused.status, 'saved');
  assert.equal(f.focus.filter(entry => entry !== 'fields').length, before, 'the refused Save moved no focus');
  const response = await settleLong(t, pending);
  assert.notEqual(response.reason, PP_FORM_NOT_LOADED);
  assert.deepEqual(f.focus.slice(-2), ['tab 3', 'window 9'], 'the Apply still brought the dashboard back');
  f.closeHelper();
  assert.equal((await savePpForm('forget-w1', '966', 77, [], undefined, 'append', { ppCode: '430', confirm: true }, true)).status, 'invalid');
});

// Follow-up 2026-12-10: after a dashboard reload the kept unsaved helper was shown as idle, Stop could
// not close it, and a later preview read that unsaved form as the record.
test('background: a kept unsaved helper form is named after a reload, never read by a preview, and Stop closes it', async t => {
  const f = fixture(t);
  const send = (message: any, senderTabId = 5): Promise<any> => new Promise(resolve => handleUiMessage(message,
    { senderUrl: 'chrome-extension://fixture/dashboard.html', senderFrameId: 0, senderTabId, sendResponse: resolve } as any));
  const applied = await settleLong(t, applyPpPlan('kept-apply', '966', 3, 'exact-record', undefined, applyRows, 'add', { ppCode: '430', confirm: true }, true));
  assert.equal(applied.keptOpen, true); assert.equal(applied.tabId, 77);
  // A reloaded (or another) dashboard asks the router: the unsaved form is named, with the id Stop needs.
  assert.deepEqual(await send({ type: 'GET_PP_FRESH_FORM_STATE' }), { status: 'unsaved-form', requestId: 'kept-apply', keptTabId: 77 });
  // The next preview, or the next PP of a batch, never reads or reuses it.
  const created = f.created.length, injected = f.injected.length;
  const read = await settle(t, readFreshForm('next-pp', '966', 5));
  assert.equal(read.status, 'busy'); assert.match(read.reason, /Helper tab 77 still holds an unsaved form/);
  assert.equal(read.snapshot, undefined);
  assert.equal(f.created.length, created, 'no new helper tab'); assert.equal(f.injected.length, injected, 'nothing read from the kept form');
  // Stop with another request id leaves it alone; Stop with the named id closes it without saving.
  assert.equal((await cancelFreshForm('other-id', 5)).status, 'unavailable');
  assert.deepEqual(f.removed, []);
  const stopped = await send({ type: 'CANCEL_PP_FRESH_FORM', requestId: 'kept-apply' });
  assert.equal(stopped.status, 'cancelled'); assert.equal(stopped.cleanup, 'closed'); assert.match(stopped.reason, /closed without saving/);
  assert.deepEqual(f.removed, [77]);
  assert.equal(f.injected.some(options => options.func === pressPpSave), false, 'nothing was saved');
  assert.deepEqual(await send({ type: 'GET_PP_FRESH_FORM_STATE' }), { status: 'idle' });
});

test('background: Stop on a kept unsaved form that will not close reports it and keeps it named', async t => {
  const f = fixture(t, { removeFail: true });
  const applied = await settleLong(t, applyPpPlan('kept-stuck', '966', 3, 'exact-record', undefined, applyRows, 'add', { ppCode: '430', confirm: true }, true));
  assert.equal(applied.keptOpen, true);
  const stopped = await cancelFreshForm('kept-stuck', 3);
  assert.equal(stopped.status, 'cleanup-failed'); assert.equal(stopped.leftoverTabId, 77); assert.match(stopped.reason, /nothing was saved/);
  assert.equal((await helperState(3)).status, 'unsaved-form');
  // Clean up for later tests: the tab goes away and the next state call forgets it.
  f.closeHelper();
  assert.deepEqual(await helperState(3), { status: 'idle' });
});

// Reviewer N1 (2026-12-10): a kept tab that left the helper form is the user's page now, so the marker
// is dropped and Stop never closes it.
test('background: a kept helper tab that browsed away is forgotten, never closed by Stop', async t => {
  const f = fixture(t);
  const applied = await settleLong(t, applyPpPlan('kept-moved', '966', 3, 'exact-record', undefined, applyRows, 'add', { ppCode: '430', confirm: true }, true));
  assert.equal(applied.keptOpen, true);
  const tabs = (globals.chrome as any).tabs, get = tabs.get;
  tabs.get = async (id: number) => ({ ...(await get(id)), url: base + '/sales/order/index/' });
  assert.deepEqual(await helperState(3), { status: 'idle' });
  assert.equal((await cancelFreshForm('kept-moved', 3)).status, 'unavailable');
  assert.deepEqual(f.removed, []);
});
