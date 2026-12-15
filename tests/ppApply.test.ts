import test from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error - jsdom ships no types and is only used by DOM tests.
import { JSDOM } from 'jsdom';
import { applyPpPlanRows, placePpItemRows, ppSaveSortBlock, ppSaveVerification, ppSavedSortMismatch } from '../src/page/features/pp-scan/apply';
import { ppOrderApplyResults } from '../src/entrypoints/background/ppFreshForm';
import { readPpRemoveProgress, removePpItemRows } from '../src/page/features/pp-scan/remove';
import { ppBusinessCode, protectedPpCodeIn, protectedPpInSnapshot, protectedPpRequest, protectedPpPageDecision, PROTECTED_PP_CODE_LIST, PROTECTED_PP_ENTITY_IDS } from '../src/page/features/pp-scan/protected';
import { pressPpSave } from '../src/page/features/pp-scan/save';
import { readFileSync } from 'node:fs';

const row = (index: number, parent: string, option: string, name: string, sort = ''): string =>
  `<tr><td><select name="groups[0][options][sub_options_items][${index}][parent]">` +
  `<option value="k1">Face 1</option><option value="k2">Face 2</option></select>` +
  `<select name="groups[0][options][sub_options_items][${index}][name_option]">` +
  `<option value="">-- Please Select --</option><option value="1">Tampografia 1 Cor</option><option value="11">Laser Metal</option></select>` +
  `<input name="groups[0][options][sub_options_items][${index}][name]" value="${name}">` +
  `<input name="groups[0][options][sub_options_items][${index}][sort]" value="${sort}">` +
  `<select name="groups[0][options][sub_options_items][${index}][store_view]">` +
  `<option value="0">All Store Views</option><option value="1">PT</option></select></td>` +
  `<td>${index === 0 ? parent : ''}</td><td>${index === 0 ? option : ''}</td></tr>`;

// The page guard refuses a form whose title or Attribute Set it cannot read, so test pages carry both.
const FORM = '<input name="general[option_title]" value="PP 430 Aventais"><select name="general[attribute_set_id][]" multiple><option value="9" selected>AS&gt;PP0430_Aventais</option></select>';
function withPage(run: (dom: any) => Promise<void>, late = false, existingSort = '3'): Promise<void> {
  const dom = new JSDOM(`<!doctype html>${FORM}<ul class="admin__page-nav-items"><li><a id="tab_options" href="#options">Options</a></li></ul>` +
    `<table id="items"><thead><tr><th>Parent</th></tr></thead><tbody id="body">${row(0, 'k1', '1', '1', existingSort)}` +
    `<tr><td><button type="button" id="add">Add Item</button></td></tr></tbody></table>`,
    { url: 'https://bestofgifts.pt/admin/toogas_attributesetcustomoptions/attributesetcustomoptions/edit/attributesetcustomoptions_id/42/' });
  const document = dom.window.document;
  // The existing row already carries a technique, exactly as the native select renders it.
  (document.querySelector('select[name*="[sub_options_items][0][name_option]"]') as any).value = '1';
  let index = 1;
  document.querySelector('#add')!.addEventListener('click', () => {
    const body = document.querySelector('#body')!;
    const holder = document.createElement('tbody');
    holder.innerHTML = row(index, 'k1', '1', '');
    // Magento's native Add Item renders the new row first; the apply lane must move it below.
    const added = holder.firstElementChild as any;
    body.insertBefore(added, body.firstElementChild);
    if (late) {
      // Knockout can fill the technique dropdown after the row is already in the table.
      const select = added.querySelector('select[name*="[name_option]"]');
      const option = Array.from(select.options as any[]).find((entry: any) => entry.value === '11') as any;
      option?.remove();
      setTimeout(() => {
        const replacement = document.createElement('option');
        replacement.value = '11';
        replacement.text = 'Laser Metal';
        select.appendChild(replacement);
      }, 400);
    }
    index += 1;
  });
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const previousEvent = Object.getOwnPropertyDescriptor(globalThis, 'Event');
  Object.defineProperty(globalThis, 'document', { value: document, configurable: true });
  // jsdom only accepts its own Event instances; the injected page function uses the page's class.
  Object.defineProperty(globalThis, 'Event', { value: dom.window.Event, configurable: true });
  return run(dom).finally(() => {
    dom.window.close();
    if (previous) Object.defineProperty(globalThis, 'document', previous);
    else Reflect.deleteProperty(globalThis, 'document');
    if (previousEvent) Object.defineProperty(globalThis, 'Event', previousEvent);
    else Reflect.deleteProperty(globalThis, 'Event');
  });
}

const plan = (catalogueId: string) => [{ face: '1 Face', magentoFace: 'Face 1', technique: 'Laser Metal', catalogueId }];

// The live page repeats the items segment, and Magento appends the new row at the bottom. Both
// details decide whether the lane edits the row it just added or an older row of the table.
const doubledRow = (index: number, parent: string, option: string, name = ''): string =>
  `<tr><td><select name="options[sub_options_items][sub_options_items][${index}][parent]">` +
  `<option value="k1"${parent === 'k1' ? ' selected' : ''}>Face 1</option>` +
  `<option value="k2"${parent === 'k2' ? ' selected' : ''}>Caixa</option></select>` +
  `<select name="options[sub_options_items][sub_options_items][${index}][name_option]">` +
  `<option value="1"${option === '1' ? ' selected' : ''}>Tampografia 1 Cor</option>` +
  `<option value="19"${option === '19' ? ' selected' : ''}>Laser CO2 250</option></select>` +
  `<input name="options[sub_options_items][sub_options_items][${index}][name]" value="${name}">` +
  `<input name="options[sub_options_items][sub_options_items][${index}][sort]" value="">` +
  `<select name="options[sub_options_items][sub_options_items][${index}][store_view]"><option value="1">PT</option></select></td></tr>`;

async function withDoubledPage(run: (dom: any) => Promise<void>, addedName?: (index: number) => string): Promise<void> {
  const dom = new JSDOM(`<!doctype html>${FORM}<ul class="admin__page-nav-items"><li><a href="#options">Options</a></li></ul>` +
    `<table id="items"><tbody id="body">${doubledRow(0, 'k2', '1', '1')}` +
    `<tr><td><button type="button" id="add">Add Item</button></td></tr></tbody></table>`);
  const document = dom.window.document;
  let index = 1;
  document.querySelector('#add')!.addEventListener('click', () => {
    const body = document.querySelector('#body')!;
    const holder = document.createElement('tbody');
    if (addedName) holder.innerHTML = addedName(index);
    else holder.innerHTML = doubledRow(index, 'k2', '1');
    body.insertBefore(holder.firstElementChild as Node, body.lastElementChild);
    index += 1;
  });
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const previousEvent = Object.getOwnPropertyDescriptor(globalThis, 'Event');
  Object.defineProperty(globalThis, 'document', { value: document, configurable: true });
  Object.defineProperty(globalThis, 'Event', { value: dom.window.Event, configurable: true });
  return run(dom).finally(() => {
    dom.window.close();
    if (previous) Object.defineProperty(globalThis, 'document', previous);
    else Reflect.deleteProperty(globalThis, 'document');
    if (previousEvent) Object.defineProperty(globalThis, 'Event', previousEvent);
    else Reflect.deleteProperty(globalThis, 'Event');
  });
}

test('a repeated items segment still edits the row just added, not an older row (PP 963)', async () => {
  await withDoubledPage(async dom => {
    const report = await applyPpPlanRows([{ face: '1 Face', magentoFace: 'Face 1', technique: 'Laser CO2 250', catalogueId: '19' }]);
    assert.equal(report.results[0]!.outcome, 'added', report.results[0]!.reason);
    const document = dom.window.document;
    const existingOption = document.querySelector('select[name*="[sub_options_items][0][name_option]"]') as any;
    const existingParent = document.querySelector('select[name*="[sub_options_items][0][parent]"]') as any;
    assert.equal(existingOption.value, '1', 'the existing row keeps its technique');
    assert.equal(existingParent.value, 'k2', 'the existing row keeps its face');
    assert.equal((document.querySelector('select[name*="[sub_options_items][1][name_option]"]') as any).value, '19');
    assert.equal((document.querySelector('select[name*="[sub_options_items][1][parent]"]') as any).value, 'k1');
  });
});

test('a new row with no numeric index stops the lane without touching another row', async () => {
  await withDoubledPage(async dom => {
    const report = await applyPpPlanRows([{ face: '1 Face', magentoFace: 'Face 1', technique: 'Laser CO2 250', catalogueId: '19' }]);
    assert.equal(report.results[0]!.outcome, 'failed');
    assert.match(report.results[0]!.reason, /no numeric index/);
    const document = dom.window.document;
    assert.equal((document.querySelector('select[name*="[sub_options_items][0][name_option]"]') as any).value, '1');
    assert.equal((document.querySelector('select[name*="[sub_options_items][0][parent]"]') as any).value, 'k2');
  }, () =>
    `<tr><td><select name="options[sub_options_items][parent]">` +
    `<option value="k1">Face 1</option></select>` +
    `<select name="options[sub_options_items][name_option]">` +
    `<option value="1">Tampografia 1 Cor</option><option value="19">Laser CO2 250</option></select></td></tr>`);
});

test('a missing technique is added below the rows of the same face', async () => {
  await withPage(async dom => {
    const report = await applyPpPlanRows(plan('11'));
    assert.equal(report.results[0]!.outcome, 'added', report.results[0]!.reason);
    const rows = Array.from(dom.window.document.querySelectorAll('#body tr')) as any[];
    const first = rows[0]!;
    const added = rows[1]!;
    assert.equal(first.querySelector('select[name*="[name_option]"]').value, '1', 'existing row keeps its place');
    assert.equal(added.querySelector('select[name*="[parent]"]').value, 'k1');
    assert.equal(added.querySelector('select[name*="[name_option]"]').value, '11');
    assert.equal(added.querySelector('input[name$="[name]"]').value, '11');
  });
});

test('a technique already on the face is skipped, not duplicated', async () => {
  await withPage(async dom => {
    const before = dom.window.document.querySelectorAll('#body tr').length;
    const report = await applyPpPlanRows(plan('1'));
    assert.equal(report.results[0]!.outcome, 'skipped');
    assert.match(report.results[0]!.reason, /Already on this face/);
    assert.equal(dom.window.document.querySelectorAll('#body tr').length, before);
  });
});

test('a present row claims the stored copy, so the planned second copy is still added', async () => {
  await withPage(async dom => {
    const document = dom.window.document;
    // The face already holds this technique once, and a present plan row accounts for it.
    (document.querySelector('select[name*="[sub_options_items][0][name_option]"]') as any).value = '11';
    const report = await applyPpPlanRows([{ ...plan('11')[0]!, claimed: 1 }]);
    assert.equal(report.results[0]!.outcome, 'added', report.results[0]!.reason);
  });
});

test('an unknown catalogue id fails without claiming success', async () => {
  await withPage(async () => {
    const report = await applyPpPlanRows(plan('99'));
    assert.equal(report.results[0]!.outcome, 'failed');
    assert.match(report.reason, /Nothing is saved/);
  });
});

test('a plan without an exact catalogue id is skipped', async () => {
  await withPage(async () => {
    const report = await applyPpPlanRows([{ face: '1 Face', magentoFace: 'Face 1', technique: 'x', catalogueId: 'abc' }]);
    assert.equal(report.results[0]!.outcome, 'skipped');
  });
});

test('a Notion-only face label is never used as the Magento parent', async () => {
  await withPage(async dom => {
    const before = dom.window.document.querySelectorAll('#body tr').length;
    const report = await applyPpPlanRows([{ face: 'Face 1', magentoFace: '', technique: 'Laser Metal', catalogueId: '11' }]);
    assert.equal(report.results[0]!.outcome, 'skipped');
    assert.match(report.results[0]!.reason, /No Magento face label/);
    assert.equal(dom.window.document.querySelectorAll('#body tr').length, before);
  });
});

test('an unknown Magento face is skipped without adding an empty row', async () => {
  await withPage(async dom => {
    const before = dom.window.document.querySelectorAll('#body tr').length;
    const report = await applyPpPlanRows([{ face: '1 Face', magentoFace: 'Face 9', technique: 'Laser Metal', catalogueId: '11' }]);
    assert.equal(report.results[0]!.outcome, 'skipped');
    assert.match(report.results[0]!.reason, /not in the native parent dropdown/);
    assert.equal(dom.window.document.querySelectorAll('#body tr').length, before);
  });
});

test('duplicate Magento face labels are refused, not guessed', async () => {
  await withPage(async dom => {
    const parent = dom.window.document.querySelector('select[name*="[parent]"]') as any;
    parent.appendChild(parent.options[0].cloneNode(true));
    const before = dom.window.document.querySelectorAll('#body tr').length;
    const report = await applyPpPlanRows(plan('11'));
    assert.equal(report.results[0]!.outcome, 'skipped');
    assert.match(report.results[0]!.reason, /More than one Magento face/);
    assert.equal(dom.window.document.querySelectorAll('#body tr').length, before);
  });
});

test('an appended row gets a Sort value above the rows of its face', async () => {
  await withPage(async dom => {
    const report = await applyPpPlanRows(plan('11'));
    assert.equal(report.results[0]!.outcome, 'added', report.results[0]!.reason);
    const rows = Array.from(dom.window.document.querySelectorAll('#body tr')) as any[];
    assert.equal(rows[0]!.querySelector('input[name*="[sort]"]').value, '3', 'the existing row keeps its own sort');
    assert.equal(rows[1]!.querySelector('input[name*="[sort]"]').value, '4');
  });
});

test('a face that keeps blank sorts does not get a number', async () => {
  await withPage(async dom => {
    const report = await applyPpPlanRows(plan('11'));
    assert.equal(report.results[0]!.outcome, 'added', report.results[0]!.reason);
    const rows = Array.from(dom.window.document.querySelectorAll('#body tr')) as any[];
    assert.equal(rows[0]!.querySelector('input[name*="[sort]"]').value, '', 'the existing row keeps its blank sort');
    assert.equal(rows[1]!.querySelector('input[name*="[sort]"]').value, '', 'a number would sort above the blank rows');
  }, false, '');
});

test('a re-render during the move does not drop the Sort number of the added row', async () => {
  await withPage(async dom => {
    const records = new Map<any, any>();
    const list: any[] = [];
    const view: any = {};
    view.elems = (next?: unknown[]) => {
      if (Array.isArray(next)) {
        list.splice(0, list.length, ...next);
        // Magento renders the row again from the record list here, dropping the value typed before
        // the move. The existing row is numbered 3, so the added row has to end up as 4 anyway.
        const added = (Array.from(dom.window.document.querySelectorAll('#body tr')) as any[])
          .find((node: any) => node.querySelector('select[name*="[sub_options_items][1][name_option]"]'));
        const input = added?.querySelector('input[name*="[sort]"]') as HTMLInputElement | null;
        if (input) input.value = '1';
        return list;
      }
      return list;
    };
    const recordFor = (node: any) => {
      let record = records.get(node);
      if (!record) { record = { node }; records.set(node, record); list.push(record); }
      return record;
    };
    const ko = { dataFor: recordFor, contextFor: () => ({ $data: view, $parent: null }) };
    const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
    Object.defineProperty(globalThis, 'window', { value: { ko }, configurable: true });
    try {
      const report = await applyPpPlanRows(plan('11'));
      assert.equal(report.results[0]!.outcome, 'added', report.results[0]!.reason);
      const rows = Array.from(dom.window.document.querySelectorAll('#body tr')) as any[];
      assert.equal(rows[0]!.querySelector('input[name*="[sort]"]').value, '3', 'the existing row keeps its own sort');
      assert.equal(rows[1]!.querySelector('input[name*="[sort]"]').value, '4', 'the added row is numbered again after the re-render');
    } finally {
      if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
      else Reflect.deleteProperty(globalThis, 'window');
    }
  });
});

