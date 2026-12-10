// Copy PP to a new code: the page steps. Each one drives Magento's own links, buttons and form
// components the way the operator would; none builds a request of its own except the read-only
// list GET the PP list read already makes.
//
// Injected with `chrome.scripting.executeScript`, which serialises each function alone: no
// imports, no module constants, nothing outside the body.

export interface PpCopyPageStep { ok: boolean; reason: string }

/**
 * From any admin page: open Stores > Attribute Set through the admin menu's own link. On the
 * Attribute Set grid: press its native Add Attribute Set button (no URL on it, so it is clicked),
 * once the page's scripts are ready. Selected by data-ui-id: Magento's button ids change on every
 * load (REA 2026-12-09). Runs in the MAIN world.
 */
export async function goPpSetAdd(args: { readyWait: number }): Promise<PpCopyPageStep> {
  // A late navigation from an earlier press already reached the form: never press or leave it.
  if (location.pathname.indexOf('/catalog/product_set/add/') !== -1) return { ok: true, reason: 'add' };
  // Magento's buttons call its global setLocation, defined only after the page's scripts ran
  // (about 0.3 s after load, far later in a hidden tab, REA 2026-12-09). A click before that throws
  // inside the page and does nothing, so wait for it first. MAIN world: the isolated world cannot see it.
  const deadline = Date.now() + args.readyWait;
  while (!(document.readyState === 'complete' && typeof (window as unknown as { setLocation?: unknown }).setLocation === 'function')) {
    if (Date.now() > deadline) return { ok: false, reason: `The Magento page's scripts did not load within ${Math.round(args.readyWait / 1000)} seconds, so nothing was clicked. Nothing was created.` };
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  const inModal = (node: Element): boolean => !!node.closest('.modal-popup, .modal-slide, .admin__modal');
  if (/\/catalog\/product_set\/(?:index\/|key\/|$)/.test(location.pathname)) {
    const add = Array.from(document.querySelectorAll<HTMLButtonElement>('button[data-ui-id="page-actions-toolbar-addbutton"]')).find(node => !inModal(node));
    if (!add || add.disabled) return { ok: false, reason: 'The Add Attribute Set button was not found. Nothing was created.' };
    add.click();
    return { ok: true, reason: 'add' };
  }
  for (const link of Array.from(document.querySelectorAll<HTMLAnchorElement>('[data-ui-id="menu-magento-catalog-catalog-attributes-sets"] a[href*="/catalog/product_set/index/"]'))) {
    let url: URL;
    try { url = new URL(link.href, location.href); } catch { continue; }
    if (url.origin !== location.origin || !/\/catalog\/product_set\/index\//.test(url.pathname)) continue;
    location.assign(url.href);
    return { ok: true, reason: 'menu' };
  }
  return { ok: false, reason: 'The Magento menu link to Attribute Set was not found. Nothing was created.' };
}

/**
 * The New Attribute Set form: refuse when a set for the new code already exists or the base set is
 * not the confirmed one, then fill Name and Based On and press Magento's own Save.
 */
export async function fillPpSetForm(args: { setName: string; baseSetId: string; baseSetName: string; targetCode: string; sourceCode?: string; readyWait: number }): Promise<PpCopyPageStep> {
  const named = (value: unknown): boolean => {
    for (const hit of String(value ?? '').matchAll(/(?<![a-z])PP\s*[-_#.]?\s*0*(\d+)/gi)) if (hit[1] === '429' || hit[1] === '601') return true;
    return false;
  };
  if (named(args.setName) || named('PP' + args.targetCode)) return { ok: false, reason: 'Refused: the new set names PP429 or PP601. Nothing was created.' };
  if (location.pathname.indexOf('/catalog/product_set/add/') === -1) return { ok: false, reason: 'The helper tab is not on the New Attribute Set form. Nothing was created.' };
  // Magento's buttons call its global setLocation, defined only after the page's scripts ran
  // (about 0.3 s after load, far later in a hidden tab, REA 2026-12-09). A click before that throws
  // inside the page and does nothing, so wait for it first. MAIN world: the isolated world cannot see it.
  const deadline = Date.now() + args.readyWait;
  while (!(document.readyState === 'complete' && typeof (window as unknown as { setLocation?: unknown }).setLocation === 'function')) {
    if (Date.now() > deadline) return { ok: false, reason: `The Magento page's scripts did not load within ${Math.round(args.readyWait / 1000)} seconds, so nothing was clicked. Nothing was created.` };
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  const form = document.querySelector<HTMLFormElement>('form#set-prop-form');
  const name = form?.querySelector<HTMLInputElement>('input[name="attribute_set_name"]') ?? null;
  const base = form?.querySelector<HTMLSelectElement>('select[name="skeleton_set"]') ?? null;
  if (!name || !base) return { ok: false, reason: 'The New Attribute Set form has no Name or Based On field. Nothing was created.' };
  const plain = (value: unknown): string => String(value ?? '').replace(/\s+/g, ' ').trim();
  const taken = new RegExp('^AS>PP0*' + String(Number(args.targetCode)) + '(?!\\d)');
  const options = Array.from(base.options);
  const clash = options.find(option => taken.test(plain(option.textContent)));
  if (clash) return { ok: false, reason: `An attribute set for PP${args.targetCode} already exists (${plain(clash.textContent).slice(0, 80)}). Nothing was created.` };
  // A set named for an earlier copy of the same PP ("... (PP558)") means a copy already ran or stopped: never a second one.
  const earlier = args.sourceCode ? options.find(option => {
    const hit = / \(PP(\d{1,4})\)$/.exec(plain(option.textContent));
    return !!hit && Number(hit[1]) === Number(args.sourceCode);
  }) : undefined;
  if (earlier) return { ok: false, reason: `A set from an earlier copy of PP${args.sourceCode} already exists (${plain(earlier.textContent).slice(0, 120)}). Finish or delete that copy first. Nothing was created.` };
  const wanted = options.find(option => option.value === args.baseSetId);
  if (!wanted) return { ok: false, reason: `Based On has no set ${args.baseSetId}. Nothing was created.` };
  if (plain(wanted.textContent) !== plain(args.baseSetName)) return { ok: false, reason: `Based On set ${args.baseSetId} is not named as confirmed. Nothing was created.` };
  name.value = args.setName;
  name.dispatchEvent(new Event('input', { bubbles: true }));
  name.dispatchEvent(new Event('change', { bubbles: true }));
  base.value = args.baseSetId;
  base.dispatchEvent(new Event('change', { bubbles: true }));
  if (name.value !== args.setName || base.value !== args.baseSetId) return { ok: false, reason: 'Name or Based On did not keep its value. Nothing was created.' };
  // Based On is preselected to Default (4): it must now read the confirmed source set.
  if (base.options[base.selectedIndex]?.value !== args.baseSetId) return { ok: false, reason: 'Based On did not switch to the source set. Nothing was created.' };
  const button = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-ui-id="page-actions-toolbar-save-button"]'))
    .find(node => !node.closest('.modal-popup, .modal-slide, .admin__modal'));
  if (!button || button.disabled) return { ok: false, reason: 'Magento Save was not found on the New Attribute Set form. Nothing was created.' };
  // Save is wired by Magento's widgets (data-mage-init, removed once applied) or an onclick
  // property; a press before that does nothing. shortcut: the live wiring was not captured, so a
  // handler bound only by delegation would be refused here (safe, before any write).
  const jq = (window as unknown as { jQuery?: { _data?: (node: Element, key: string) => Record<string, unknown> | undefined } }).jQuery;
  const wired = (): boolean => !button.hasAttribute('data-mage-init') && !form!.hasAttribute('data-mage-init')
    && (typeof button.onclick === 'function' || !!jq?._data?.(button, 'events')?.click);
  while (!wired()) {
    if (Date.now() > deadline) return { ok: false, reason: `Magento Save on the New Attribute Set form was not ready within ${Math.round(args.readyWait / 1000)} seconds, so it was not pressed. Nothing was created.` };
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  button.click();
  return { ok: true, reason: '' };
}

/**
 * On the Options Grid: find one record through the grid's own list endpoint (GET, same origin, as the
 * PP list read does) and follow that row's own Duplicate or Edit link. The link carries a session
 * key; it is used here and never returned. A protected record or a label that is not the confirmed
 * one is refused before anything is followed.
 */
export async function followPpListAction(args: { action: 'duplicate' | 'edit'; entityId: string; label: string; pageSize: number; maxPages: number }): Promise<PpCopyPageStep> {
  const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
  if (args.entityId === '429' || args.entityId === '601' || /^AS>PP0*(?:429|601)(?!\d)/.test(args.label)) return { ok: false, reason: 'Refused: PP429 and PP601 are never copied.' };
  try {
    const renderIn = (root: ParentNode): URL | null => {
      for (const node of Array.from(root.querySelectorAll('script[type="text/x-magento-init"]'))) {
        for (const hit of (node.textContent || '').matchAll(/"update_url"\s*:\s*"((?:[^"\\]|\\.)*)"/g)) {
          let url: URL;
          try { url = new URL(JSON.parse('"' + hit[1] + '"'), location.href); } catch { continue; }
          if (url.origin === location.origin && /\/mui\/index\/render\/key\/[A-Za-z0-9]+\/?$/.test(url.pathname)) return url;
        }
      }
      return null;
    };
    let render = renderIn(document);
    if (!render && location.pathname.indexOf('/toogas_attributesetcustomoptions/attributesetcustomoptions/index/') !== -1) {
      const page = await fetch(location.href, { method: 'GET', credentials: 'same-origin', redirect: 'manual', cache: 'no-store', headers: { Accept: 'text/html' } }).catch(() => null);
      if (page && page.status === 200 && !page.redirected && (page.headers.get('content-type') || '').indexOf('html') !== -1) {
        render = renderIn(new DOMParser().parseFromString(await page.text(), 'text/html'));
      }
    }
    if (!render) return { ok: false, reason: 'The Options Grid did not give its list address.' };
    for (let current = 1; current <= args.maxPages; current += 1) {
      const url = new URL(render.href);
      url.search = '';
      url.searchParams.set('namespace', 'toogas_attributesetcustomoptions_attributesetcustomoptions_listing');
      url.searchParams.set('sorting[field]', 'attributesetcustomoptions_id');
      url.searchParams.set('sorting[direction]', 'asc');
      url.searchParams.set('filters[placeholder]', 'true');
      url.searchParams.set('paging[pageSize]', String(args.pageSize));
      url.searchParams.set('paging[current]', String(current));
      url.searchParams.set('isAjax', 'true');
      const response = await fetch(url.href, { method: 'GET', credentials: 'same-origin', redirect: 'manual', cache: 'no-store',
        headers: { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' } }).catch(() => null);
      if (!response || response.status !== 200) return { ok: false, reason: 'The Magento list did not answer. Sign in to Magento, then retry.' };
      let parsed: unknown;
      try { parsed = JSON.parse(await response.text()); } catch { return { ok: false, reason: 'The Magento list did not answer. Sign in to Magento, then retry.' }; }
      if (!isObject(parsed) || !Array.isArray(parsed.items)) return { ok: false, reason: 'The Magento list did not answer. Sign in to Magento, then retry.' };
      const row = parsed.items.find((item): item is Record<string, unknown> => isObject(item) && String(item.attributesetcustomoptions_id) === args.entityId);
      if (row) {
        if (String(row.attribute_set_name) !== args.label) return { ok: false, reason: `Record ${args.entityId} no longer carries the confirmed label.` };
        const link = isObject(row.actions) && isObject(row.actions[args.action]) ? row.actions[args.action] as Record<string, unknown> : null;
        let target: URL;
        try { target = new URL(String(link?.href), location.href); } catch { return { ok: false, reason: `Record ${args.entityId} has no ${args.action} link.` }; }
        if (target.origin !== location.origin || target.pathname.indexOf('/toogas_attributesetcustomoptions/attributesetcustomoptions/' + args.action + '/attributesetcustomoptions_id/' + args.entityId + '/') === -1) {
          return { ok: false, reason: `Record ${args.entityId} has no valid ${args.action} link.` };
        }
        location.assign(target.href);
        return { ok: true, reason: '' };
      }
      if (parsed.items.length < args.pageSize) break;
    }
    return { ok: false, reason: `Record ${args.entityId} is not in the Magento list.` };
  } catch {
    return { ok: false, reason: 'The Options Grid step stopped with a script error.' };
  }
}

/**
 * Read only: are the copy form's two fields built yet? Magento loads the form's data first and builds the
 * field components about 5 s later, their selects about 3 s after that (live probe, 2026-12-10), so a ready
 * provider is not a ready form. Exactly one `general.attribute_set_id` and one `general.option_title`
 * component, visible and enabled, each with its control in the page.
 */
export function readPpCopyFields(entityId: string): PpCopyPageStep {
  // The id may end the path or be followed by more segments (key/...), as readiness and isPpHelperEditUrl allow.
  if ((location.pathname + '/').indexOf('/attributesetcustomoptions_id/' + entityId + '/') === -1) return { ok: false, reason: `The helper tab is not on record ${entityId}.` };
  type Component = { dataScope?: unknown; inputName?: unknown; value?: unknown; visible?: () => unknown; disabled?: () => unknown };
  type Registry = { filter?: (query: string) => Component[] };
  const page = window as unknown as { require?: unknown; requirejs?: unknown };
  const req = (page.require ?? page.requirejs) as ((name: string) => unknown) & { s?: { contexts?: { _?: { defined?: Record<string, unknown> } } } } | undefined;
  let registry: Registry | undefined;
  try { registry = req ? req('uiRegistry') as Registry : undefined; } catch { registry = undefined; }
  if (!registry || typeof registry.filter !== 'function') registry = req?.s?.contexts?._?.defined?.['Magento_Ui/js/lib/registry/registry'] as Registry | undefined;
  if (!registry || typeof registry.filter !== 'function') return { ok: false, reason: 'The Magento form registry is not available yet.' };
  for (const index of ['attribute_set_id', 'option_title']) {
    const found = registry.filter('index = ' + index).filter(item => new RegExp('(?:^|\\.)general\\.' + index + '$').test(String(item.dataScope ?? '')));
    if (found.length !== 1 || typeof found[0]!.value !== 'function') return { ok: false, reason: `The form field general.${index} was found ${found.length} time(s).` };
    const field = found[0]!;
    if (typeof field.visible === 'function' && !field.visible()) return { ok: false, reason: `The form field general.${index} is not visible yet.` };
    if (typeof field.disabled === 'function' && field.disabled()) return { ok: false, reason: `The form field general.${index} is disabled.` };
    const name = typeof field.inputName === 'string' && field.inputName ? field.inputName : 'general[' + index + ']';
    const control = Array.from(document.querySelectorAll<HTMLInputElement | HTMLSelectElement>('input, select, textarea')).find(node => node.name === name || node.name.indexOf(name + '[') === 0);
    if (!control) return { ok: false, reason: `The form field general.${index} is not in the page yet.` };
    if (control.disabled) return { ok: false, reason: `The form field general.${index} is disabled.` };
  }
  return { ok: true, reason: '' };
}

/**
 * The copy's edit form, through the page's own uiRegistry: link only the new set (replacing the
 * source set) and set the title. The translations stay as copied: they hold the customer labels,
 * not the PP_ title (REA 2026-12-09). Nothing is saved here; the read back is the proof that the
 * values reached Save.
 * `expect`: what Duplicate's untouched copy holds (the source set, the source title plus " - Copy"); any
 * other value means this is not that copy, so nothing is filled. `setName`: the new set's name as offered.
 */
export function fillPpCopyForm(args: { entityId: string; setId: string; optionTitle: string; setName?: string; expect?: { setId: string; title: string } }): PpCopyPageStep & { filled: string[] } {
  const filled: string[] = [];
  const stop = (reason: string): PpCopyPageStep & { filled: string[] } => ({ ok: false, reason: reason + ' Nothing was saved.', filled });
  // Same rule as readPpCopyFields: the id may end the path, so a form that passed the wait is never refused here.
  if ((location.pathname + '/').indexOf('/attributesetcustomoptions_id/' + args.entityId + '/') === -1) return stop(`The helper tab is not on record ${args.entityId}.`);
  type Component = { dataScope?: unknown; value?: (next?: unknown) => unknown; options?: unknown; disabled?: () => unknown };
  type Registry = { filter?: (query: string) => Component[] };
  const page = window as unknown as { require?: unknown; requirejs?: unknown };
  const req = (page.require ?? page.requirejs) as ((name: string) => unknown) & { s?: { contexts?: { _?: { defined?: Record<string, unknown> } } } } | undefined;
  let registry: Registry | undefined;
  try { registry = req ? req('uiRegistry') as Registry : undefined; } catch { registry = undefined; }
  if (!registry || typeof registry.filter !== 'function') registry = req?.s?.contexts?._?.defined?.['Magento_Ui/js/lib/registry/registry'] as Registry | undefined;
  if (!registry || typeof registry.filter !== 'function') return stop('The Magento form registry is not available.');
  const one = (index: string): Component | string => {
    const found = registry!.filter!('index = ' + index).filter(item => new RegExp('(?:^|\\.)general\\.' + index + '$').test(String(item.dataScope ?? '')));
    if (found.length !== 1 || typeof found[0]!.value !== 'function') return `The form field general.${index} was found ${found.length} time(s).`;
    if (typeof found[0]!.disabled === 'function' && found[0]!.disabled()) return `The form field general.${index} is disabled.`;
    return found[0]!;
  };
  const sets = one('attribute_set_id'), title = one('option_title');
  for (const field of [sets, title]) if (typeof field === 'string') return stop(field);
  const setField = sets as Component, titleField = title as Component;
  if (args.expect) {
    const now = setField.value!();
    const ids = (Array.isArray(now) ? now : String(now ?? '').split(',')).map(id => String(id).trim()).filter(Boolean);
    const named = String(titleField.value!() ?? '');
    if (ids.length !== 1 || ids[0] !== args.expect.setId || named !== args.expect.title)
      return stop(`Record ${args.entityId} is not the untouched copy (set ${ids.join(', ') || 'none'}, title "${named.slice(0, 80)}"). Not guessed.`);
  }
  const flat: string[] = [], labels: Record<string, string> = {};
  const walk = (list: unknown): void => {
    if (!Array.isArray(list)) return;
    for (const item of list) if (item && typeof item === 'object') {
      const option = item as { value?: unknown; label?: unknown; optgroup?: unknown };
      if (Array.isArray(option.value)) walk(option.value);
      else if (option.value !== undefined) { flat.push(String(option.value)); labels[String(option.value)] = String(option.label ?? ''); }
      walk(option.optgroup);
    }
  };
  walk(typeof setField.options === 'function' ? (setField.options as () => unknown)() : setField.options);
  if (flat.indexOf(args.setId) === -1) return stop(`The new attribute set ${args.setId} is not offered by the form yet.`);
  const plainName = (value: string): string => value.replace(/\s+/g, ' ').trim();
  if (args.setName !== undefined && plainName(labels[args.setId] ?? '') !== plainName(args.setName))
    return stop(`Set ${args.setId} is not named "${args.setName.slice(0, 120)}".`);
  setField.value!([args.setId]);
  const nowSets = setField.value!();
  if (!Array.isArray(nowSets) || nowSets.length !== 1 || String(nowSets[0]) !== args.setId) return stop('The attribute set did not keep the new value.');
  filled.push('attribute set');
  titleField.value!(args.optionTitle);
  if (titleField.value!() !== args.optionTitle) return stop('The title did not keep its value.');
  filled.push('title');
  return { ok: true, reason: '', filled };
}