test('the order report names the plan rows that are in place, not a count', async () => {
  await withPage(async dom => {
    const records = new Map<any, any>();
    const list: any[] = [];
    const view: any = {};
    view.elems = (next?: unknown[]) => {
      if (Array.isArray(next)) { list.splice(0, list.length, ...next); return list; }
      return list;
    };
    const recordFor = (node: any) => {
      let record = records.get(node);
      if (!record) { record = { node }; records.set(node, record); list.push(record); }
      return record;
    };
    // The page already holds a record list for the row that is on the form.
    recordFor(dom.window.document.querySelector('#body tr'));
    const ko = { dataFor: recordFor, contextFor: () => ({ $data: view, $parent: null }) };
    const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
    Object.defineProperty(globalThis, 'window', { value: { ko }, configurable: true });
    try {
      const report = await placePpItemRows([
        { face: '1 Face', magentoFace: 'Face 1', technique: 'Tampografia 1 Cor', catalogueId: '1' },
        { face: 'Face 9', magentoFace: 'Face 9', technique: 'Bordado', catalogueId: '99' },
      ], false, null, 'plan');
      assert.equal(report.total, 2);
      assert.equal(report.ordered, 1, 'only the row whose face is on the form counts as placed: ' + JSON.stringify(report));
      assert.deepEqual(report.orderedRows, [0], 'the placed row is named by its plan index');
    } finally {
      if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
      else Reflect.deleteProperty(globalThis, 'window');
    }
  });
});

test('a repeated technique credits only the copy that is in place', async () => {
  await withPage(async dom => {
    const select = dom.window.document.querySelector('select[name*="[name_option]"]') as any;
    const option = dom.window.document.createElement('option');
    option.value = '19'; option.text = 'Laser CO2 250';
    select.appendChild(option); select.value = '19';
    const records = new Map<any, any>();
    const list: any[] = [];
    const view: any = {};
    view.elems = (next?: unknown[]) => {
      if (Array.isArray(next)) { list.splice(0, list.length, ...next); return list; }
      return list;
    };
    const recordFor = (node: any) => {
      let record = records.get(node);
      if (!record) { record = { node }; records.set(node, record); list.push(record); }
      return record;
    };
    recordFor(dom.window.document.querySelector('#body tr'));
    const ko = { dataFor: recordFor, contextFor: () => ({ $data: view, $parent: null }) };
    const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
    Object.defineProperty(globalThis, 'window', { value: { ko }, configurable: true });
    try {
      const report = await placePpItemRows([
        { face: '1 Face', magentoFace: 'Face 1', technique: 'Laser CO2 250', catalogueId: '19' },
        { face: '1 Face', magentoFace: 'Face 1', technique: 'Laser CO2 250', catalogueId: '19' },
      ], false, null, 'plan');
      assert.equal(report.total, 2);
      assert.equal(report.ordered, 1, 'one stored copy satisfies one occurrence');
      assert.deepEqual(report.orderedRows, [0], 'the second copy has no row of its own and is not credited');
    } finally {
      if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
      else Reflect.deleteProperty(globalThis, 'window');
    }
  });
});

test('a repeated technique on one face gets its own Sort value', async () => {
  await withPage(async dom => {
    const document = dom.window.document;
    // Magento's own Add Item gives the page a second row with the same technique on the same face.
    (document.querySelector('#add') as any).click();
    (document.querySelector('select[name*="[sub_options_items][1][name_option]"]') as any).value = '1';
    const report = await placePpItemRows([
      { face: '1 Face', magentoFace: 'Face 1', technique: 'Tampografia 1 Cor', catalogueId: '1' },
      { face: '1 Face', magentoFace: 'Face 1', technique: 'Tampografia 1 Cor', catalogueId: '1' },
    ], true, null, 'plan');
    assert.equal(report.total, 2);
    const sorts = Array.from(document.querySelectorAll('input[name*="[sort]"]'))
      .map((input: any) => input.value);
    assert.deepEqual(sorts, ['1', '2'], 'each copy is numbered, not the first copy twice');
  });
});

// The module names its record list itself, so the list is found by shape, not by one name.
for (const key of ['elems', 'items', 'lineItems']) {
  test(`the saved order follows the loaded record list (${key})`, async () => {
    await withPage(async dom => {
      const records = new Map<any, any>();
      const list: any[] = [];
      const view: any = {};
      view[key] = (next?: unknown[]) => {
        if (Array.isArray(next)) { list.splice(0, list.length, ...next); return list; }
        return list;
      };
      const recordFor = (node: any) => {
        let record = records.get(node);
        if (!record) { record = { node }; records.set(node, record); list.push(record); }
        return record;
      };
      const ko = { dataFor: recordFor, contextFor: () => ({ $data: view, $parent: null }) };
      const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
      Object.defineProperty(globalThis, 'window', { value: { ko }, configurable: true });
      try {
        const report = await applyPpPlanRows(plan('11'));
        assert.equal(report.results[0]!.outcome, 'added', report.results[0]!.reason);
        assert.match(report.results[0]!.reason, /Row order set below its face/);
        const rows = Array.from(dom.window.document.querySelectorAll('#body tr')) as any[];
        assert.equal(list.length, 2, 'both rows are in the record list');
        assert.equal(list[0]!.node, rows[0], 'the existing row stays first in the record list');
        assert.equal(list[1]!.node, rows[1], 'the added row follows it in the record list');
      } finally {
        if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
        else Reflect.deleteProperty(globalThis, 'window');
      }
    });
  });
}

// The dynamic-rows component keeps its record list on the prototype, so an instance-only descriptor
// lookup found no list at all and the added row was left at the top of the table.
test('a saved-order list defined on the component prototype is still found', async () => {
  await withPage(async dom => {
    const records = new Map<any, any>();
    const list: any[] = [];
    const proto: any = {};
    proto.elems = function (next?: unknown[]) {
      if (Array.isArray(next)) { list.splice(0, list.length, ...next); return list; }
      return list;
    };
    const view: any = Object.create(proto);
    const recordFor = (node: any) => {
      let record = records.get(node);
      if (!record) { record = { node }; records.set(node, record); list.push(record); }
      return record;
    };
    const ko = { dataFor: recordFor, contextFor: () => ({ $data: view, $parent: null }) };
    const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
    Object.defineProperty(globalThis, 'window', { value: { ko }, configurable: true });
    try {
      const report = await applyPpPlanRows(plan('11'));
      assert.equal(report.results[0]!.outcome, 'added', report.results[0]!.reason);
      assert.match(report.results[0]!.reason, /Row order set below its face/);
      const rows = Array.from(dom.window.document.querySelectorAll('#body tr')) as any[];
      assert.equal(list.length, 2, 'both rows are in the record list');
      assert.equal(list[0]!.node, rows[0], 'the existing row stays first in the record list');
      assert.equal(list[1]!.node, rows[1], 'the added row follows it in the record list');
    } finally {
      if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
      else Reflect.deleteProperty(globalThis, 'window');
    }
  });
});

test('a technique dropdown filled late is still set', async () => {
  await withPage(async () => {
    const report = await applyPpPlanRows(plan('11'));
    assert.equal(report.results[0]!.outcome, 'added', report.results[0]!.reason);
  }, true);
});

test('the filled form is left showing the Options tab, so opening it needs no click', async () => {
  await withPage(async dom => {
    let clicks = 0;
    dom.window.document.getElementById('tab_options').addEventListener('click', () => { clicks += 1; });
    const report = await applyPpPlanRows(plan('11'));
    assert.equal(report.results[0]!.outcome, 'added', report.results[0]!.reason);
    assert.ok(clicks >= 2, `the Options tab was opened ${clicks} time(s)`);
  });
});

test('a panel that shares the Options tab id is never clicked instead of the nav link', async () => {
  const dom = new JSDOM('<!doctype html>' + FORM + '<ul class="admin__page-nav-items"><li><a id="tab_general" href="#general">General</a></li>' +
    '<li><a href="#options">Options</a></li></ul>' +
    '<div id="toogas_attributesetcustomoptions_attributesetcustomoptions_tabs_options">panel</div>');
  const document = dom.window.document;
  let panel = 0, nav = 0;
  document.getElementById('toogas_attributesetcustomoptions_attributesetcustomoptions_tabs_options')!
    .addEventListener('click', () => { panel += 1; });
  document.querySelector('a[href="#options"]')!.addEventListener('click', () => { nav += 1; });
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { value: document, configurable: true });
  try {
    const response = await import('../src/page/features/pp-scan/page');
    assert.equal(response.activatePpOptionsTab(), true);
    assert.equal(nav, 1);
    assert.equal(panel, 0);
  } finally {
    dom.window.close();
    if (previous) Object.defineProperty(globalThis, 'document', previous);
    else Reflect.deleteProperty(globalThis, 'document');
  }
});

test('the saved order follows a record list exposed through a getter', async () => {
  await withPage(async dom => {
    const list: any[] = [];
    const records = new Map<any, any>();
    const recordFor = (node: any) => {
      let record = records.get(node);
      if (!record) { record = { node }; records.set(node, record); list.push(record); }
      return record;
    };
    const view: any = {};
    Object.defineProperty(view, 'lineRecords', { get: () => list, enumerable: true, configurable: true });
    const ko = { dataFor: recordFor, contextFor: () => ({ $data: view, $parent: null }) };
    const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
    Object.defineProperty(globalThis, 'window', { value: { ko }, configurable: true });
    try {
      const report = await applyPpPlanRows(plan('11'));
      assert.equal(report.results[0]!.outcome, 'added', report.results[0]!.reason);
      assert.match(report.results[0]!.reason, /Row order set below its face/);
      const rows = Array.from(dom.window.document.querySelectorAll('#body tr')) as any[];
      assert.equal(list[0]!.node, rows[0], 'the existing row stays first');
      assert.equal(list[1]!.node, rows[1], 'the added row follows it');
    } finally {
      if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
      else Reflect.deleteProperty(globalThis, 'window');
    }
  });
});

test('a row with no delete control is removed from the list the form posts', async () => {
  const dom = new JSDOM('<!doctype html>' + FORM + '<table><tbody id="body">' +
    '<tr><td><select name="groups[0][options][sub_options_items][0][parent]">' +
    '<option value="k1" selected>Face 1</option></select>' +
    '<select name="groups[0][options][sub_options_items][0][name_option]">' +
    '<option value="11" selected>Laser Metal</option></select>' +
    '<span class="icon">x</span></td></tr>' +
    '<tr><td><select name="groups[0][options][sub_options_items][1][parent]">' +
    '<option value="k1" selected>Face 1</option></select>' +
    '<select name="groups[0][options][sub_options_items][1][name_option]">' +
    '<option value="1" selected>Tampografia</option></select></td></tr>' +
    '</tbody></table>');
  const document = dom.window.document;
  const rows = Array.from(document.querySelectorAll('tr'));
  const record = { name_option: '11' };
  const other = { name_option: '1' };
  const posted = [record, other];
  // Knockout keeps the binding context on the bound node, and the record list on the view model.
  (rows[0] as any).__ko__42 = {
    get: (_target: Element, name: string) => name === 'ko_bindingContext'
      ? { $data: record, $parent: { $data: { elems: posted } } }
      : undefined,
  };
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { value: document, configurable: true });
  try {
    const report = await removePpItemRows([{ face: '1 Face', magentoFace: 'Face 1', technique: 'Laser Metal', catalogueId: '11' }]);
    assert.equal(report.results[0]!.outcome, 'removed', report.results[0]!.reason);
    assert.deepEqual(posted, [other], 'the posted list no longer holds the chosen row');
  } finally {
    dom.window.close();
    if (previous) Object.defineProperty(globalThis, 'document', previous);
    else Reflect.deleteProperty(globalThis, 'document');
  }
});

// Review N2 (14 Dec): the list path is checked against the time limit (or a stop) right before it changes anything.
test('a row with no delete control is left alone once the time limit or a stop arrives during the wait for a control', async () => {
  const dom = new JSDOM('<!doctype html>' + FORM + '<table><tbody id="body">' +
    '<tr><td><select name="groups[0][options][sub_options_items][0][parent]">' +
    '<option value="k1" selected>Face 1</option></select>' +
    '<select name="groups[0][options][sub_options_items][0][name_option]">' +
    '<option value="11" selected>Laser Metal</option></select></td></tr>' +
    '</tbody></table>');
  const document = dom.window.document;
  const record = { name_option: '11' };
  const posted = [record];
  (document.querySelector('tr') as any).__ko__42 = {
    get: (_target: Element, name: string) => name === 'ko_bindingContext' ? { $data: record, $parent: { $data: { elems: posted } } } : undefined,
  };
  // The lane waits up to 0.8 s for a delete control; the background stops it during that wait.
  const row: any = document.querySelector('tr'), search = row.querySelectorAll.bind(row);
  let looked = 0;
  row.querySelectorAll = (selector: string) => {
    if (/button/.test(selector) && ++looked === 2) readPpRemoveProgress();
    return search(selector);
  };
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { value: document, configurable: true });
  try {
    const report = await removePpItemRows([{ face: '1 Face', magentoFace: 'Face 1', technique: 'Laser Metal', catalogueId: '11' }]);
    assert.ok(looked >= 2, 'stopped while waiting for a control');
    assert.equal(report.results[0]!.outcome, 'failed');
    assert.match(report.results[0]!.reason, /^Not tried: the time limit/);
    assert.deepEqual(posted, [record], 'the posted list still holds the row');
  } finally {
    dom.window.close();
    if (previous) Object.defineProperty(globalThis, 'document', previous);
    else Reflect.deleteProperty(globalThis, 'document');
  }
});

test('an icon-only delete control is found inside the row', async () => {
  const dom = new JSDOM('<!doctype html>' + FORM + '<table><tbody id="body">' +
    '<tr><td><select name="groups[0][options][sub_options_items][0][parent]">' +
    '<option value="k1" selected>Face 1</option></select>' +
    '<select name="groups[0][options][sub_options_items][0][name_option]">' +
    '<option value="11" selected>Laser Metal</option></select>' +
    '<input class="admin__control-text" name="groups[0][options][sub_options_items][0][sort]">' +
    '<span class="admin__field-control"><i class="admin__grid-trash"></i></span></td></tr>' +
    '</tbody></table>');
  const document = dom.window.document;
  const target = document.querySelector('tr')!;
  document.querySelector('i.admin__grid-trash')!.addEventListener('click', () => { target.remove(); });
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { value: document, configurable: true });
  try {
    const report = await removePpItemRows([{ face: '1 Face', magentoFace: 'Face 1', technique: 'Laser Metal', catalogueId: '11' }]);
    assert.equal(report.results[0]!.outcome, 'removed', report.results[0]!.reason);
    assert.equal(document.querySelectorAll('select[name*="[parent]"]').length, 0);
  } finally {
    dom.window.close();
    if (previous) Object.defineProperty(globalThis, 'document', previous);
    else Reflect.deleteProperty(globalThis, 'document');
  }
});

test('a chosen row is removed with its own delete control, never Delete all', async () => {
  const dom = new JSDOM('<!doctype html>' + FORM + '<table><tbody id="body">' +
    '<tr><td><select name="groups[0][options][sub_options_items][0][parent]">' +
    '<option value="k1" selected>Face 1</option></select>' +
    '<select name="groups[0][options][sub_options_items][0][name_option]">' +
    '<option value="">-- Please Select --</option><option value="1">Tampografia</option>' +
    '<option value="11" selected>Laser Metal</option></select>' +
    '<button type="button" id="del-row" title="Delete">trash</button></td></tr>' +
    '<tr><td><select name="groups[0][options][sub_options_items][1][parent]">' +
    '<option value="k1" selected>Face 1</option></select>' +
    '<select name="groups[0][options][sub_options_items][1][name_option]">' +
    '<option value="1" selected>Tampografia</option></select>' +
    '<button type="button" id="keep-row" title="Delete">trash</button></td></tr>' +
    '</tbody></table><button type="button" id="delete-all">Delete all</button>');
  const document = dom.window.document;
  let deleteAll = 0;
  document.getElementById('delete-all')!.addEventListener('click', () => { deleteAll += 1; });
  const target = document.querySelector('tr')!;
  document.getElementById('del-row')!.addEventListener('click', () => { target.remove(); });
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { value: document, configurable: true });
  try {
    const report = await removePpItemRows([{ face: '1 Face', magentoFace: 'Face 1', technique: 'Laser Metal', catalogueId: '11' }]);
    assert.equal(report.results[0]!.outcome, 'removed', report.results[0]!.reason);
    assert.equal(deleteAll, 0, 'the page-wide Delete all is never pressed');
    assert.equal(document.querySelectorAll('select[name*="[parent]"]').length, 1);
    assert.ok(document.querySelector('select[name*="[0][name_option]"]')!.getAttribute('name'),
      'the remaining row is renumbered so the posted order has no gap');
  } finally {
    dom.window.close();
    if (previous) Object.defineProperty(globalThis, 'document', previous);
    else Reflect.deleteProperty(globalThis, 'document');
  }
});

test('a delete icon that only listens for a mouse press is still pressed', async () => {
  const dom = new JSDOM('<!doctype html>' + FORM + '<table><tbody id="body">' +
    '<tr><td><select name="groups[0][options][sub_options_items][0][parent]">' +
    '<option value="k1" selected>Face 1</option></select>' +
    '<select name="groups[0][options][sub_options_items][0][name_option]">' +
    '<option value="11" selected>Laser Metal</option></select>' +
    '<td class="admin__delete-cell"><span class="admin__trash-icon" data-bind="click: remove"></span></td></tr>' +
    '</tbody></table>');
  const document = dom.window.document;
  const target = document.querySelector('tr')!;
  // The page listens for the press, not for the click, so a bare click would do nothing.
  document.querySelector('.admin__delete-cell')!.addEventListener('mousedown', () => { target.remove(); });
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { value: document, configurable: true });
  try {
    const report = await removePpItemRows([{ face: '1 Face', magentoFace: 'Face 1', technique: 'Laser Metal', catalogueId: '11' }]);
    assert.equal(report.results[0]!.outcome, 'removed', report.results[0]!.reason);
  } finally {
    dom.window.close();
    if (previous) Object.defineProperty(globalThis, 'document', previous);
    else Reflect.deleteProperty(globalThis, 'document');
  }
});

test('the delete button is pressed, not the label inside it, and a hidden row counts as gone', async () => {
  const dom = new JSDOM('<!doctype html>' + FORM + '<table><tbody id="body">' +
    '<tr><td><select name="options[sub_options_items][sub_options_items][0][parent]">' +
    '<option value="key_pjupep" selected>Face 1</option></select>' +
    '<select name="options[sub_options_items][sub_options_items][0][name_option]">' +
    '<option value="11" selected>Laser Metal</option></select></td>' +
    '<td class="actionDelete"><button class="action-delete" ' +
    'data-bind="click: function(){ $parent.processingDeleteRecord($record().index, $record().recordId); }">' +
    '<span data-bind="i18n: $parent.deleteButtonLabel"></span></button></td></tr>' +
    '</tbody></table>');
  const document = dom.window.document;
  const target = document.querySelector('tr')!;
  let labelPressed = 0;
  document.querySelector('button.action-delete span')!.addEventListener('click', () => { labelPressed += 1; });
  // Magento hides the row through Knockout instead of removing it from the table.
  document.querySelector('button.action-delete')!.addEventListener('click', () => {
    (target as HTMLElement).style.display = 'none';
  });
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { value: document, configurable: true });
  try {
    const report = await removePpItemRows([{ face: '1 Face', magentoFace: 'Face 1', technique: 'Laser Metal', catalogueId: '11' }]);
    assert.equal(report.results[0]!.outcome, 'removed', report.results[0]!.reason);
    assert.equal(labelPressed, 0, 'the button is pressed directly, so its label is never the target');
  } finally {
    dom.window.close();
    if (previous) Object.defineProperty(globalThis, 'document', previous);
    else Reflect.deleteProperty(globalThis, 'document');
  }
});

// The record list is the only lever the page itself uses, so the order lane writes that list and
// leaves the table nodes alone. A table that only looks reordered is lost on the next render.
test('the order lane rewrites the record list the page posts and leaves the table nodes alone', async () => {
  const row = (index: number, id: string, label: string): string =>
    `<tr data-repeat-index="${index}"><td>` +
    `<select name="options[sub_options_items][sub_options_items][${index}][parent]">` +
    `<option value="key_pjupep" selected>Face 1</option></select>` +
    `<select name="options[sub_options_items][sub_options_items][${index}][name_option]">` +
    `<option value="${id}" selected>${label}</option></select></td></tr>`;
  const dom = new JSDOM('<!doctype html>' + FORM + '<table><tbody id="body">' +
    row(0, '11', 'Laser Metal') + row(1, '1', 'Tampografia') + '</tbody></table>');
  const document = dom.window.document;
  const records = [{ id: '11' }, { id: '1' }];
  const list: unknown[] = records.slice();
  const component: Record<string, unknown> = {};
  component.elems = (next?: unknown[]) => {
    if (Array.isArray(next)) { list.splice(0, list.length, ...next); return list; }
    return list;
  };
  const ko = { dataFor: () => component, contextFor: () => ({ $data: component, $parent: null }) };
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'window', { value: { ko }, configurable: true });
  Object.defineProperty(globalThis, 'document', { value: document, configurable: true });
  try {
    const report = await placePpItemRows([
      { face: '1 Face', magentoFace: 'Face 1', technique: 'Tampografia', catalogueId: '1' },
      { face: '1 Face', magentoFace: 'Face 1', technique: 'Laser Metal', catalogueId: '11' },
    ]);
    assert.equal(report.ordered, 2, report.reason);
    assert.equal(report.modelMoved, true);
    assert.equal(list[0], records[1], 'the record for catalogue id 1 is first in the list');
    assert.equal(list[1], records[0]);
    assert.equal((document.querySelector('select[name*="[0][name_option]"]') as HTMLSelectElement).value, '11',
      'the table nodes are not reordered');
  } finally {
    dom.window.close();
    if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
    else Reflect.deleteProperty(globalThis, 'window');
    if (previousDocument) Object.defineProperty(globalThis, 'document', previousDocument);
    else Reflect.deleteProperty(globalThis, 'document');
  }
});

test('a row button labelled Delete all is still the control that is pressed', async () => {
  const dom = new JSDOM('<!doctype html>' + FORM + '<table><tbody id="body">' +
    '<tr><td><select name="options[sub_options_items][sub_options_items][0][parent]">' +
    '<option value="key_pjupep" selected>Face 1</option></select>' +
    '<select name="options[sub_options_items][sub_options_items][0][name_option]">' +
    '<option value="11" selected>Laser Metal</option></select></td>' +
    '<td class="toogas_form.areas.options.sub_options_items.0.actionDelete">' +
    '<button class="action-delete" data-bind="click: function(){ $parent.processingDeleteRecord(0, 7); }">' +
    '<span data-bind="i18n: $parent.deleteButtonLabel">Delete all</span></button></td></tr>' +
    '</tbody></table>');
  const document = dom.window.document;
  const row = document.querySelector('tr')!;
  let pressedTag = '';
  document.querySelector('button.action-delete')!.addEventListener('click', (event: Event) => {
    // The page-wide Delete all sits outside the row, so this label is the row's own button.
    pressedTag = (event.target as HTMLElement).tagName;
    row.remove();
  });
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { value: document, configurable: true });
  try {
    const report = await removePpItemRows([{ face: '1 Face', magentoFace: 'Face 1', technique: 'Laser Metal', catalogueId: '11' }]);
    assert.equal(report.results[0]!.outcome, 'removed', report.results[0]!.reason);
    assert.equal(pressedTag, 'BUTTON', 'the button is the target, not the cell around it');
  } finally {
    dom.window.close();
    if (previous) Object.defineProperty(globalThis, 'document', previous);
    else Reflect.deleteProperty(globalThis, 'document');
  }
});

test('the order lane reports what it saw', async () => {
  const cell = (index: number, id: string): string =>
    '<td><select name="options[sub_options_items][sub_options_items][' + index + '][parent]">' +
    '<option selected>Face 1</option></select>' +
    '<select name="options[sub_options_items][sub_options_items][' + index + '][name_option]">' +
    '<option value="' + id + '" selected>' + id + '</option></select></td>';
  const dom = new JSDOM('<!doctype html>' + FORM + '<table><tbody><tr>' + cell(0, '11') + '</tr><tr>' + cell(1, '1') + '</tr></tbody></table>');
  const document = dom.window.document;
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { value: document, configurable: true });
  try {
    const report = await placePpItemRows([
      { face: '1 Face', magentoFace: 'Face 1', technique: 'Tampografia 1 Cor', catalogueId: '1' },
      { face: '1 Face', magentoFace: 'Face 1', technique: 'Laser Metal', catalogueId: '11' },
    ]);
    assert.equal(report.diagnostics?.tableFound, true);
    assert.equal(report.diagnostics?.rowCount, 2);
    assert.deepEqual(report.diagnostics?.modelOrder, [], 'no record list, so no model order');
    assert.deepEqual(Array.from(document.querySelectorAll('select[name*="[name_option]"]'))
      .map(select => (select as HTMLSelectElement).value), ['11', '1'], 'the table nodes are left as they are');
    assert.equal(report.diagnostics?.build, 'pp-order-4');
    assert.equal(report.diagnostics?.listFound, false, 'no page model in this fixture');
    assert.equal(report.ordered, 0, 'no record list means no order is set');
    assert.match(report.reason, /record list that Save posts was not found/);
  } finally {
    dom.window.close();
    if (previous) Object.defineProperty(globalThis, 'document', previous);
    else Reflect.deleteProperty(globalThis, 'document');
  }
});

test('a second copy of a technique already on the face is added', async () => {
  await withPage(async dom => {
    const before = dom.window.document.querySelectorAll('#body tr').length;
    const report = await applyPpPlanRows([
      { face: '1 Face', magentoFace: 'Face 1', technique: 'Tampografia 1 Cor', catalogueId: '1' },
      { face: '1 Face', magentoFace: 'Face 1', technique: 'Tampografia 1 Cor', catalogueId: '1' },
    ]);
    // The stored copy satisfies the first plan row, and the second row is a real addition.
    assert.equal(report.results[0]!.outcome, 'skipped');
    assert.match(report.results[0]!.reason, /Already on this face/);
    assert.equal(report.results[1]!.outcome, 'added', report.results[1]!.reason);
    // This fixture has no page model, so only the visible row can be placed; the copy is real.
    assert.match(report.results[1]!.reason, /Added to the form|Row order set below its face/);
    assert.equal(dom.window.document.querySelectorAll('#body tr').length, before + 1);
  });
});

test('the plan arrangement puts a technique Notion lists first at the top of its face', async () => {
  const row = (index: number, id: string): string =>
    `<tr><td><select name="options[sub_options_items][sub_options_items][${index}][parent]">` +
    `<option value="key_pjupep" selected>Face 1</option></select>` +
    `<select name="options[sub_options_items][sub_options_items][${index}][name_option]">` +
    `<option value="${id}" selected>${id}</option></select></td></tr>`;
  const dom = new JSDOM('<!doctype html>' + FORM + '<table><tbody>' + row(0, '99') + row(1, '11') + row(2, '1') + '</tbody></table>');
  const document = dom.window.document;
  const records = [{ id: '99' }, { id: '11' }, { id: '1' }];
  const list: unknown[] = records.slice();
  const component: Record<string, unknown> = {};
  component.elems = (next?: unknown[]) => {
    if (Array.isArray(next)) { list.splice(0, list.length, ...next); return list; }
    return list;
  };
  const ko = { dataFor: () => component, contextFor: () => ({ $data: component, $parent: null }) };
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'window', { value: { ko }, configurable: true });
  Object.defineProperty(globalThis, 'document', { value: document, configurable: true });
  try {
    const report = await placePpItemRows([
      { face: 'Face 1', magentoFace: 'Face 1', technique: 'Tampografia', catalogueId: '1' },
      { face: 'Face 1', magentoFace: 'Face 1', technique: 'Laser Metal', catalogueId: '11' },
    ], false, null, 'plan');
    assert.equal(report.ordered, 2, report.reason);
    assert.deepEqual((list as Array<{ id: string }>).map(entry => entry.id), ['1', '11', '99'],
      'the planned rows come first in plan order and the row Notion does not name follows');
  } finally {
    dom.window.close();
    if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
    else Reflect.deleteProperty(globalThis, 'window');
    if (previousDocument) Object.defineProperty(globalThis, 'document', previousDocument);
    else Reflect.deleteProperty(globalThis, 'document');
  }
});

// Two techniques on one face as the live form showed them: ids 1 and 11, both on Magento's
// default Sort 1. The lane has to number them in plan order and read the numbers back.
async function withSortPage(run: (dom: any) => Promise<void>, options: {
  sorts: string[];
  bound?: 'accept' | 'reject';
  rerender?: boolean;
}): Promise<void> {
  const ids = ['1', '11'];
  const rows = options.sorts.map((sort, index) =>
    `<tr><td><select name="options[sub_options_items][sub_options_items][${index}][parent]">` +
    `<option value="k1" selected>Face 1</option></select>` +
    `<select name="options[sub_options_items][sub_options_items][${index}][name_option]">` +
    `<option value="${ids[index]}" selected>${ids[index]}</option></select>` +
    `<input name="options[sub_options_items][sub_options_items][${index}][name]" value="${ids[index]}">` +
    `<input name="options[sub_options_items][sub_options_items][${index}][sort]" value="${sort}">` +
    `</td></tr>`).join('');
  const dom = new JSDOM(`<!doctype html>${FORM}<table><tbody>${rows}</tbody></table>`);
  const document = dom.window.document;
  const records = options.sorts.map(sort => ({ sort }));
  const inputs = Array.from(document.querySelectorAll('input[name*="[sort]"]')) as any[];
  if (options.rerender) {
    // Knockout renders the input from the record again shortly after it is typed into.
    for (const input of inputs) input.addEventListener('change', () => {
      const index = Array.from(document.querySelectorAll('tr')).indexOf(input.closest('tr'));
      setTimeout(() => { input.value = records[index]!.sort; }, 20);
    });
  }
  const ko = options.bound ? {
    dataFor: () => null,
    contextFor: (node: any) => {
      const row = node && node.closest ? node.closest('tr') : null;
      const index = row ? Array.from(document.querySelectorAll('tr')).indexOf(row) : -1;
      const record = records[index];
      if (!record) return null;
      const sort = (value?: unknown) => {
        if (value === undefined) return record.sort;
        if (options.bound === 'accept') record.sort = String(value);
        return record.sort;
      };
      return { $data: { sort }, $parent: null };
    },
  } : null;
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const previousEvent = Object.getOwnPropertyDescriptor(globalThis, 'Event');
  Object.defineProperty(globalThis, 'document', { value: document, configurable: true });
  Object.defineProperty(globalThis, 'Event', { value: dom.window.Event, configurable: true });
  if (ko) Object.defineProperty(globalThis, 'window', { value: { ko }, configurable: true });
  try {
    await run(dom);
  } finally {
    dom.window.close();
    if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
    else Reflect.deleteProperty(globalThis, 'window');
    if (previousDocument) Object.defineProperty(globalThis, 'document', previousDocument);
    else Reflect.deleteProperty(globalThis, 'document');
    if (previousEvent) Object.defineProperty(globalThis, 'Event', previousEvent);
    else Reflect.deleteProperty(globalThis, 'Event');
  }
}

const facePlan = [
  { face: '1 Face', magentoFace: 'Face 1', technique: 'Tampografia 1 Cor', catalogueId: '1' },
  { face: '1 Face', magentoFace: 'Face 1', technique: 'Laser Metal', catalogueId: '11' },
];

const liveSorts = (dom: any): string[] => Array.from(dom.window.document.querySelectorAll('input[name*="[sort]"]'))
  .map((input: any) => input.value);

test('two options on one face get distinct Sort values in Notion order (PP 42)', async () => {
  await withSortPage(async dom => {
    const report = await placePpItemRows(facePlan, true, null, 'append');
    assert.equal(report.sortTotal, 2);
    assert.equal(report.sortSet, 2, report.reason);
    assert.deepEqual(report.sortRows, [0, 1]);
    assert.deepEqual(liveSorts(dom), ['1', '2'], 'the duplicate default Sort 1 is replaced');
  }, { sorts: ['1', '1'] });
});

test('a partial plan continues after the Sort numbers already on its face', async () => {
  // The save lane receives only the rows the apply handled, so an added row must not restart the
  // face at Sort 1 and collide with the row that was already there.
  const dom = new JSDOM('<!doctype html>' + FORM + '<table><tbody>' +
    '<tr><td><select name="options[sub_options_items][sub_options_items][0][parent]">' +
    '<option value="k1" selected>Face 1</option></select>' +
    '<select name="options[sub_options_items][sub_options_items][0][name_option]">' +
    '<option value="1" selected>Tampografia 1 Cor</option></select>' +
    '<input name="options[sub_options_items][sub_options_items][0][sort]" value="1"></td></tr>' +
    '<tr><td><select name="options[sub_options_items][sub_options_items][1][parent]">' +
    '<option value="k1" selected>Face 1</option></select>' +
    '<select name="options[sub_options_items][sub_options_items][1][name_option]">' +
    '<option value="11" selected>Laser Metal</option></select>' +
    '<input name="options[sub_options_items][sub_options_items][1][sort]" value="1"></td></tr>' +
    '</tbody></table>');
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const previousEvent = Object.getOwnPropertyDescriptor(globalThis, 'Event');
  Object.defineProperty(globalThis, 'document', { value: dom.window.document, configurable: true });
  Object.defineProperty(globalThis, 'Event', { value: dom.window.Event, configurable: true });
  try {
    const report = await placePpItemRows([
      { face: '1 Face', magentoFace: 'Face 1', technique: 'Laser Metal', catalogueId: '11' },
    ], true, null, 'append');
    assert.equal(report.sortTotal, 1);
    assert.equal(report.sortSet, 1, report.reason);
    assert.deepEqual(Array.from(dom.window.document.querySelectorAll('input[name*="[sort]"]'))
      .map((input: any) => input.value), ['1', '2']);
  } finally {
    dom.window.close();
    if (previous) Object.defineProperty(globalThis, 'document', previous);
    else Reflect.deleteProperty(globalThis, 'document');
    if (previousEvent) Object.defineProperty(globalThis, 'Event', previousEvent);
    else Reflect.deleteProperty(globalThis, 'Event');
  }
});

test('an input-only Sort write is not credited while the bound record still says 1', async () => {
  await withSortPage(async dom => {
    const report = await placePpItemRows(facePlan, true, null, 'append');
    assert.equal(report.sortTotal, 2);
    assert.equal(report.sortSet, 1, 'the row whose record never took 2 is not credited');
    assert.deepEqual(report.sortRows, [0]);
    assert.match(report.reason, /Sort was not kept on 1 of 2 planned row\(s\)/);
  }, { sorts: ['1', '1'], bound: 'reject' });
});

test('a re-render that restores Magento\'s default Sort is corrected through the bound record', async () => {
  await withSortPage(async dom => {
    const report = await placePpItemRows(facePlan, true, null, 'append');
    assert.equal(report.sortSet, 2, report.reason);
    assert.deepEqual(liveSorts(dom), ['1', '2'], 'the value survives the re-render');
  }, { sorts: ['1', '1'], bound: 'accept', rerender: true });
});

test('a re-render that keeps restoring duplicate Sort values is reported, not saved', async () => {
  await withSortPage(async dom => {
    const report = await placePpItemRows(facePlan, true, null, 'append');
    assert.equal(report.sortSet, 1);
    assert.match(report.reason, /Sort was not kept on 1 of 2 planned row\(s\)/);
    assert.deepEqual(liveSorts(dom), ['1', '1']);
  }, { sorts: ['1', '1'], bound: 'reject', rerender: true });
});

// The saved record is the only proof that the page posted these numbers; the fresh readback is
// judged by face label and by occurrence, so a repeated technique numbers both of its rows.
const storedSnapshot = (items: Array<{ parent: string; id: string; sort: string }>) => ({
  locations: { state: 'available', rows: [{ values: { key_id: 'k1', name: 'Face 1' } }] },
  items: { state: 'available', rows: items.map(entry => ({
    values: { parent: entry.parent, name_option: entry.id, sort: entry.sort },
  })) },
});

test('the saved readback keeps each planned Sort value', async () => {
  assert.equal(ppSavedSortMismatch(storedSnapshot([
    { parent: 'k1', id: '1', sort: '1' },
    { parent: 'k1', id: '11', sort: '2' },
  ]), facePlan), null);
  assert.equal(ppSavedSortMismatch(storedSnapshot([
    { parent: 'k1', id: '1', sort: '1' },
    { parent: 'k1', id: '1', sort: '2' },
    { parent: 'k1', id: '11', sort: '3' },
  ]), [facePlan[0]!, plan('1')[0]!, facePlan[1]!]), null, 'a repeated technique numbers both copies');
});

test('Save is blocked when the Sort report is missing, unnumbered or short', () => {
  // No report at all: the old lane read this as "0 of 0", which let Save press.
  assert.match(ppSaveSortBlock(null, 2) ?? '', /Sort values could not be read back/);
  assert.match(ppSaveSortBlock(undefined, 2) ?? '', /Sort values could not be read back/);
  assert.match(ppSaveSortBlock('not-a-report', 2) ?? '', /Sort values could not be read back/);
  // A report without a Sort account numbers no rows, so there is nothing to trust.
  assert.match(ppSaveSortBlock({ total: 2, ordered: 2, reason: '' }, 2) ?? '', /reported no Sort plan for the 2 row/);
  assert.match(ppSaveSortBlock({ total: 2, ordered: 2, sortTotal: 0, sortSet: 0, reason: '' }, 2) ?? '',
    /reported no Sort plan/);
  assert.match(ppSaveSortBlock({ total: 2, ordered: 2, sortTotal: '2', sortSet: 2, reason: '' }, 2) ?? '',
    /reported no Sort plan/, 'a string count is not an answer');
  // A report that numbers fewer rows than are being saved proves only part of the column.
  assert.match(ppSaveSortBlock({ total: 3, ordered: 3, sortTotal: 2, sortSet: 2, reason: '' }, 3) ?? '',
    /planned Sort for 2 of the 3 row/);
  // The duplicate Sort 1 case: the rows are placed but the values did not survive.
  assert.match(ppSaveSortBlock({ total: 2, ordered: 2, sortTotal: 2, sortSet: 1, reason: '' }, 2) ?? '',
    /1 of 2 read back/);
  // Verified rows pass, and an empty save (a removal carries no rows) has no Sort plan to hold.
  assert.equal(ppSaveSortBlock({ total: 2, ordered: 2, sortTotal: 2, sortSet: 2, reason: '' }, 2), null);
  assert.equal(ppSaveSortBlock(null, 0), null);
});

test('order apply never credits rows that the Sort Save gate would reject', () => {
  const unnumbered = { total: 2, ordered: 2, orderedRows: [0, 1], reason: '' };
  assert.match(ppSaveSortBlock(unnumbered, facePlan.length) ?? '', /no Sort plan/);
  assert.deepEqual(ppOrderApplyResults(facePlan, unnumbered).map(row => row.outcome), ['failed', 'failed']);

  const partial = { ...unnumbered, sortTotal: 2, sortSet: 1, sortRows: [0] };
  assert.match(ppSaveSortBlock(partial, facePlan.length) ?? '', /1 of 2 read back/);
  assert.deepEqual(ppOrderApplyResults(facePlan, partial).map(row => row.outcome), ['failed', 'failed']);

  const verified = { ...partial, sortSet: 2, sortRows: [0, 1] };
  assert.equal(ppSaveSortBlock(verified, facePlan.length), null);
  assert.deepEqual(ppOrderApplyResults(facePlan, verified).map(row => row.outcome), ['ordered', 'ordered']);
});

test('a save is never reported saved without a fresh read-back', () => {
  // The record could not be read again: the write happened, the stored values are unproven.
  const unread = ppSaveVerification({ reason: 'the record was not ready to read within 30 seconds' }, facePlan);
  assert.equal(unread.status, 'unknown');
  assert.match(unread.detail, /read-back did not complete \(the record was not ready/);
  assert.match(ppSaveVerification({}, facePlan).detail, /read-back did not complete \(no reason/);
  // A read-back that answered with the planned Sort values is the only saved outcome.
  const good = ppSaveVerification({ snapshot: storedSnapshot([
    { parent: 'k1', id: '1', sort: '1' },
    { parent: 'k1', id: '11', sort: '2' },
  ]) }, facePlan);
  assert.deepEqual(good, { status: 'saved', detail: '' });
  // A read-back that answered with a restored default is unknown, not saved.
  const restored = ppSaveVerification({ snapshot: storedSnapshot([
    { parent: 'k1', id: '1', sort: '1' },
    { parent: 'k1', id: '11', sort: '1' },
  ]) }, facePlan);
  assert.equal(restored.status, 'unknown');
  assert.match(restored.detail, /11 was stored with Sort 1 instead of 2/);
  // Lists that did not read are an unproven read-back too, never a pass.
  const unreadable = ppSaveVerification({ snapshot: {
    locations: { state: 'available', rows: [{ values: { key_id: 'k1', name: 'Face 1' } }] },
    items: { state: 'unavailable', rows: [] },
  } }, facePlan);
  assert.equal(unreadable.status, 'unknown');
  assert.match(unreadable.detail, /did not include the item and face lists/);
});

test('the saved readback names a restored duplicate Sort', async () => {
  const mismatch = ppSavedSortMismatch(storedSnapshot([
    { parent: 'k1', id: '1', sort: '1' },
    { parent: 'k1', id: '11', sort: '1' },
  ]), facePlan);
  assert.match(mismatch ?? '', /11 was stored with Sort 1 instead of 2/);
  assert.match(ppSavedSortMismatch(storedSnapshot([
    { parent: 'k1', id: '1', sort: '1' },
  ]), facePlan) ?? '', /11.*was not in the read-back/);
});

// PP429 is UNCERTAIN (possibly partially applied) and PP601 is protected: neither may be written.
test('protected PP codes are recognised in every paired-code spelling, and nothing else is', () => {
  for (const code of ['429', 'PP429', 'pp 429', 'PP 0429', 'PP-429', ' 429 ', 429]) assert.equal(ppBusinessCode(code), '429');
  for (const code of ['601', 'PP601', 'PP0601', 'PP_601']) assert.equal(ppBusinessCode(code), '601');
  for (const bad of ['', 'PP', 'PP429x', '429/601', 'abc', null, undefined, {}]) assert.equal(ppBusinessCode(bad), null);
  for (const text of ['PP 429 Aventais', 'AS>PP0429_AVENTAIS', 'x_PP601', 'pp-601', 'Perfil PP#429']) assert.ok(protectedPpCodeIn(text), text);
  for (const text of ['PP4290', 'PP1429', 'PP 430', 'PP6010', 'APP429', 'Aventais 429', 'PP 0042', '']) assert.equal(protectedPpCodeIn(text), null, text);
  assert.equal(protectedPpCodeIn({ 1: { option_title: 'PP 601 PT' } }), '601');
});

test('an Apply or Save request is refused for PP429, PP601, a protected entity id or a missing code', () => {
  assert.match(protectedPpRequest('PP429', '966') ?? '', /PP429.*UNCERTAIN.*never be replayed.*Nothing was changed/);
  assert.match(protectedPpRequest('0601', '966') ?? '', /PP601 is protected.*Nothing was changed/);
  assert.match(protectedPpRequest('430', '429') ?? '', /Magento entity 429 is a protected PP record/);
  assert.match(protectedPpRequest('430', '601') ?? '', /Magento entity 601 is a protected PP record/);
  assert.match(protectedPpRequest(undefined, '966') ?? '', /paired Notion PP code is missing/);
  assert.match(protectedPpRequest('', '966') ?? '', /paired Notion PP code is missing/);
  assert.equal(protectedPpRequest('430', '966'), null);
  assert.equal(protectedPpRequest('PP4290', '4290'), null);
});

test('a scanned form title or title translation names a protected PP', () => {
  const snapshot = (general: Record<string, any>, generalTranslations?: any): any => ({ general, generalTranslations });
  assert.equal(protectedPpInSnapshot(snapshot({ option_title: 'PP 429 Aventais' })), '429');
  assert.equal(protectedPpInSnapshot(snapshot({ option_title: 'Neutral' }, { raw: '{"1":{"option_title":"PP0601 PT"}}' })), '601');
  assert.equal(protectedPpInSnapshot(snapshot({ option_title: 'Neutral', translations: { 2: { option_title: 'PP-429 ES' } } })), '429');
  assert.equal(protectedPpInSnapshot(snapshot({ option_title: 'PP 430 Aventais' })), null);
  assert.equal(protectedPpInSnapshot(undefined), null);
});

const detachApply = (fn: unknown): ((...args: any[]) => any) => new Function(`return (${String(fn)})`)();

for (const [where, setup] of [
  ['paired code', (_document: any) => '429'],
  ['form title', (document: any) => { document.body.insertAdjacentHTML('afterbegin', '<input name="general[option_title]" value="PP 0601 Canetas">'); return '430'; }],
  ['attribute set', (document: any) => {
    document.body.insertAdjacentHTML('afterbegin', '<select name="general[attribute_set_id][]" multiple>' +
      '<option value="1">AS>PP0430_OTHER</option><option value="2" selected>AS>PP0429_AVENTAIS</option></select>');
    return '430';
  }],
] as const) {
  test(`the page apply and remove refuse PP429/PP601 from the ${where} before any click`, async () => {
    await withPage(async dom => {
      const document = dom.window.document;
      const code = setup(document);
      let clicks = 0;
      document.addEventListener('click', () => { clicks += 1; }, true);
      const before = document.querySelectorAll('tr').length;
      const added = await detachApply(applyPpPlanRows)(plan('11'), code);
      assert.equal(added.results[0].outcome, 'failed');
      assert.match(added.reason, /^Refused: .*PP(429|601)\..*Nothing was clicked\./);
      assert.equal(added.results[0].reason, added.reason);
      const removed = await detachApply(removePpItemRows)(plan('1'), code);
      assert.equal(removed.results[0].outcome, 'failed');
      assert.match(removed.reason, /^Refused: .*Nothing was clicked\./);
      assert.equal(clicks, 0, 'no native control was clicked, not even the Options tab');
      assert.equal(document.querySelectorAll('tr').length, before);
    });
  });
}

test('a non-protected attribute set and title leave the page apply unchanged', async () => {
  await withPage(async dom => {
    const document = dom.window.document;
    document.body.insertAdjacentHTML('afterbegin', '<input name="general[option_title]" value="PP 430 Aventais">' +
      '<select name="general[attribute_set_id][]" multiple><option value="2">AS>PP0429_AVENTAIS</option>' +
      '<option value="3" selected>AS>PP0430_AVENTAIS</option></select>');
    const report = await applyPpPlanRows(plan('11'), '430');
    assert.equal(report.results[0]!.outcome, 'added', report.results[0]!.reason);
  });
});

// Drift guard: protected.ts and the three self-contained <pp-guard> copies must agree.
const GUARD_FILES = ['apply.ts', 'remove.ts', 'save.ts'].map(name => `src/page/features/pp-scan/${name}`);
const guardBlock = (file: string): string => {
  const source = readFileSync(file, 'utf8');
  const start = source.indexOf('// <pp-guard>'), end = source.indexOf('// </pp-guard>');
  assert.ok(start !== -1 && end > start, `${file} has one <pp-guard> block`);
  assert.equal(source.indexOf('// <pp-guard>', start + 1), -1, `${file} has only one <pp-guard> block`);
  return source.slice(start, end);
};
const guardList = (block: string, name: string): string[] => {
  const match = new RegExp(`const ${name}: string\\[\\] = \\[([^\\]]*)\\];`).exec(block);
  assert.ok(match, `the <pp-guard> block declares ${name}`);
  return [...match![1]!.matchAll(/'(\d+)'/g)].map(entry => entry[1]!);
};

test('the three <pp-guard> copies are identical and carry the protected.ts lists', () => {
  const blocks = GUARD_FILES.map(guardBlock);
  assert.equal(blocks[1], blocks[0], 'remove.ts matches apply.ts');
  assert.equal(blocks[2], blocks[0], 'save.ts matches apply.ts');
  assert.deepEqual(guardList(blocks[0]!, 'codes'), [...PROTECTED_PP_CODE_LIST]);
  assert.deepEqual(guardList(blocks[0]!, 'entities'), [...PROTECTED_PP_ENTITY_IDS]);
});

const driftCases: Array<{ name: string; ppCode: string; entityId: string; title?: string; attributeSets?: string[] }> = [
  ...PROTECTED_PP_CODE_LIST.flatMap(code => [
    { name: `code ${code}`, ppCode: code, entityId: '42' },
    { name: `code PP 0${code}`, ppCode: `PP 0${code}`, entityId: '42' },
    { name: `title PP-${code}`, ppCode: '430', entityId: '42', title: `PP-${code} Aventais` },
    { name: `set AS>PP0${code}`, ppCode: '430', entityId: '42', attributeSets: [`AS>PP0${code}_X`] },
  ]),
  ...PROTECTED_PP_ENTITY_IDS.map(entityId => ({ name: `entity ${entityId}`, ppCode: '430', entityId })),
  { name: 'plain PP 430', ppCode: '430', entityId: '42', title: 'PP 430', attributeSets: ['AS>PP0430_X'] },
  { name: 'near misses', ppCode: 'PP4290', entityId: '4290', title: 'PP 1429 APP601 Aventais 429', attributeSets: ['AS>PP6010_X'] },
  { name: 'missing code', ppCode: '', entityId: '42' },
  { name: 'form not rendered', ppCode: '430', entityId: '42' },
  { name: 'title not rendered', ppCode: '430', entityId: '42', attributeSets: ['AS>PP0430_X'] },
  { name: 'set not rendered', ppCode: '430', entityId: '42', title: 'PP 430 Aventais' },
  { name: 'blank set', ppCode: '430', entityId: '42', title: 'PP 430 Aventais', attributeSets: [' '] },
];
const detachGuard = (fn: unknown): ((...args: any[]) => any) => new Function(`return (${String(fn)})`)();

for (const entry of driftCases) {
  test(`<pp-guard> copies agree with protected.ts: ${entry.name}`, async () => {
    const expected = protectedPpPageDecision(entry);
    const html = (entry.title !== undefined ? `<input name="general[option_title]" value="${entry.title}">` : '') +
      (entry.attributeSets ? `<select name="general[attribute_set_id][]" multiple><option value="0">AS&gt;PP0429_NOT_SELECTED</option>` +
        entry.attributeSets.map((label, at) => `<option value="${at + 1}" selected>${label.replace('>', '&gt;')}</option>`).join('') + '</select>' : '');
    const dom = new JSDOM(`<!doctype html><body>${html}</body>`, { url:
      `https://bestofgifts.pt/admin/toogas_attributesetcustomoptions/attributesetcustomoptions/edit/attributesetcustomoptions_id/${entry.entityId}/key/K/` });
    const previous = Object.getOwnPropertyDescriptor(globalThis, 'document');
    Object.defineProperty(globalThis, 'document', { value: dom.window.document, configurable: true });
    try {
      // No Save button on the page: an allowed press reports "not found", a refusal says "Refused".
      const pressed = detachGuard(pressPpSave)(entry.ppCode);
      assert.equal(/^Refused: /.test(pressed.reason), expected, `save: ${pressed.reason}`);
      // Apply and remove run their whole lane when allowed; their block is identical to save's
      // (checked above), so only their refusals are driven here.
      if (expected) {
        for (const fn of [applyPpPlanRows, removePpItemRows]) {
          const report = await detachGuard(fn)(plan('11'), entry.ppCode);
          assert.match(report.reason, /^Refused: /);
          assert.equal(report.results[0].outcome, 'failed');
        }
      }
    } finally {
      dom.window.close();
      if (previous) Object.defineProperty(globalThis, 'document', previous);
      else Reflect.deleteProperty(globalThis, 'document');
    }
  });
}

// 2026-12-10: the guard used to pass a form whose title and set were not rendered yet. Now it refuses.
for (const [name, html, why] of [
  ['nothing rendered', '', /the Magento form title could not be read/],
  ['no Attribute Set rendered', '<input name="general[option_title]" value="PP 430 Aventais">', /the Magento Attribute Set could not be read/],
] as const) {
  test(`<pp-guard>: ${name} is refused in apply, remove and save before any click`, async () => {
    const dom = new JSDOM(`<!doctype html><body>${html}<button id="save" type="button">Save</button></body>`, { url:
      'https://bestofgifts.pt/admin/toogas_attributesetcustomoptions/attributesetcustomoptions/edit/attributesetcustomoptions_id/42/key/K/' });
    const previous = Object.getOwnPropertyDescriptor(globalThis, 'document');
    Object.defineProperty(globalThis, 'document', { value: dom.window.document, configurable: true });
    let clicks = 0; dom.window.document.addEventListener('click', () => { clicks += 1; }, true);
    try {
      const pressed = detachGuard(pressPpSave)('430');
      assert.equal(pressed.clicked, false); assert.match(pressed.reason, why);
      for (const fn of [applyPpPlanRows, removePpItemRows]) {
        const report = await detachGuard(fn)(plan('11'), '430');
        assert.match(report.reason, /^Refused: /); assert.match(report.reason, why);
      }
      assert.equal(clicks, 0);
    } finally {
      dom.window.close();
      if (previous) Object.defineProperty(globalThis, 'document', previous);
      else Reflect.deleteProperty(globalThis, 'document');
    }
  });
}

test('<pp-guard>: the title and Attribute Set are read from Magento\'s form components when they are not rendered', () => {
  const run = (title: unknown, setIds: unknown, labels: Array<{ value: string; label: string }>) => {
    const dom = new JSDOM('<!doctype html><body><button id="save" type="button">Save</button></body>', { url:
      'https://bestofgifts.pt/admin/toogas_attributesetcustomoptions/attributesetcustomoptions/edit/attributesetcustomoptions_id/42/key/K/' });
    const globals = globalThis as any, previous = Object.getOwnPropertyDescriptor(globalThis, 'document'), oldRequire = globals.require;
    Object.defineProperty(globalThis, 'document', { value: dom.window.document, configurable: true });
    const fields = [{ index: 'option_title', dataScope: 'data.general.option_title', value: () => title },
      { index: 'attribute_set_id', dataScope: 'data.general.attribute_set_id', value: () => setIds, options: () => [{ label: 'PP', value: labels }] }];
    globals.require = (name: string) => name === 'uiRegistry' ? { filter: (query: string) => fields.filter(item => query === 'index = ' + item.index) } : undefined;
    try { return detachGuard(pressPpSave)('430'); }
    finally {
      globals.require = oldRequire; dom.window.close();
      if (previous) Object.defineProperty(globalThis, 'document', previous); else Reflect.deleteProperty(globalThis, 'document');
    }
  };
  const sets = [{ value: '7', label: 'AS>PP0430_Aventais' }, { value: '8', label: 'AS>PP0429_Aventais' }];
  assert.match(run('PP 430 Aventais', ['8'], sets).reason, /Refused: the Magento Attribute Set names PP429/);
  assert.match(run('AS>PP0601 Canetas', ['7'], sets).reason, /Refused: the Magento form title names PP601/);
  assert.match(run('PP 430 Aventais', [], sets).reason, /Refused: the Magento Attribute Set could not be read/);
  // Readable and not protected: the guard lets it through (the Save button is pressed).
  assert.equal(run('PP 430 Aventais', ['7'], sets).clicked, true);
});

// Live step 4 (2026-12-10, record 977): after the first delete Magento re-rendered and renumbered the
// Items, and the other 4 rows were skipped. These forms do the same after every delete.
function dynamicRowsForm(records: Array<[string, string]>, mode: 'rebuild' | 'reuse') {
  const dom = new JSDOM('<!doctype html><body>' + FORM + '<div id="items"></div></body>');
  const document: any = dom.window.document;
  const cells = (face: string, id: string, index: number) =>
    `<td><select name="options[sub_options_items][sub_options_items][${index}][parent]"><option selected>${face}</option></select>` +
    `<select name="options[sub_options_items][sub_options_items][${index}][name_option]"><option value="${id}" selected>T${id}</option></select></td>` +
    '<td><button type="button" class="action-delete">Delete</button></td>';
  const render = () => {
    const body = document.querySelector('#items tbody');
    if (mode === 'reuse' && body) {
      // The same row elements are rebound to the records that move up; the last one goes.
      const rows: any[] = Array.from(body.querySelectorAll('tr'));
      rows.slice(records.length).forEach(row => row.remove());
      records.forEach(([face, id], index) => { rows[index]!.innerHTML = cells(face, id, index); });
      return;
    }
    document.querySelector('#items')!.innerHTML = '<table><tbody>' +
      records.map(([face, id], index) => `<tr>${cells(face, id, index)}</tr>`).join('') + '</tbody></table>';
  };
  render();
  document.addEventListener('click', (event: any) => {
    const button = (event.target as Element).closest?.('button.action-delete');
    if (!button) return;
    const rows = Array.from(document.querySelectorAll('#items tr'));
    records.splice(rows.indexOf(button.closest('tr')!), 1);
    render();
  });
  return { dom, document, records };
}

async function onDocument(document: any, run: () => Promise<void>): Promise<void> {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { value: document, configurable: true });
  try { await run(); } finally {
    if (previous) Object.defineProperty(globalThis, 'document', previous); else Reflect.deleteProperty(globalThis, 'document');
  }
}

const removeRow = (magentoFace: string, catalogueId: string) => ({ face: magentoFace, magentoFace, technique: 'T' + catalogueId, catalogueId });
const pocketRows = (): Array<[string, string]> => [['Bolso Esquerdo', '90'], ['Bolso Esquerdo', '91'], ['Bolso Esquerdo', '111'],
  ['Bolso Direito', '88'], ['Bolso Direito', '89'], ['Bolso Direito', '111']];

for (const mode of ['rebuild', 'reuse'] as const) {
  test(`remove: 5 of 6 rows across 2 faces on a form that renumbers after each delete (${mode})`, async () => {
    const f = dynamicRowsForm(pocketRows(), mode);
    await onDocument(f.document, async () => {
      const report = await removePpItemRows([removeRow('Bolso Esquerdo', '91'), removeRow('Bolso Esquerdo', '111'),
        removeRow('Bolso Direito', '88'), removeRow('Bolso Direito', '89'), removeRow('Bolso Direito', '111')], '990');
      assert.deepEqual(report.results.map(result => result.outcome), ['removed', 'removed', 'removed', 'removed', 'removed'], report.reason);
      assert.match(report.reason, /^5 removed, 0 failed, 0 skipped\./);
      assert.deepEqual(f.records, [['Bolso Esquerdo', '90']]);
      assert.deepEqual(Array.from(f.document.querySelectorAll('#items select')).map((node: any) => node.name),
        ['options[sub_options_items][sub_options_items][0][parent]', 'options[sub_options_items][sub_options_items][0][name_option]']);
    });
    f.dom.window.close();
  });

  test(`remove: a row that no longer matches is skipped and no neighbour is deleted (${mode})`, async () => {
    const f = dynamicRowsForm(pocketRows(), mode);
    await onDocument(f.document, async () => {
      // The second 91 is gone after the first; Dir 90 was never there.
      const report = await removePpItemRows([removeRow('Bolso Esquerdo', '91'), removeRow('Bolso Esquerdo', '91'),
        removeRow('Bolso Direito', '90')], '990');
      assert.deepEqual(report.results.map(result => result.outcome), ['removed', 'skipped', 'skipped']);
      assert.equal(report.results[1]!.reason, 'That row is not in this form.');
      assert.deepEqual(f.records, [['Bolso Esquerdo', '90'], ['Bolso Esquerdo', '111'], ['Bolso Direito', '88'],
        ['Bolso Direito', '89'], ['Bolso Direito', '111']]);
    });
    f.dom.window.close();
  });
}

test('remove: two copies of one technique are removed one at a time, the third is kept', async () => {
  const f = dynamicRowsForm([['Face 1', '11'], ['Face 1', '11'], ['Face 1', '11'], ['Face 1', '1']], 'rebuild');
  await onDocument(f.document, async () => {
    const report = await removePpItemRows([removeRow('Face 1', '11'), removeRow('Face 1', '11')], '430');
    assert.deepEqual(report.results.map(result => result.outcome), ['removed', 'removed']);
    assert.deepEqual(f.records, [['Face 1', '11'], ['Face 1', '1']]);
  });
  f.dom.window.close();
});

// Counts the lane's 100 ms waits and runs `at` once, when the given one is scheduled.
function onWait(count: number, at: () => void): () => void {
  const original = globalThis.setTimeout; let seen = 0;
  globalThis.setTimeout = ((fn: (...args: any[]) => void, ms?: number, ...rest: any[]) => {
    if (ms === 100 && ++seen === count) at();
    return original(fn, ms, ...rest);
  }) as typeof setTimeout;
  return () => { globalThis.setTimeout = original; };
}

test('remove (list path): a row re-bound to a neighbour during the wait is found again; the neighbour stays', async () => {
  const dom = new JSDOM('<!doctype html><body>' + FORM + '<table><tbody></tbody></table></body>');
  const document: any = dom.window.document;
  const wanted = { name_option: '11' }, neighbour = { name_option: '1' }, posted = [wanted, neighbour];
  const show = (tr: any, record: { name_option: string }, index: number) => {
    tr.innerHTML = `<td><select name="options[sub_options_items][sub_options_items][${index}][parent]"><option selected>Face 1</option></select>` +
      `<select name="options[sub_options_items][sub_options_items][${index}][name_option]"><option value="${record.name_option}" selected>T</option></select></td>`;
    tr.__ko__7 = { get: (_target: Element, name: string) => name === 'ko_bindingContext'
      ? { $data: record, $parent: { $data: { elems: posted } } } : undefined };
  };
  const body = document.querySelector('tbody');
  const rows = [document.createElement('tr'), document.createElement('tr')];
  rows.forEach((tr: any) => body.appendChild(tr));
  show(rows[0], wanted, 0); show(rows[1], neighbour, 1);
  // Halfway through the wait for a delete control, the page swaps which record each row shows.
  const restore = onWait(4, () => { show(rows[0], neighbour, 0); show(rows[1], wanted, 1); });
  try {
    await onDocument(document, async () => {
      const report = await removePpItemRows([removeRow('Face 1', '11')], '430');
      assert.equal(report.results[0]!.outcome, 'removed', report.results[0]!.reason);
    });
  } finally { restore(); dom.window.close(); }
  assert.deepEqual(posted, [neighbour], 'the wanted record went, the neighbour stayed');
});

test('remove (control path): a late removal never lets the next press hit the second copy', async () => {
  const records: Array<[string, string]> = [['Face 1', '11'], ['Face 1', '11'], ['Face 1', '1']];
  const dom = new JSDOM('<!doctype html><body>' + FORM + '<table><tbody></tbody></table></body>');
  const document: any = dom.window.document;
  const body = document.querySelector('tbody');
  const render = () => {
    const rows: any[] = Array.from(body.querySelectorAll('tr'));
    rows.slice(records.length).forEach(row => row.remove());
    // A reused row keeps its cells and delete control; only the shown values change.
    records.forEach(([face, id], index) => {
      const selects = `<select name="options[sub_options_items][sub_options_items][${index}][parent]"><option selected>${face}</option></select>` +
        `<select name="options[sub_options_items][sub_options_items][${index}][name_option]"><option value="${id}" selected>T</option></select>`;
      const tr = rows[index];
      if (tr) { tr.firstElementChild.innerHTML = selects; return; }
      body.insertAdjacentHTML('beforeend', `<tr><td>${selects}</td><td class="cell"><button type="button" class="action-delete">Delete</button></td></tr>`);
    });
  };
  render();
  let presses = 0, restore = () => {};
  // The first press is slow: its removal lands just after the lane's last check. A later press deletes at once.
  document.addEventListener('click', (event: any) => {
    const tr = event.target.closest?.('tr');
    if (!tr || !event.target.closest('td.cell')) return;
    presses += 1;
    const at = Array.from(body.querySelectorAll('tr')).indexOf(tr);
    if (presses === 1) restore = onWait(8, () => { records.splice(at, 1); render(); });
    else { records.splice(at, 1); render(); }
  });
  try {
    await onDocument(document, async () => {
      const report = await removePpItemRows([removeRow('Face 1', '11')], '430');
      assert.equal(report.results[0]!.outcome, 'removed', report.results[0]!.reason);
    });
  } finally { restore(); dom.window.close(); }
  assert.equal(presses, 1, 'the reused row was not pressed again');
  assert.deepEqual(records, [['Face 1', '11'], ['Face 1', '1']]);
});

// Live Save 2 on 977 (2026-12-10): Add wrote Esq 112, Dir 90 and Dir 112; Esq 90 was kept with a blank
// Sort. The face names came back per store view as JSON, the check fell back to the whole list and
// read Dir 90 as the kept Esq 90: "90 was stored with Sort (blank), which does not follow Sort 0".
const pocketReadBack = (sorts: { esq90: string; esq112: string; dir90: string; dir112: string }, json = true) => ({
  locations: { state: 'available', rows: [
    { values: { key_id: 'key_2a6kn6', name: json ? '{"0":"Bolso Esquerdo","1":"Bolso Esquerdo","2":"Left pocket"}' : 'Bolso Esquerdo' } },
    { values: { key_id: 'key_0xywed', name: '{"0":"Bolso Direito","1":"Bolso Direito","2":"Right pocket"}' },
      translations: { name: { parsed: { 0: 'Bolso Direito', 1: 'Bolso Direito', 2: 'Right pocket' } } } },
  ] },
  items: { state: 'available', rows: [
    { values: { parent: 'key_2a6kn6', name_option: '90', sort: sorts.esq90 } },
    { values: { parent: 'key_2a6kn6', name_option: '112', sort: sorts.esq112 } },
    { values: { parent: 'key_0xywed', name_option: '90', sort: sorts.dir90 } },
    { values: { parent: 'key_0xywed', name_option: '112', sort: sorts.dir112 } },
  ] },
});
const addedPockets = [{ magentoFace: 'Bolso Esquerdo', catalogueId: '112' }, { magentoFace: 'Bolso Direito', catalogueId: '90' },
  { magentoFace: 'Bolso Direito', catalogueId: '112' }];

test('read-back: a kept row with a blank Sort the tool never wrote does not make a good save unknown', () => {
  const live = { esq90: '', esq112: '1', dir90: '1', dir112: '2' };
  assert.deepEqual(ppSaveVerification({ snapshot: pocketReadBack(live) }, addedPockets), { status: 'saved', detail: '' });
  assert.deepEqual(ppSaveVerification({ snapshot: pocketReadBack(live, false) }, addedPockets), { status: 'saved', detail: '' });
});

test('read-back: rows the tool wrote in the wrong order, or on a face it cannot find, stay unknown', () => {
  const swapped = ppSaveVerification({ snapshot: pocketReadBack({ esq90: '', esq112: '1', dir90: '2', dir112: '1' }) }, addedPockets);
  assert.equal(swapped.status, 'unknown');
  // Dir holds only the two written rows, so they must read back exactly 1 and 2 in plan order.
  assert.equal(swapped.detail, '90 was stored with Sort 2 instead of 1');
  // A written row with a blank Sort is still a failure: only untouched kept rows are left out of the check.
  const blank = ppSaveVerification({ snapshot: pocketReadBack({ esq90: '', esq112: '', dir90: '1', dir112: '2' }) }, addedPockets);
  assert.equal(blank.status, 'unknown');
  assert.match(blank.detail, /^112 was stored with Sort \(blank\)/);
  // A face the read-back does not name is never matched against another face's rows.
  const lost = ppSaveVerification({ snapshot: pocketReadBack({ esq90: '', esq112: '1', dir90: '1', dir112: '2' }) },
    [{ magentoFace: 'Bolso Interior', catalogueId: '90' }]);
  assert.equal(lost.status, 'unknown');
  assert.match(lost.detail, /face of 90 was not found in the read-back/);
});

// Reviewer S1 (2026-12-10): two faces that share a label in one store must never mix.
test('read-back: a plan face resolves to exactly one face, by its admin label first', () => {
  const shared = (aSorts: [string, string], bSorts: [string, string], bAdmin = 'Costas') => ({
    locations: { state: 'available', rows: [
      { values: { key_id: 'b', name: JSON.stringify({ 0: bAdmin, 5: 'Frente' }) } },
      { values: { key_id: 'a', name: '{"0":"Frente"}' } },
    ] },
    items: { state: 'available', rows: [
      { values: { parent: 'b', name_option: '11', sort: bSorts[0] } },
      { values: { parent: 'b', name_option: '12', sort: bSorts[1] } },
      { values: { parent: 'a', name_option: '11', sort: aSorts[0] } },
      { values: { parent: 'a', name_option: '12', sort: aSorts[1] } },
    ] },
  });
  const plan = [{ magentoFace: 'Frente', catalogueId: '11' }, { magentoFace: 'Frente', catalogueId: '12' }];
  // Face a is wrong, face b (listed first, "Frente" only in store 5) is right: still unknown.
  const wrong = ppSaveVerification({ snapshot: shared(['2', '1'], ['1', '2']) }, plan);
  assert.equal(wrong.status, 'unknown');
  assert.equal(wrong.detail, '11 was stored with Sort 2 instead of 1');
  // Face a right, b wrong: saved, because only a's admin label is Frente.
  assert.deepEqual(ppSaveVerification({ snapshot: shared(['1', '2'], ['2', '1']) }, plan), { status: 'saved', detail: '' });
  // Two faces whose admin label is Frente: never guessed.
  const twice = ppSaveVerification({ snapshot: shared(['1', '2'], ['1', '2'], 'Frente') }, plan);
  assert.equal(twice.status, 'unknown');
  assert.match(twice.detail, /matches 2 faces in the read-back/);
});

// Live r12 (PP49 -> PP1005, record 984): one flat grid of 60 records on 6 faces (REA: 4 faces x 7 rows with ids
// 71-74, 111, 168, 169; 2 faces x 16 rows with ids 75-82, 114, 115, 176-181; the same ids on up to 4 faces).
// 36 rows were planned out and the remove step left rows. Magento's delete (dynamic-rows deleteRecord) marks the
// record, drops it from the form's list at once (reinitRecordData), then reload()s: the whole grid is built again,
// in parts. As on the live form, the face select on screen does not carry the list's parent key (live r13: every
// proof that matched on that key waited its full time, about 3.8 s a row, and the 128 s limit was reached).
const PP_PROVIDER = 'toogas_attributesetcustomoptions_attributesetcustomoptions_form.attributesetcustomoptions_form_data_source';
function slowGridForm(records: Array<[string, string]>, chunk = 12, gap = 150, stuck = '') {
  const dom = new JSDOM('<!doctype html><body>' + FORM + '<div id="items"><table><tbody></tbody></table></div></body>');
  const document: any = dom.window.document;
  const body = document.querySelector('#items tbody');
  const faceNo = (face: string): number => [...new Set(records.map(([name]) => name))].indexOf(face);
  const cells = (face: string, id: string, index: number) =>
    `<td><select name="options[sub_options_items][sub_options_items][${index}][parent]"><option value="${faceNo(face) + 1}" selected>${face}</option></select>` +
    `<select name="options[sub_options_items][sub_options_items][${index}][name_option]"><option value="${id}" selected>T${id}</option></select></td>` +
    '<td><button type="button" class="action-delete">Delete</button></td>';
  let drawing = 0;
  // The grid is cleared, then drawn again a few rows at a time.
  const redraw = (): void => {
    const run = ++drawing;
    body.innerHTML = '';
    const step = (from: number): void => {
      if (run !== drawing) return;
      records.slice(from, from + chunk).forEach(([face, id], at) => body.insertAdjacentHTML('beforeend', `<tr>${cells(face, id, from + at)}</tr>`));
      if (from + chunk < records.length) setTimeout(() => step(from + chunk), gap);
    };
    step(0);
  };
  redraw();
  let presses = 0;
  document.addEventListener('click', (event: any) => {
    const button = (event.target as Element).closest?.('button.action-delete');
    if (!button) return;
    presses++;
    const at = Array.from(body.querySelectorAll('tr')).indexOf(button.closest('tr')!);
    if (records[at]!.join('|') === stuck) return;
    records.splice(at, 1);
    redraw();
  });
  // The form's list: record_id and the face's key_id as Magento keeps them; a deleted record is gone from it at once.
  const registry = { get: (name: string) => name === PP_PROVIDER ? { data: { options: { sub_options_items: {
    sub_options_items: records.map(([face, id], at) => ({ record_id: String(at), parent: 'key_' + face.replace(/\s+/g, '_'), name_option: id })) } } } } : undefined, filter: () => [] };
  return { dom, document, records, registry, presses: () => presses };
}
async function withRegistry(registry: unknown, run: () => Promise<void>): Promise<void> {
  const globals = globalThis as any, previous = globals.require;
  globals.require = registry ? (name: string) => name === 'uiRegistry' ? registry : undefined : undefined;
  try { await run(); } finally { globals.require = previous; }
}
const SMALL = ['71', '72', '73', '74', '111', '168', '169'], BIG = ['75', '76', '77', '78', '79', '80', '81', '82', '114', '115', '176', '177', '178', '179', '180', '181'];
const pp49 = (): Array<[string, string]> => ([['Peito Esquerdo', SMALL], ['Peito Direito', SMALL], ['Frente', BIG], ['Costas', BIG],
  ['Manga Esquerda', SMALL], ['Manga Direita', SMALL]] as Array<[string, string[]]>).flatMap(([face, ids]) => ids.map(id => [face, id] as [string, string]));
// The plan: 3 out of each small face, 12 out of each big one (36), face by face, as the Run's plan lists them.
const pp49Out = (_face: string, id: string): boolean => ['72', '111', '168'].includes(id) || (BIG.includes(id) && !['75', '76', '114', '115'].includes(id));

test('remove (PP49 size): 36 of 60 rows over 6 faces on one flat grid that redraws slowly after each delete are all removed', async () => {
  const f = slowGridForm(pp49());
  const plan = pp49().filter(([face, id]) => pp49Out(face, id)).map(([face, id]) => removeRow(face, id));
  assert.equal(plan.length, 36);
  let report: Awaited<ReturnType<typeof removePpItemRows>> | undefined;
  await onDocument(f.document, () => withRegistry(f.registry, async () => {
    report = await removePpItemRows(plan, '49');
    assert.match(report.reason, /^36 removed, 0 failed, 0 skipped\./, JSON.stringify(report.results.filter(result => result.outcome !== 'removed')));
  }));
  assert.deepEqual(f.records, pp49().filter(([face, id]) => !pp49Out(face, id)), 'exactly the 24 kept rows are left, in order');
  assert.equal(f.presses(), 36, 'one press per planned row');
  // Each removal is proven by the form's list at once, not after a full wait; each row carries its times.
  for (const result of report!.results) {
    assert.equal(result.proof, 'list', `${result.face} #${result.catalogueId} proven by the list`);
    assert.ok(result.proofMs! < 1_500 && result.settleMs! < 5_000, `${result.face} #${result.catalogueId}: settle ${result.settleMs} ms, proof ${result.proofMs} ms`);
  }
  // The grid is known drawn by its row count, not by the 1 s no-change fallback on every row (the r13 pattern).
  const settles = report!.results.map(result => result.settleMs!), mean = settles.reduce((sum, ms) => sum + ms, 0) / settles.length;
  assert.ok(mean < 950, `mean wait for the grid ${Math.round(mean)} ms`);
  f.dom.window.close();
});

test('remove (slow grid, no readable list): the grid is read only once its rows stop changing; nothing extra is deleted', async () => {
  const rows = (): Array<[string, string]> => pp49().slice(0, 30);
  const f = slowGridForm(rows(), 6, 30);
  const plan = rows().filter(([face, id]) => pp49Out(face, id)).map(([face, id]) => removeRow(face, id));
  await onDocument(f.document, () => withRegistry(null, async () => {
    const report = await removePpItemRows(plan, '49');
    assert.equal(report.results.filter(result => result.outcome === 'removed').length, plan.length, JSON.stringify(report.results.filter(result => result.outcome !== 'removed')));
  }));
  assert.deepEqual(f.records, rows().filter(([face, id]) => !pp49Out(face, id)));
  assert.equal(f.presses(), plan.length);
  f.dom.window.close();
});

test('remove (PP49 size): a row Magento keeps is reported with its face, catalogue id and grid row; the other rows are still removed', async () => {
  const f = slowGridForm(pp49(), 12, 150, 'Costas|178');
  const plan = pp49().filter(([face, id]) => pp49Out(face, id)).map(([face, id]) => removeRow(face, id));
  let report: Awaited<ReturnType<typeof removePpItemRows>> | undefined;
  await onDocument(f.document, () => withRegistry(f.registry, async () => { report = await removePpItemRows(plan, '49'); }));
  assert.match(report!.reason, /^35 removed, 1 failed, 0 skipped\./);
  const kept = report!.results.find(result => result.outcome !== 'removed')!;
  assert.deepEqual([kept.face, kept.catalogueId, kept.row], ['Costas', '178', f.records.findIndex(([face, id]) => face === 'Costas' && id === '178')]);
  assert.equal(f.records.length, 25, 'the 24 kept rows and the one Magento kept');
  f.dom.window.close();
});

test('remove (PP49 size): at its own time limit the page starts no further row and answers with the rows done so far', async () => {
  const f = slowGridForm(pp49());
  const plan = pp49().filter(([face, id]) => pp49Out(face, id)).map(([face, id]) => removeRow(face, id));
  let report: Awaited<ReturnType<typeof removePpItemRows>> | undefined;
  const began = Date.now();
  await onDocument(f.document, () => withRegistry(f.registry, async () => { report = await removePpItemRows(plan, '49', 4_000); }));
  assert.ok(Date.now() - began < 8_000, `answered soon after its limit (${Date.now() - began} ms)`);
  const done = report!.results.filter(result => result.outcome === 'removed'), left = report!.results.filter(result => result.outcome !== 'removed');
  assert.ok(done.length > 0 && left.length > 0, `${done.length} removed, ${left.length} left`);
  assert.equal(f.records.length, 60 - done.length, 'exactly the rows reported as removed are gone');
  assert.ok(left.every(result => /^Not tried: the time limit for removing rows was reached\./.test(result.reason)), JSON.stringify(left[0]));
  assert.ok(done.every(result => typeof result.row === 'number' && typeof result.settleMs === 'number' && typeof result.proofMs === 'number'));
  f.dom.window.close();
});

// Live r14: PP41 -> PP1007 (record 985) timed out. REA (read only on 985): the grid is drawn in list order, but
// its faces are interleaved: rows 0-8 Face 1 (75, 76, 77, 79, 80, 81, 113, 114, 115), rows 9-17 Face 2 (the same
// ids), rows 18-21 Face 1 #78, Face 1 #82, Face 2 #78, Face 2 #82. The plan keeps rows 0, 7, 9 and 16 (75 and 114
// on each face) and removes the other 18. `misdelete`: a grid whose delete takes the next record of the list instead.
type Pp41Record = { face: string; id: string };
const PP41 = (): Pp41Record[] => {
  const first = ['75', '76', '77', '79', '80', '81', '113', '114', '115'];
  return [...['Face 1', 'Face 2'].flatMap(face => first.map(id => ({ face, id }))),
    { face: 'Face 1', id: '78' }, { face: 'Face 1', id: '82' }, { face: 'Face 2', id: '78' }, { face: 'Face 2', id: '82' }];
};
function interleavedGridForm(records: Pp41Record[], misdelete = false, gap = 60) {
  const dom = new JSDOM('<!doctype html><body>' + FORM + '<div id="items"><table><tbody></tbody></table></div></body>');
  const document: any = dom.window.document, body = document.querySelector('#items tbody');
  let drawing = 0;
  const redraw = (): void => {
    const run = ++drawing;
    body.innerHTML = '';
    const step = (from: number): void => {
      if (run !== drawing) return;
      records.slice(from, from + 6).forEach((record, at) => body.insertAdjacentHTML('beforeend',
        `<tr><td><select name="options[sub_options_items][sub_options_items][${from + at}][parent]"><option value="${record.face.slice(-1)}" selected>${record.face}</option></select>` +
        `<select name="options[sub_options_items][sub_options_items][${from + at}][name_option]"><option value="${record.id}" selected>T${record.id}</option></select></td>` +
        '<td><button type="button" class="action-delete">Delete</button></td></tr>'));
      if (from + 6 < records.length) setTimeout(() => step(from + 6), gap);
    };
    step(0);
  };
  redraw();
  let presses = 0;
  document.addEventListener('click', (event: any) => {
    const button = (event.target as Element).closest?.('button.action-delete');
    if (!button) return;
    presses++;
    const index = Array.from(body.querySelectorAll('tr')).indexOf(button.closest('tr')!);
    records.splice(misdelete && index + 1 < records.length ? index + 1 : index, 1);
    redraw();
  });
  const registry = { get: (name: string) => name === PP_PROVIDER ? { data: { options: { sub_options_items: { sub_options_items:
    records.map((record, at) => ({ record_id: String(at), parent: 'key_' + record.face.slice(-1), name_option: record.id })) } } } } : undefined, filter: () => [] };
  return { dom, document, records, registry, presses: () => presses };
}
const pp41Kept = (record: Pp41Record): boolean => record.id === '75' || record.id === '114';
// The plan lists each face's removals in list order, Face 1 first (rows 1-6, 8, 18, 19, then Face 2).
const pp41Plan = () => ['Face 1', 'Face 2'].flatMap(face => PP41().filter(record => record.face === face && !pp41Kept(record))).map(record => removeRow(record.face, record.id));

test('remove (PP41 layout): 18 of 22 rows on a grid whose faces are interleaved are all removed and proven by the list', async () => {
  const f = interleavedGridForm(PP41());
  const plan = pp41Plan();
  assert.equal(plan.length, 18);
  let report: Awaited<ReturnType<typeof removePpItemRows>> | undefined;
  await onDocument(f.document, () => withRegistry(f.registry, async () => { report = await removePpItemRows(plan, '41', 60_000); }));
  assert.match(report!.reason, /^18 removed, 0 failed, 0 skipped\./, JSON.stringify(report!.results.filter(result => result.outcome !== 'removed')));
  assert.deepEqual(f.records, PP41().filter(pp41Kept), 'exactly rows 0, 7, 9 and 16 are left');
  assert.equal(f.presses(), 18, 'one press per planned row');
  assert.ok(report!.results.every(result => result.proof === 'list' && result.proofMs! < 1_500), JSON.stringify(report!.results.map(result => [result.proof, result.proofMs])));
  // The trailing interleaved rows (Face 1 #78, #82, first at rows 18-19) are found where they are, after Face 2's
  // 9 rows still above them: Face 1 keeps rows 0-1, Face 2 fills rows 2-10, so both are at row 11 in turn.
  assert.deepEqual(report!.results.filter(result => result.face === 'Face 1').map(result => result.row), [1, 1, 1, 1, 1, 1, 2, 11, 11]);
  f.dom.window.close();
});

test('remove (PP41 layout): a delete that takes a different record from the list stops the removal at once; nothing else is pressed', async () => {
  const f = interleavedGridForm(PP41(), true);
  let report: Awaited<ReturnType<typeof removePpItemRows>> | undefined;
  await onDocument(f.document, () => withRegistry(f.registry, async () => { report = await removePpItemRows(pp41Plan(), '41', 60_000); }));
  assert.match(report!.results[0]!.reason, /took a different record out of the form than the row pressed/, report!.results[0]!.reason);
  assert.equal(f.presses(), 1, 'the first press removed Face 1 #77, not #76: nothing is pressed after it');
  assert.equal(f.records.length, 21);
  assert.ok(report!.results.slice(1).every(result => /^Not tried: an earlier press removed a different record\./.test(result.reason)));
  f.dom.window.close();
});

test('remove: told to stop by the background (its wait ran out), the page presses nothing more and answers with its rows so far', async () => {
  const f = interleavedGridForm(PP41(), false, 150);
  const plan = pp41Plan();
  let report: Awaited<ReturnType<typeof removePpItemRows>> | undefined, read: ReturnType<typeof readPpRemoveProgress> | undefined;
  await onDocument(f.document, () => withRegistry(f.registry, async () => {
    const running = removePpItemRows(plan, '41', 60_000);
    await new Promise(resolve => setTimeout(resolve, 2_500));
    read = readPpRemoveProgress();
    const pressed = f.presses();
    report = await running;
    assert.ok(f.presses() <= pressed + 1, 'at most the press already under way');
  }));
  assert.ok(read && read.results.length === 18 && read.results.some(result => result.outcome === 'removed'), 'the rows so far were read');
  const left = report!.results.filter(result => result.outcome !== 'removed');
  assert.ok(left.length > 0 && left.every(result => /^Not tried: the time limit for removing rows was reached\./.test(result.reason)));
  assert.equal(f.records.length, 22 - report!.results.filter(result => result.outcome === 'removed').length);
  f.dom.window.close();
});

test('remove: in a tab whose timers run about once a second (a background tab), every wait is measured on the clock and the limit holds', async () => {
  const globals = globalThis as any, original = globals.setTimeout;
  const f = slowGridForm(pp49().slice(0, 10), 12, 20, 'Peito Esquerdo|72');
  let report: Awaited<ReturnType<typeof removePpItemRows>> | undefined;
  const began = Date.now();
  globals.setTimeout = (fn: () => void, ms?: number) => original(fn, Math.max(ms ?? 0, 1_000));
  try {
    await onDocument(f.document, () => withRegistry(f.registry, async () => {
      report = await removePpItemRows([removeRow('Peito Esquerdo', '72'), removeRow('Peito Esquerdo', '73')], '49', 6_000);
    }));
  } finally { globals.setTimeout = original; }
  assert.ok(Date.now() - began < 16_000, `answered ${Date.now() - began} ms after it started, limit 6 s`);
  assert.equal(report!.results[0]!.outcome, 'failed', 'the row Magento keeps is not claimed');
  // The page reports how late its timers ran, for the run log.
  assert.ok(report!.timers!.late > 0 && report!.timers!.maxLateMs > 500, JSON.stringify(report!.timers));
  f.dom.window.close();
});

test('add: in a tab whose timers run about once a second, the wait for a new row is measured on the clock (3 s), not in turns', async () => {
  const globals = globalThis as any, original = globals.setTimeout;
  await withDoubledPage(async dom => {
    // Magento's Add Item does nothing here: the lane waits for a row that never comes.
    const add = dom.window.document.querySelector('#add')!;
    add.replaceWith(add.cloneNode(true));
    const began = Date.now();
    globals.setTimeout = (fn: () => void, ms?: number) => original(fn, Math.max(ms ?? 0, 1_000));
    let report: Awaited<ReturnType<typeof applyPpPlanRows>>;
    try { report = await applyPpPlanRows([{ face: '1 Face', magentoFace: 'Face 1', technique: 'Laser CO2 250', catalogueId: '19' }]); }
    finally { globals.setTimeout = original; }
    assert.equal(report.results[0]!.outcome, 'failed');
    assert.ok(Date.now() - began < 12_000, `answered after ${Date.now() - began} ms (30 turns would be about 30 s)`);
  });
});

// Live r15 (15 Dec): PP42 removes "Laser Metal Ate 360", the row whose name is blank (name "", name_option "1").
// It is found and proven by its face and catalogue id; the name is never used.
function pp42GridForm(names: [string, string] = ['', '11']) {
  const dom = new JSDOM('<!doctype html><body>' + FORM + '<div id="items"><table><tbody></tbody></table></div></body>');
  const document: any = dom.window.document;
  const body = document.querySelector('#items tbody');
  const records: Array<{ record_id: string; parent: string; name: string; name_option: string; initialize?: string }> = [
    { record_id: '0', parent: 'key_f1', name: names[0], name_option: '1', initialize: 'true' },
    { record_id: '1', parent: 'key_f1', name: names[1], name_option: '11' }];
  const render = (): void => {
    body.innerHTML = records.map((record, index) => '<tr><td>' +
      `<select name="options[sub_options_items][sub_options_items][${index}][parent]"><option value="1" selected>Face 1</option></select>` +
      `<input name="options[sub_options_items][sub_options_items][${index}][name]" value="${record.name}">` +
      `<select name="options[sub_options_items][sub_options_items][${index}][name_option]"><option value="${record.name_option}" selected>T${record.name_option}</option></select></td>` +
      '<td><button type="button" class="action-delete">Delete</button></td></tr>').join('');
  };
  render();
  document.addEventListener('click', (event: any) => {
    const button = (event.target as Element).closest?.('button.action-delete');
    if (!button) return;
    records.splice(Array.from(body.querySelectorAll('tr')).indexOf(button.closest('tr')!), 1);
    setTimeout(render, 40);
  });
  const registry = { get: (name: string) => name === PP_PROVIDER ? { data: { options: { sub_options_items: { sub_options_items: records } } } } : undefined, filter: () => [] };
  return { dom, document, records, registry };
}
test('remove (PP42): the row with a blank name is found and removed by its catalogue id; the other row stays', async () => {
  const f = pp42GridForm();
  let report: Awaited<ReturnType<typeof removePpItemRows>> | undefined;
  await onDocument(f.document, () => withRegistry(f.registry, async () => { report = await removePpItemRows([removeRow('Face 1', '1')], '42'); }));
  assert.deepEqual([report!.results[0]!.outcome, report!.results[0]!.proof, report!.results[0]!.row], ['removed', 'list', 0], report!.results[0]!.reason);
  assert.deepEqual(f.records.map(record => [record.name, record.name_option]), [['11', '11']]);
  f.dom.window.close();
});
test('remove (PP42): a plan row with no catalogue id is refused, never guessed from the name', async () => {
  const f = pp42GridForm();
  let report: Awaited<ReturnType<typeof removePpItemRows>> | undefined;
  await onDocument(f.document, () => withRegistry(f.registry, async () => { report = await removePpItemRows([removeRow('Face 1', '')], '42'); }));
  assert.deepEqual([report!.results[0]!.outcome, report!.results[0]!.reason], ['skipped', 'No exact Magento face and catalogue id in the request.']);
  assert.equal(f.records.length, 2, 'nothing removed');
  f.dom.window.close();
});

// Live r17 (15 Dec): PP63 -> PP1015 (record 993) removed 2 rows (one per face) in 1.0 s, then failed to add
// "Laser CO2 (Madeira) - Ate 7 cm2" on Face 1 and Face 2. The first add of any Run. Magento's delete redraws the
// whole grid a few rows at a time; Add Item appends one record; the form's list changes at once.
type Pp63Record = { face: string; id: string; name: string; sort: string };
const PP63_IDS = ['1', '11', '19', '25', '31', '40', '45', '60', '120'];
const PP63 = (): Pp63Record[] => ['Face 1', 'Face 2'].flatMap(face => PP63_IDS.map((id, at) => ({ face, id, name: id, sort: String(at + 1) })));
function pp63GridForm(records: Pp63Record[], chunk = 4, gap = 150, onAdd: 'one' | 'redraw' | 'two' | 'rebind' = 'one',
  extra: { faces?: boolean; firstDraw?: number } = {}) {
  // faces: a Faces grid with rows and an "Add Item" button of its own (assumed: Magento's dynamic-rows draws each grid's own button).
  const faces = extra.faces ? '<table id="faces"><tbody><tr><td><input name="options[sub_options][sub_options][0][name]" value="Face 1">' +
    '<input name="options[sub_options][sub_options][1][name]" value="Face 2"></td></tr></tbody>' +
    '<tfoot><tr><td><button type="button" id="add-face">Add Item</button></td></tr></tfoot></table>' : '';
  const dom = new JSDOM('<!doctype html><body>' + FORM + '<ul class="admin__page-nav-items"><li><a href="#options">Options</a></li></ul>' + faces +
    '<div id="items"><table><tbody></tbody><tfoot><tr><td><button type="button" id="add">Add Item</button></td></tr></tfoot></table></div></body>');
  const document: any = dom.window.document;
  const body = document.querySelector('#items tbody');
  const keyOf = (face: string): string => face === 'Face 1' ? 'key_f1' : face === 'Face 2' ? 'key_f2' : '';
  const ids = [...PP63_IDS, '77'];
  const html = (record: Pp63Record, index: number): string => {
    const name = (part: string) => `options[sub_options_items][sub_options_items][${index}][${part}]`;
    return `<tr><td><select name="${name('parent')}"><option value=""></option>` +
      ['Face 1', 'Face 2'].map(face => `<option value="${keyOf(face)}"${record.face === face ? ' selected' : ''}>${face}</option>`).join('') + '</select>' +
      `<select name="${name('name_option')}"><option value=""></option>` + ids.map(id => `<option value="${id}"${record.id === id ? ' selected' : ''}>T${id}</option>`).join('') + '</select>' +
      `<input name="${name('name')}" value="${record.name}"><input name="${name('sort')}" value="${record.sort}"></td>` +
      '<td><button type="button" class="action-delete">Delete</button></td></tr>';
  };
  let drawing = 0, busy = false, rebound = false;
  const redraw = (): void => {
    const run = ++drawing;
    busy = true; body.innerHTML = '';
    const step = (from: number): void => {
      if (run !== drawing) return;
      records.slice(from, from + chunk).forEach((record, at) => body.insertAdjacentHTML('beforeend', html(record, from + at)));
      if (from + chunk < records.length) setTimeout(() => step(from + chunk), gap); else busy = false;
    };
    step(0);
  };
  // firstDraw: the form already lists the rows, but the grid stays empty this long (a lazy first draw).
  if (extra.firstDraw) setTimeout(redraw, extra.firstDraw); else redraw();
  const edited: string[] = [];
  let faceAdds = 0;
  dom.window.document.addEventListener('click', (event: any) => { if ((event.target as Element).closest?.('#add-face')) faceAdds += 1; });
  document.addEventListener('click', (event: any) => {
    if ((event.target as Element).closest?.('#add')) {
      // Magento adds one record and draws only its row; a redraw still going draws it in turn.
      // 'redraw': the press draws the whole grid again (new elements for every row); 'two': it adds two records.
      records.push({ face: '', id: '', name: '', sort: '' });
      if (onAdd === 'two') records.push({ face: '', id: '', name: '', sort: '' });
      if (onAdd === 'two' || onAdd === 'redraw') { redraw(); return; }
      if (!busy) body.insertAdjacentHTML('beforeend', html(records[records.length - 1]!, records.length - 1));
      // 'rebind' (first press only): 250 ms later Knockout gives the new row's element to its neighbour (index - 1),
      // whose own element goes away, so the new record's index is no longer on screen.
      if (onAdd === 'rebind' && !rebound) {
        rebound = true;
        const index = records.length - 1;
        setTimeout(() => {
          const rows = Array.from(body.querySelectorAll('tr')) as any[];
          const mine = rows.find(tr => tr.querySelector(`select[name*="[${index}]["]`));
          rows.find(tr => tr.querySelector(`select[name*="[${index - 1}]["]`))?.remove();
          for (const named of mine?.querySelectorAll('[name]') ?? []) named.setAttribute('name', named.getAttribute('name').replace(`[${index}]`, `[${index - 1}]`));
        }, 250);
      }
      return;
    }
    const button = (event.target as Element).closest?.('button.action-delete');
    if (!button) return;
    records.splice(Array.from(body.querySelectorAll('tr')).indexOf(button.closest('tr')!), 1);
    redraw();
  });
  // A field changed on screen changes its record, as Knockout does.
  const write = (event: any): void => {
    const match = /\[sub_options_items\]\[(\d+)\]\[(\w+)\]$/.exec(String(event.target?.name ?? ''));
    const record = match ? records[Number(match[1])] : undefined;
    if (!match || !record) return;
    const part = match[2]!, value = String(event.target.value);
    if (part === 'parent') record.face = value === 'key_f1' ? 'Face 1' : value === 'key_f2' ? 'Face 2' : '';
    else if (part === 'name_option') record.id = value;
    else if (part === 'name') record.name = value;
    else if (part === 'sort') record.sort = value;
    edited.push(`${match[1]}.${part}`);
  };
  document.addEventListener('change', write); document.addEventListener('input', write);
  const registry = { get: (name: string) => name === PP_PROVIDER ? { data: { options: { sub_options_items: {
    sub_options_items: records.map((record, at) => ({ record_id: String(at), parent: keyOf(record.face), name_option: record.id })) } } } } : undefined, filter: () => [] };
  return { dom, document, records, registry, edited, faceAdds: () => faceAdds };
}
/** The page's own Event class, as the add lane fires change events with it. */
async function withEvent(dom: any, run: () => Promise<void>): Promise<void> {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'Event');
  Object.defineProperty(globalThis, 'Event', { value: dom.window.Event, configurable: true });
  try { await run(); } finally { if (previous) Object.defineProperty(globalThis, 'Event', previous); else Reflect.deleteProperty(globalThis, 'Event'); }
}
const pp63Add = (face: string) => ({ face, magentoFace: face, technique: 'Laser CO2 (Madeira) - Ate 7 cm2', catalogueId: '77' });

test('add (PP63 shape): right after 2 removals on 2 faces, both rows are added to their own faces and no other row changes', async () => {
  const f = pp63GridForm(PP63());
  let removed: Awaited<ReturnType<typeof removePpItemRows>> | undefined, added: Awaited<ReturnType<typeof applyPpPlanRows>> | undefined;
  await onDocument(f.document, () => withEvent(f.dom, () => withRegistry(f.registry, async () => {
    // Drawn once before the Run touches it.
    await new Promise(resolve => setTimeout(resolve, 1_000));
    removed = await removePpItemRows([removeRow('Face 1', '120'), removeRow('Face 2', '120')], '63');
    added = await applyPpPlanRows([pp63Add('Face 1'), pp63Add('Face 2')], '63');
  })));
  assert.match(removed!.reason, /^2 removed/);
  assert.deepEqual(added!.results.map(result => [result.outcome, result.reason]).filter(([outcome]) => outcome !== 'added'), [], added!.reason);
  const kept = PP63().filter(record => record.id !== '120');
  assert.deepEqual(f.records.slice(0, kept.length), kept, 'every kept row is as it was');
  assert.deepEqual(f.records.slice(kept.length).map(record => [record.face, record.id]).sort(), [['Face 1', '77'], ['Face 2', '77']]);
  f.dom.window.close();
});

async function pp63Run(f: ReturnType<typeof pp63GridForm>, adds: ReturnType<typeof pp63Add>[]) {
  let added: Awaited<ReturnType<typeof applyPpPlanRows>> | undefined;
  await onDocument(f.document, () => withEvent(f.dom, () => withRegistry(f.registry, async () => {
    await new Promise(resolve => setTimeout(resolve, 1_000));
    added = await applyPpPlanRows(adds, '63');
  })));
  return added!;
}
test('add: a press that draws the whole grid again still edits only the new row (found by its new index, not as the first new element)', async () => {
  const f = pp63GridForm(PP63(), 4, 60, 'redraw');
  const added = await pp63Run(f, [pp63Add('Face 1'), pp63Add('Face 2')]);
  assert.deepEqual(added.results.map(result => result.outcome), ['added', 'added'], JSON.stringify(added.results.map(result => result.reason)));
  assert.deepEqual(f.records.slice(0, 18), PP63(), 'every existing row is as it was');
  assert.deepEqual(f.records.slice(18).map(record => [record.face, record.id]).sort(), [['Face 1', '77'], ['Face 2', '77']]);
  f.dom.window.close();
});
test('add: a press that makes two rows stops the lane; neither new row nor any other row is edited', async () => {
  const f = pp63GridForm(PP63(), 4, 60, 'two');
  const added = await pp63Run(f, [pp63Add('Face 1'), pp63Add('Face 2')]);
  assert.equal(added.results[0]!.outcome, 'failed');
  assert.match(added.results[0]!.reason, /^Add Item made 2 new rows instead of one/);
  assert.equal(added.results[1]!.reason, 'Stopped after Add Item made more than one row.');
  assert.deepEqual(f.records.slice(0, 18), PP63(), 'every existing row is as it was');
  assert.deepEqual(f.records.slice(18).map(record => [record.face, record.id]), [['', ''], ['', '']], 'the new rows are left empty');
  f.dom.window.close();
});

// Reviewer R1 (r17): without a readable form list, a pause inside a redraw must not count as a drawn grid.
test('add: with no readable form list, a redraw that pauses 450 ms between rows is waited out; only the new rows are edited', async () => {
  const f = pp63GridForm(PP63(), 1, 450);
  let added: Awaited<ReturnType<typeof applyPpPlanRows>> | undefined;
  // The grid is still being drawn one row at a time when the lane starts, and uiRegistry cannot be read.
  await onDocument(f.document, () => withEvent(f.dom, () => withRegistry(null, async () => {
    added = await applyPpPlanRows([pp63Add('Face 1'), pp63Add('Face 2')], '63');
  })));
  assert.deepEqual(added!.results.map(result => result.outcome), ['added', 'added'], JSON.stringify(added!.results.map(result => result.reason)));
  assert.deepEqual(f.records.slice(0, 18), PP63(), 'every existing row is as it was');
  assert.deepEqual(f.records.slice(18).map(record => [record.face, record.id]).sort(), [['Face 1', '77'], ['Face 2', '77']]);
  f.dom.window.close();
});
// Reviewer R2 (r17): an element seen before is written only while it still carries the new row's index.
test('add: when Knockout gives the new row\'s element to its neighbour, nothing is written into the neighbour; that row is refused', async () => {
  const f = pp63GridForm(PP63(), 4, 60, 'rebind');
  const added = await pp63Run(f, [pp63Add('Face 1')]);
  assert.equal(added.results[0]!.outcome, 'failed');
  assert.equal(added.results[0]!.reason, 'The new row could not be found again by its index, so nothing more was written to it; delete it before saving.');
  assert.deepEqual(f.records.slice(0, 18), PP63(), 'the neighbour and every other existing row are as they were');
  f.dom.window.close();
});

// Live r18 (15 Dec): PP63 holds only 2 item rows (catalogue 9, one per face). The Run removes both and adds 2, so the
// grid is empty in between, and the lane found the grid only by an existing row: "The Options tab never showed the
// Items table." Assumed markup: Magento's dynamic-rows keeps its table and its own Add Item button with no rows.
const PP63_REAL = (): Pp63Record[] => [{ face: 'Face 1', id: '120', name: '120', sort: '1' }, { face: 'Face 2', id: '120', name: '120', sort: '1' }];
test('add (real PP63 shape): both rows removed, the grid is empty, then both rows are added; the Faces grid is never touched', async () => {
  const f = pp63GridForm(PP63_REAL(), 4, 150, 'one', { faces: true });
  let removed: Awaited<ReturnType<typeof removePpItemRows>> | undefined, added: Awaited<ReturnType<typeof applyPpPlanRows>> | undefined;
  await onDocument(f.document, () => withEvent(f.dom, () => withRegistry(f.registry, async () => {
    await new Promise(resolve => setTimeout(resolve, 500));
    removed = await removePpItemRows([removeRow('Face 1', '120'), removeRow('Face 2', '120')], '63');
    added = await applyPpPlanRows([pp63Add('Face 1'), pp63Add('Face 2')], '63');
  })));
  assert.deepEqual(removed!.results.map(result => result.outcome), ['removed', 'removed']);
  assert.deepEqual(added!.results.map(result => result.outcome), ['added', 'added'], JSON.stringify(added!.results.map(result => result.reason)));
  assert.deepEqual(f.records.map(record => [record.face, record.id]).sort(), [['Face 1', '77'], ['Face 2', '77']]);
  assert.equal(f.faceAdds(), 0, 'the Faces grid\'s own Add Item is never pressed');
  f.dom.window.close();
});
test('add: an empty grid is not used when the form\'s list cannot be read; nothing is pressed', async () => {
  const f = pp63GridForm([], 4, 60, 'one', { faces: true });
  let added: Awaited<ReturnType<typeof applyPpPlanRows>> | undefined;
  await onDocument(f.document, () => withEvent(f.dom, () => withRegistry(null, async () => {
    added = await applyPpPlanRows([pp63Add('Face 1')], '63');
  })));
  assert.deepEqual([added!.results[0]!.outcome, added!.results[0]!.reason], ['failed', 'The Options tab never showed the Items table.']);
  assert.deepEqual([f.records.length, f.faceAdds()], [0, 0]);
  f.dom.window.close();
});
test('add: rows the form lists but has not drawn yet are not taken for an empty grid', async () => {
  // The first press would draw every row at once; taken for empty, the lane would see 3 new rows and stop.
  // 6 s: later than the lane's two waits for a quiet grid (about 1 s each), so a wrong lane presses on the empty grid.
  const f = pp63GridForm([{ face: 'Face 1', id: '1', name: '1', sort: '1' }, { face: 'Face 2', id: '1', name: '1', sort: '1' }], 4, 60, 'redraw', { firstDraw: 6_000 });
  const added = await pp63Run(f, [pp63Add('Face 1')]);
  assert.deepEqual(added.results.map(result => [result.outcome, result.reason.slice(0, 29)]), [['added', 'Added to the form, not saved.']]);
  assert.deepEqual(f.records.map(record => [record.face, record.id]), [['Face 1', '1'], ['Face 2', '1'], ['Face 1', '77']]);
  f.dom.window.close();
});
