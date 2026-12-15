// Remove chosen item rows from an open Magento custom-option form by pressing the row's own
// native delete control, so Magento's handlers, model and validation all run as usual.
// This function is injected into the helper tab's main world, so it must stay self-contained:
// no imports, no module helpers, no references to anything outside its own body.
export interface PpRemovePlanRow { face: string; magentoFace: string; technique: string; catalogueId: string }
export interface PpRemovePlanResult {
  face: string; technique: string; catalogueId: string;
  outcome: 'removed' | 'failed' | 'skipped'; reason: string;
  /** Where the row stood in the grid (counted from 0) when it was found; absent when it was not found. */
  row?: number;
  /** Milliseconds waiting for the grid to be drawn before this row, and from the press to its proof. */
  settleMs?: number; proofMs?: number;
  /** What proved the removal: the form's own list, the drawn grid, or the list the page took the row out of. */
  proof?: 'list' | 'screen' | 'model';
}
/** How late the page's timers ran (a hidden page runs them about once a second) and whether it was seen hidden. */
export interface PpPageTimers { maxLateMs: number; late: number; hidden: boolean }
export interface PpRemovePlanReport { results: PpRemovePlanResult[]; reason: string; timers?: PpPageTimers }

export function removePpItemRows(plan: PpRemovePlanRow[], ppCode: unknown = '', budgetMs: unknown = 0): Promise<PpRemovePlanReport> {
  // The caller's time limit: past it no row is started and nothing is pressed, so the answer (with the
  // rows done so far) always comes back before the caller gives up.
  const deadline = typeof budgetMs === 'number' && budgetMs > 0 ? Date.now() + budgetMs : Infinity;
  // The caller can read the rows done so far, and stop the page, even when its own wait for the answer ran out
  // (readPpRemoveProgress below uses the same window key).
  const progress: { results: PpRemovePlanResult[]; stop: boolean; at: number; timers: PpPageTimers } =
    { results: [], stop: false, at: Date.now(), timers: { maxLateMs: 0, late: 0, hidden: document.visibilityState === 'hidden' } };
  (globalThis as unknown as Record<string, unknown>)['__bogPpRemoveProgress'] = progress;
  const late = (): boolean => progress.stop || Date.now() >= deadline;
  // <pp-guard> PP429/PP601 refusal before any click. A self-contained copy of
  // src/page/features/pp-scan/protected.ts, because an injected function cannot import. This block
  // must stay identical in apply.ts, remove.ts and save.ts, and its two lists must equal
  // PROTECTED_PP_CODE_LIST and PROTECTED_PP_ENTITY_IDS: the drift test in tests/ppApply.test.ts checks both.
  // The form title and Attribute Set come from Magento's own form components, else from their rendered
  // controls. A form not built yet cannot be checked, so it is refused, never passed (2026-12-10).
  const protectedPp = ((): string => {
    const codes: string[] = ['429', '601'];
    const entities: string[] = ['429', '601'];
    const code = /^\s*(?:PP)?\s*[-_#.]?\s*0*(\d{1,6})\s*$/i.exec(String(ppCode ?? ''));
    if (code && codes.indexOf(code[1]!) !== -1) return 'the paired Notion record names PP' + code[1];
    const entity = /\/attributesetcustomoptions_id\/(\d{1,16})(?:\/|$)/.exec(String(document.location?.pathname ?? ''));
    if (entity && entities.indexOf(entity[1]!) !== -1) return 'Magento entity ' + entity[1] + ' is a protected PP record';
    const named = (text: unknown): string => {
      for (const hit of String(text ?? '').matchAll(/(?<![a-z])PP\s*[-_#.]?\s*0*(\d+)/gi)) {
        if (codes.indexOf(hit[1]!) !== -1) return hit[1]!;
      }
      return '';
    };
    type GuardField = { dataScope?: unknown; value?: () => unknown; options?: unknown };
    let found: GuardField[] = [];
    try {
      const load = (globalThis as unknown as { require?: unknown }).require;
      const registry = typeof load === 'function' ? (load as (name: string) => unknown)('uiRegistry') as { filter?: (query: string) => GuardField[] } | undefined : undefined;
      if (registry && typeof registry.filter === 'function') found = registry.filter('index = option_title').concat(registry.filter('index = attribute_set_id'));
    } catch { found = []; }
    const field = (index: string): GuardField | undefined => found.find(item => typeof item.value === 'function' &&
      new RegExp('(?:^|\\.)general\\.' + index + '$').test(String(item.dataScope ?? '')));
    const titles: string[] = [];
    const titleField = field('option_title');
    if (titleField) titles.push(String(titleField.value!() ?? ''));
    for (const input of Array.from(document.querySelectorAll<HTMLInputElement>('input[name="general[option_title]"]'))) titles.push(input.value);
    if (!titles.length) return 'the Magento form title could not be read';
    for (const text of titles) {
      const title = named(text);
      if (title) return 'the Magento form title names PP' + title;
    }
    const sets: string[] = [];
    const setField = field('attribute_set_id');
    if (setField) {
      const labels: Record<string, string> = {};
      const walk = (list: unknown): void => {
        if (!Array.isArray(list)) return;
        for (const item of list) if (item && typeof item === 'object') {
          const option = item as { value?: unknown; label?: unknown; optgroup?: unknown };
          if (Array.isArray(option.value)) walk(option.value);
          else if (option.value !== undefined) labels[String(option.value)] = String(option.label ?? '');
          walk(option.optgroup);
        }
      };
      walk(typeof setField.options === 'function' ? (setField.options as () => unknown)() : setField.options);
      const now = setField.value!();
      for (const id of (Array.isArray(now) ? now : [now]).map(item => String(item ?? '')).filter(Boolean)) sets.push(labels[id] ?? '');
    }
    for (const select of Array.from(document.querySelectorAll<HTMLSelectElement>('select[name^="general[attribute_set_id]"]'))) {
      for (const option of Array.from(select.selectedOptions ?? [])) sets.push(option.textContent ?? '');
    }
    if (!sets.some(label => label.trim() !== '')) return 'the Magento Attribute Set could not be read';
    for (const label of sets) {
      const set = named(label);
      if (set) return 'the Magento Attribute Set names PP' + set;
    }
    return '';
  })();
  // </pp-guard>
  if (protectedPp) {
    const reason = `Refused: ${protectedPp}. PP429 is uncertain and never replayed; PP601 is protected. Nothing was clicked.`;
    return Promise.resolve({ reason, results: (Array.isArray(plan) ? plan : []).map(row => ({
      face: row.face, technique: row.technique, catalogueId: row.catalogueId, outcome: 'failed' as const, reason })) });
  }
  // Each wait records how late its timer fired (more than 0.5 s counts as late) and whether the page was hidden.
  const sleep = async (milliseconds: number): Promise<void> => {
    const asked = Date.now();
    await new Promise(resolve => setTimeout(resolve, milliseconds));
    const lateBy = Date.now() - asked - milliseconds, timers = progress.timers;
    if (lateBy > timers.maxLateMs) timers.maxLateMs = lateBy;
    if (lateBy > 500) timers.late += 1;
    if (document.visibilityState === 'hidden') timers.hidden = true;
  };
  const plain = (value: unknown): string => String(value ?? '').replace(/\s+/g, ' ').trim();
  const key = (value: unknown): string => plain(value).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(' ').sort().join('');
  const ITEMS = '[sub_options_items]';
  const field = (row: Element, name: string): HTMLSelectElement | null =>
    row.querySelector<HTMLSelectElement>(`select[name*="${ITEMS}"][name*="[${name}]"]`);
  const table = (): HTMLTableElement | null => {
    const found = Array.from(document.querySelectorAll('table'))
      .find(node => node.querySelector(`select[name*="${ITEMS}"]`));
    return (found as HTMLTableElement | undefined) ?? null;
  };
  // Magento renders the Items only once its Options tab opens, and only the nav link does it.
  const openOptionsTab = (): boolean => {
    const nav = Array.from(document.querySelectorAll(
      '.admin__page-nav-items a, .admin__page-nav-items button, .admin__page-nav-link, a[href="#options"]',
    ));
    const words = (value: unknown): string[] =>
      String(value ?? '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
    const named = (node: Element): string[] => [
      ...words((node as HTMLElement).id),
      ...words(node.getAttribute('data-tab')),
      ...words(String(node.getAttribute('href') ?? '').replace(/^#/, '')),
    ];
    const letters = (node: Element): string => String(node.textContent ?? '').toLowerCase()
      .split('').filter(char => char >= 'a' && char <= 'z').join('');
    const link = nav.find(node => named(node).indexOf('options') !== -1)
      ?? nav.find(node => letters(node) === 'options');
    if (!link) return false;
    (link as HTMLElement).click();
    return true;
  };
  interface KnockoutContext { $data?: unknown; $parent?: KnockoutContext | null }
  // Knockout keeps each binding context on the bound node under __ko__<id>, so the record is
  // reachable without window.ko, which is often absent on these admin pages.
  const directContext = (node: Element): KnockoutContext | null => {
    try {
      for (const name of Object.getOwnPropertyNames(node)) {
        if (name.indexOf('__ko__') !== 0) continue;
        const store = (node as unknown as Record<string, unknown>)[name] as { get?: unknown } | null;
        if (!store || typeof store.get !== 'function') continue;
        const found = (store.get as (target: Element, field: string) => unknown)
          .call(store, node, 'ko_bindingContext');
        if (found && typeof found === 'object' && '$data' in (found as object)) return found as KnockoutContext;
      }
    } catch { return null; }
    return null;
  };
  const contextOf = (node: Element): KnockoutContext | null => {
    const own = directContext(node);
    if (own) return own;
    let seen = 0;
    for (const child of Array.from(node.querySelectorAll('*'))) {
      if (seen++ > 60) break;
      const found = directContext(child);
      if (found) return found;
    }
    return null;
  };
  type ListWriter = { read: () => unknown[]; write: (next: unknown[]) => boolean };
  const listWriters = (holder: unknown): ListWriter[] => {
    const found: ListWriter[] = [];
    if (holder === null || (typeof holder !== 'object' && typeof holder !== 'function')) return found;
    let keys: string[] = [];
    try { keys = Object.getOwnPropertyNames(holder as object); } catch { return found; }
    const seen: unknown[] = [];
    const add = (array: unknown[], write: (next: unknown[]) => boolean): void => {
      if (seen.indexOf(array) !== -1) return;
      seen.push(array);
      found.push({ read: () => array, write });
    };
    const spliceInto = (array: unknown[]) => (next: unknown[]): boolean => {
      try { array.splice(0, array.length, ...next); return true; } catch { return false; }
    };
    for (const name of keys) {
      let descriptor: PropertyDescriptor | undefined;
      try { descriptor = Object.getOwnPropertyDescriptor(holder as object, name); } catch { continue; }
      if (!descriptor) continue;
      if (descriptor.get) {
        let read: unknown;
        try { read = descriptor.get.call(holder); } catch { read = null; }
        if (Array.isArray(read)) add(read as unknown[], spliceInto(read as unknown[]));
        continue;
      }
      const value: unknown = descriptor.value;
      if (Array.isArray(value)) { add(value as unknown[], spliceInto(value as unknown[])); continue; }
      if (typeof value !== 'function' || value.length > 1) continue;
      // Knockout keeps a list as an observable: a call with no argument reads it.
      const read = value as () => unknown;
      const write = value as (next: unknown[]) => unknown;
      let current: unknown;
      try { current = read.call(holder); } catch { continue; }
      if (!Array.isArray(current)) continue;
      add(current as unknown[], next => {
        try {
          write.call(holder, next);
          const after = read.call(holder);
          return Array.isArray(after) && after.length === next.length &&
            after.every((entry, at) => entry === next[at]);
        } catch { return false; }
      });
    }
    return found;
  };
  // Model-level removal: the form posts this very list, so taking the record out of it is the
  // same edit the native delete makes, and the template re-renders without the row.
  const removeFromModel = (row: Element): { record: unknown; writer: ListWriter } | null => {
    let context = contextOf(row);
    const record = context?.$data;
    if (!record || (typeof record !== 'object' && typeof record !== 'function')) return null;
    for (let depth = 0; context && depth < 32; depth += 1) {
      for (const writer of listWriters(context.$data)) {
        const current = writer.read();
        const at = current.indexOf(record);
        if (at === -1) continue;
        const next = current.slice();
        next.splice(at, 1);
        if (writer.write(next)) return { record, writer };
      }
      context = context.$parent ?? null;
    }
    return null;
  };
  // The row's own trash control, which on this page is a bare icon element carrying the word
  // in its class, not a button. The page also has "Delete all" and a header Delete acting on
  // ticked rows, so a control is only pressed when it sits inside the row.
  const marked = (node: Element): boolean => {
    const text = plain(node.textContent).toLowerCase();
    const named = `${
      typeof node.className === 'string' ? node.className : ''
    } ${node.id} ${node.getAttribute('title') ?? ''} ${node.getAttribute('aria-label') ?? ''} ` +
      `${node.getAttribute('data-bind') ?? ''} ${node.getAttribute('data-action') ?? ''} ` +
      `${node.getAttribute('onclick') ?? ''} ${text.length <= 24 ? text : ''}`;
    return /delete|remove|trash/.test(named.toLowerCase());
  };
  const deleteControl = (row: Element): HTMLElement | null => {
    // The native control is a real button carrying the click binding. Its label is the same
    // i18n string the page uses for Delete all, so the text is never used to reject a control
    // that already sits inside this row; the cell is not pressed in its place either.
    const native = Array.from(row.querySelectorAll('button, a, [role="button"]'))
      .filter(node => !/^(input|select|option|optgroup|textarea)$/i.test(node.tagName))
      .filter(node => {
        const named = `${typeof node.className === 'string' ? node.className : ''} ${node.id} ` +
          `${node.getAttribute('title') ?? ''} ${node.getAttribute('aria-label') ?? ''} ` +
          `${node.getAttribute('data-bind') ?? ''} ${node.getAttribute('data-action') ?? ''} ` +
          `${plain(node.textContent).toLowerCase()}`;
        return /delete|remove|trash/.test(named.toLowerCase());
      });
    if (native.length) return native[0] as HTMLElement;
    const nodes = Array.from(row.querySelectorAll('*')).filter(node =>
      !/^(input|select|option|optgroup|textarea|td|th)$/i.test(node.tagName));
    // Children come after their parents, so the scan runs backwards and presses the icon
    // itself rather than a cell or wrapper that happens to carry the same word.
    for (let index = nodes.length - 1; index >= 0; index -= 1) {
      const node = nodes[index]!;
      if (!marked(node)) continue;
      if (nodes.some(other => other !== node && node.contains(other) && marked(other))) continue;
      const holder = node as HTMLElement;
      if (typeof holder.click === 'function') return holder;
      const inner = node.querySelector('button, a, [role="button"], i, span, svg') as HTMLElement | null;
      if (inner) return inner;
    }
    return null;
  };
  // Named so a failed run still says what the row does offer, without needing DevTools.
  const controlReport = (row: Element): string => {
    const nodes = Array.from(row.querySelectorAll('*')).filter(node =>
      node.tagName !== 'TD' && !/^(select|option|optgroup)$/i.test(node.tagName));
    const described = nodes.slice(0, 8).map(node => {
      const name = `${node.tagName.toLowerCase()}` +
        `${node.className && typeof node.className === 'string' ? `.${plain(node.className).split(' ').join('.')}` : ''}` +
        `${node.id ? `#${node.id}` : ''}` +
        `${node.getAttribute('data-bind') ? `[bind=${node.getAttribute('data-bind')}]` : ''}` +
        `${node.getAttribute('title') ? `[title=${node.getAttribute('title')}]` : ''}`;
      return name.slice(0, 80);
    });
    return described.length ? ` Row elements: ${described.join(' | ')}.` : ' The row has no elements at all.';
  };
  // A plain click does not reach handlers bound to pointer or mouse down, so the whole
  // sequence is dispatched before the click itself.
  const press = (node: HTMLElement): void => {
    try {
      // The event classes come from the node's own window, which is the one that dispatches it.
      const view = (node.ownerDocument?.defaultView ?? null) as (Window & typeof globalThis) | null;
      const Mouse = view?.MouseEvent ?? (typeof MouseEvent === 'function' ? MouseEvent : null);
      const Pointer = (view as { PointerEvent?: typeof PointerEvent } | null)?.PointerEvent ??
        (typeof PointerEvent === 'function' ? PointerEvent : null);
      const options: MouseEventInit = { bubbles: true, cancelable: true, view, button: 0 };
      if (Pointer) {
        const PointerCtor = Pointer as unknown as new (type: string, init?: PointerEventInit) => Event;
        node.dispatchEvent(new PointerCtor('pointerdown', { ...options, pointerType: 'mouse', isPrimary: true }));
      }
      if (Mouse) {
        const MouseCtor = Mouse as unknown as new (type: string, init?: MouseEventInit) => Event;
        node.dispatchEvent(new MouseCtor('mousedown', options));
        node.dispatchEvent(new MouseCtor('mouseup', options));
      }
    } catch { /* the click below still runs */ }
    try { node.click(); } catch { /* nothing else to try */ }
  };
  // Computed styles come from the node's own window, which is the one that renders it.
  const styleOf = (node: Element): CSSStyleDeclaration | null => {
    try {
      const view = node.ownerDocument?.defaultView as (Window & typeof globalThis) | null;
      return view && typeof view.getComputedStyle === 'function' ? view.getComputedStyle(node) : null;
    } catch { return null; }
  };
  const visible = (node: Element): boolean => {
    const style = styleOf(node);
    return !!style && style.display !== 'none' && style.visibility !== 'hidden';
  };
  // Magento sometimes asks for a confirmation. Only its own accept button is pressed, and only
  // after the dashboard's explicit confirmation listed these very rows.
  const acceptDialog = (): boolean => {
    const modals = Array.from(document.querySelectorAll(
      '.modal-popup, .modal-slide, .admin__modal, [role="dialog"], .modal-inner-wrap',
    ));
    for (const modal of modals) {
      if (!visible(modal)) continue;
      const accept = modal.querySelector(
        'button.action-primary, button.action-accept, button[data-action="accept"], [data-role="action"] button',
      ) as HTMLElement | null;
      if (accept) { accept.click(); return true; }
    }
    return false;
  };
  // Named in a failure so the next report says whether Magento asked something first.
  const dialogReport = (): string => {
    const modals = Array.from(document.querySelectorAll(
      '.modal-popup, .modal-slide, .admin__modal, [role="dialog"]',
    )).filter(modal => visible(modal));
    return modals.length ? ` A dialog is open: ${modals.map(modal => modal.className || modal.tagName).join(' | ')}.` : '';
  };
  // Knockout hides a deleted row through its visible binding instead of detaching it, so a
  // hidden row counts as gone, the same as a removed one.
  // Only the table itself is inspected: a closed tab panel further up hides every row and
  // would otherwise read as a removal that never happened.
  const hiddenRow = (row: Element): boolean => {
    let node: Element | null = row;
    for (let depth = 0; node && depth < 8; depth += 1) {
      const style = styleOf(node);
      if (style && (style.display === 'none' || style.visibility === 'hidden')) return true;
      if (node === host) break;
      node = node.parentElement;
    }
    return false;
  };
  // Magento's dynamic rows re-render and renumber the Items after a delete, so the table and the
  // rows are found again each time and a row is known by its face and catalogue id, never its index.
  const matching = (face: string, id: string): HTMLTableRowElement[] => {
    host = table() ?? host;
    return itemRows().filter(candidate => faceOf(candidate) === face && idOf(candidate) === id && !hiddenRow(candidate));
  };
  // The form posts the provider's list, so it is the evidence of a removal (it changes at once, before
  // the grid is drawn again). Records Magento only marks for deletion count as gone. Null when it cannot be read.
  const PROVIDER = 'toogas_attributesetcustomoptions_attributesetcustomoptions_form.attributesetcustomoptions_form_data_source';
  const posted = (): Array<Record<string, unknown>> | null => {
    try {
      const load = (globalThis as unknown as { require?: unknown }).require;
      const registry = typeof load === 'function' ? (load as (name: string) => unknown)('uiRegistry') as { get?: (name: string) => unknown } | undefined : undefined;
      const provider = registry && typeof registry.get === 'function' ? registry.get(PROVIDER) as { data?: unknown } | undefined : undefined;
      const options = (provider?.data as { options?: { sub_options_items?: { sub_options_items?: unknown } } } | undefined)?.options;
      const list = options?.sub_options_items?.sub_options_items;
      if (!list || typeof list !== 'object') return null;
      return ((Array.isArray(list) ? list : Object.values(list as object)) as Array<Record<string, unknown> | null>)
        .filter((record): record is Record<string, unknown> => !!record && !['1', 'true'].includes(String(record.delete ?? '').toLowerCase()));
    } catch { return null; }
  };
  // The list as (parent key, catalogue id) pairs. The screen's face select does not carry the list's parent
  // key (live r13), and faces need not be in blocks (PP41's rows 18-21 interleave them), so a row on screen is
  // never tied to a list index or a face block: a press is proven by what left the list.
  const listKeys = (): string[] | null => posted()?.map(record => JSON.stringify([String(record.parent ?? ''), String(record.name_option ?? '')])) ?? null;
  const postedTotal = (): number | null => posted()?.length ?? null;
  // What left the list between two reads; null when anything else changed (a record added or rewritten).
  const leftList = (before: string[], after: string[]): string[] | null => {
    const count = new Map<string, number>();
    for (const item of before) count.set(item, (count.get(item) ?? 0) + 1);
    for (const item of after) { const left = count.get(item) ?? 0; if (!left) return null; count.set(item, left - 1); }
    const out: string[] = [];
    count.forEach((left, item) => { for (let at = 0; at < left; at += 1) out.push(item); });
    return out;
  };
  // Each screen face, once proven, keeps the list key its first removal showed; a press that takes a record
  // of another key, or of another catalogue id, or more than one record, removed the wrong row.
  const faceKeys = new Map<string, string>();
  // Magento's delete (dynamic-rows deleteRecord) marks the record, drops it from the form's list at once
  // (reinitRecordData), then reload()s: every row of the grid is destroyed and built again. On 60 records
  // with 7 fields each that takes a while, and a half-drawn table must never be read as a removal or as a
  // missing row. Settled: the rows did not change since the last look and their count is the one expected
  // (one fewer than before the last removal) or the list's own count; or, with neither known, two looks;
  // or a second with no change in any case. Bounded: 10 seconds, and never past the caller's limit.
  // Every wait is measured on the clock, never by counting steps: a tab in the background runs its timers
  // about once a second, and 30 steps of 100 ms then take 30 s.
  let expected: number | null = null;
  const shownRows = (): HTMLTableRowElement[] => itemRows().filter(row => !hiddenRow(row));
  const settled = async (): Promise<boolean> => {
    let last: string | null = null, same = 0, since = Date.now();
    const until = Math.min(Date.now() + 10_000, deadline);
    while (!late() && Date.now() < until) {
      host = table() ?? host;
      const shown = shownRows();
      const now = shown.map(row => `${String(field(row, 'parent')?.name ?? '')}=${faceOf(row)}|${idOf(row)}`).join(',');
      if (now === last) same += 1; else { same = 0; since = Date.now(); }
      last = now;
      const total = postedTotal();
      // A grid unchanged for a full second is drawn, even when no count matches.
      if (same >= 1 && (shown.length === expected || shown.length === total)) return true;
      if ((total === null && expected === null && same >= 2) || (same >= 2 && Date.now() - since >= 1_000)) return true;
      await sleep(100);
    }
    return false;
  };
  // Gone means exactly one record left the form's list (it changes at once): this catalogue id, under the
  // list key of this face. 'wrong' when anything else left it. Without a readable list: one copy fewer of
  // that face and id on the drawn grid, so a re-render alone never counts. Bounded: 3 s (5 s on screen).
  const gone = async (face: string, id: string, before: number, list: string[] | null): Promise<'list' | 'screen' | 'wrong' | ''> => {
    if (list !== null) {
      const until = Date.now() + 3_000;
      do {
        const now = listKeys();
        const left = now === null ? [] : leftList(list, now);
        if (left === null || left.length > 1) return 'wrong';
        if (left.length === 1) {
          const [parent, option] = JSON.parse(left[0]!) as [string, string];
          const known = faceKeys.get(face);
          let taken = false;
          faceKeys.forEach((value, other) => { if (other !== face && value === parent) taken = true; });
          if (option !== id || (known !== undefined && known !== parent) || taken) return 'wrong';
          faceKeys.set(face, parent);
          return 'list';
        }
        await sleep(100);
      } while (Date.now() < until && !late());
      return '';
    }
    const until = Date.now() + 5_000;
    do {
      if (await settled() && matching(face, id).length < before) return 'screen';
      await sleep(100);
    } while (Date.now() < until && !late());
    return '';
  };
  // Deleting a row leaves index gaps, and the posted array follows those indices.
  const renumber = (): void => {
    host = table() ?? host;
    const rows = itemRows();
    // A row that Magento only hid keeps its old index. Renumbering the visible rows alone would
    // give them the same names, so nothing is renamed while a hidden row is still in the table.
    if (rows.some(row => hiddenRow(row))) return;
    rows.forEach((row, order) => {
      for (const node of Array.from(row.querySelectorAll('input[name], select[name], textarea[name]'))) {
        const name = String(node.getAttribute('name') ?? '');
        if (name.indexOf(ITEMS) === -1) continue;
        // The index is the number that follows the last items segment. This page repeats the
        // segment name, so looking for the first occurrence would rewrite the wrong part.
        const segments = name.split('[');
        let numeric = -1;
        for (let at = 0; at < segments.length - 1; at += 1) {
          if (!/^\d+\]$/.test(segments[at + 1]!) || !/items\]$/.test(segments[at]!)) continue;
          numeric = at + 1;
          break;
        }
        if (numeric === -1) continue;
        segments[numeric] = String(order) + ']';
        node.setAttribute('name', segments.join('['));
      }
    });
  };
  const results: PpRemovePlanResult[] = plan.map(row => ({ face: row.face, technique: row.technique,
    catalogueId: row.catalogueId, outcome: 'failed', reason: 'Not attempted.' }));
  progress.results = results;
  const done = (reason: string): PpRemovePlanReport => ({ results, reason, timers: { ...progress.timers } });
  let host: HTMLTableElement | null = null;
  const itemRows = (): HTMLTableRowElement[] => {
    const rows: HTMLTableRowElement[] = [];
    if (!host) return rows;
    for (const select of Array.from(host.querySelectorAll(`select[name*="${ITEMS}"][name*="[parent]"]`))) {
      const row = select.closest('tr');
      if (row && rows.indexOf(row as HTMLTableRowElement) === -1) rows.push(row as HTMLTableRowElement);
    }
    return rows;
  };
  const faceOf = (row: Element): string => {
    const parent = field(row, 'parent');
    return parent ? key(parent.options[parent.selectedIndex]?.text) : '';
  };
  const idOf = (row: Element): string => String(field(row, 'name_option')?.value ?? '').trim();
  return (async (): Promise<PpRemovePlanReport> => {
    try {
      openOptionsTab();
      await sleep(200);
      host = table();
      for (let started = Date.now(), opened = Date.now(); !host && Date.now() - started < 6_000;) {
        if (Date.now() - opened >= 2_000) { openOptionsTab(); opened = Date.now(); }
        await sleep(100);
        host = table();
      }
      if (!host) {
        results.forEach(result => { result.reason = 'The Options tab never showed the Items table.'; });
        return done('No Items table.');
      }
      for (let index = 0; index < plan.length; index += 1) {
        const wanted = plan[index]!, result = results[index]!;
        if (late()) {
          for (const rest of results.slice(index)) rest.reason = 'Not tried: the time limit for removing rows was reached. Nothing is saved.';
          break;
        }
        // The grid is read only once it is fully drawn; one that never settles stops the removal here.
        const settleStart = Date.now(), drawn = await settled();
        result.settleMs = Date.now() - settleStart;
        if (!drawn) {
          for (const rest of results.slice(index)) rest.reason = late() ? 'Not tried: the time limit for removing rows was reached. Nothing is saved.'
            : 'The form did not finish redrawing its rows within 10 seconds, so no further row was looked for. Nothing is saved.';
          break;
        }
        const face = key(wanted.magentoFace);
        const id = String(wanted.catalogueId ?? '').trim();
        if (!face || !/^[1-9]\d{0,15}$/.test(id)) {
          result.outcome = 'skipped'; result.reason = 'No exact Magento face and catalogue id in the request.';
          continue;
        }
        // A row Magento only hid is still in the table, so it is never chosen or pressed twice.
        // That leaves the next copy of the same technique free for the next plan row.
        // A re-render may rebind an element to a neighbour, so a row is used only while it still shows this face and id.
        const shows = (row: Element): boolean => row.isConnected && faceOf(row) === face && idOf(row) === id && !hiddenRow(row);
        let copies: HTMLTableRowElement[] = [], found: HTMLTableRowElement | undefined, control: HTMLElement | null = null, changed = false;
        // The wait for the control can span a re-render, so the row is found again, at most three times.
        for (let attempt = 0; attempt < 3; attempt += 1) {
          copies = matching(face, id); found = copies[0]; changed = false;
          if (!found) break;
          // The delete cell is the last one Knockout renders, so the control can appear after
          // the brief wait that follows the tab click.
          control = deleteControl(found);
          for (const until = Date.now() + 800; !control && Date.now() < until;) { await sleep(100); control = deleteControl(found); }
          if (shows(found)) break;
          changed = true;
        }
        if (!found) { result.outcome = 'skipped'; result.reason = 'That row is not in this form.'; continue; }
        if (changed) { result.reason = 'The row kept changing in the form, so nothing was removed. Check it in the helper tab.'; continue; }
        const row = found;
        result.row = itemRows().indexOf(row);
        const rowsBefore = shownRows().length;
        const still = (): boolean => shows(row);
        // Past the time limit nothing is changed, through the delete control or the page's own list.
        if (!control && late()) { result.reason = 'Not tried: the time limit for removing rows was reached. Nothing is saved.'; continue; }
        // Checked again with no wait in between: the posted list never loses a neighbour's record.
        const model = control || !still() ? null : removeFromModel(row);
        if (!control && !model) {
          result.reason = 'No delete control and the row is not in a list this page posts.' + controlReport(row);
          continue;
        }
        if (control) {
          // The icon may not be the element that carries the handler, so the press is a full
          // pointer and mouse sequence, repeated on the wrappers inside the row until it goes.
          const targets: HTMLElement[] = [control];
          let above = control.parentElement;
          for (let depth = 0; depth < 3 && above && row.contains(above); depth += 1) {
            targets.push(above);
            above = above.parentElement;
          }
          // The parent cell is only pressed when it holds this very control, so a row whose
          // last cell means something else is never clicked by accident.
          const lastCell = row.lastElementChild as HTMLElement | null;
          if (lastCell && lastCell.contains(control) && targets.indexOf(lastCell) === -1) targets.push(lastCell);
          let removed: 'list' | 'screen' | 'wrong' | '' = '';
          // The row is on screen, so a list that holds no copy of it is not read as evidence at all.
          const read = listKeys();
          const list = read && read.some(item => (JSON.parse(item) as [string, string])[1] === id) ? read : null;
          const pressedAt = Date.now();
          let pressedAny = false;
          for (const target of targets) {
            // A second copy moved into this element after a late removal must not be pressed too.
            if (!still() || matching(face, id).length !== copies.length) break;
            // Once the list changed in any way, nothing is pressed again.
            const now = list === null ? null : listKeys();
            if (list !== null && (now === null || now.length !== list.length || now.some((item, at) => item !== list[at]))) break;
            if (late()) break;
            press(target); pressedAny = true;
            await sleep(250);
            if (acceptDialog()) await sleep(250);
            if ((removed = await gone(face, id, copies.length, list))) break;
          }
          if (!pressedAny) { result.reason = 'Not tried: the time limit for removing rows was reached. Nothing is saved.'; continue; }
          removed = removed || await gone(face, id, copies.length, list);
          if (!removed && late()) {
            result.proofMs = Date.now() - pressedAt;
            result.reason = 'Pressed, but the time limit was reached before the removal could be proven. Nothing is saved; close the helper tab without saving.';
            continue;
          }
          result.proofMs = Date.now() - pressedAt;
          if (removed === 'wrong') {
            // The press took another record out of the form: no further row is pressed. The after-check refuses Save.
            result.reason = 'Magento took a different record out of the form than the row pressed, so no further row was pressed. Nothing is saved; close the helper tab without saving.';
            for (const rest of results.slice(index + 1)) rest.reason = 'Not tried: an earlier press removed a different record. Nothing is saved.';
            break;
          }
          if (removed) {
            result.outcome = 'removed'; result.reason = 'Removed from the form, not saved.'; result.proof = removed;
            expected = rowsBefore - 1;
          } else {
            result.reason = 'Magento did not remove the row. Delete it yourself in the helper tab before saving.' +
              ' Pressed ' + String(control.outerHTML).slice(0, 200) + '.' + dialogReport();
          }
          continue;
        }
        // The list is the posted state, so its contents confirm the removal even before the
        // template re-renders the table.
        if (model!.writer.read().indexOf(model!.record) !== -1) {
          result.reason = 'The row was taken out of the list but Magento put it back. Delete it yourself in the helper tab.';
        } else {
          result.outcome = 'removed'; result.proof = 'model'; expected = rowsBefore - 1;
          result.reason = 'Removed through the form\'s own row list, not saved. Check the row is gone on screen.';
        }
      }
      renumber();
      const removed = results.filter(result => result.outcome === 'removed').length;
      const failed = results.filter(result => result.outcome === 'failed').length;
      return done(`${removed} removed, ${failed} failed, ${results.filter(result => result.outcome === 'skipped').length} skipped. Nothing is saved; review the form and press Save yourself.`);
    } catch {
      return done('The form could not be changed safely. Rows already removed stay removed in this form, so review it before saving.');
    }
  })();
}

/**
 * Read the rows of the removal running in this page and tell it to start no further row and press nothing more.
 * Injected into the helper tab's main world after the caller's wait ran out: self-contained, reads and stops only.
 */
export function readPpRemoveProgress(): PpRemovePlanReport | null {
  const progress = (globalThis as unknown as Record<string, unknown>)['__bogPpRemoveProgress'] as { results?: unknown; stop?: boolean; timers?: PpPageTimers } | undefined;
  if (!progress || typeof progress !== 'object' || !Array.isArray(progress.results)) return null;
  progress.stop = true;
  return { results: JSON.parse(JSON.stringify(progress.results)) as PpRemovePlanResult[], reason: 'Read while the removal was still running; it was told to stop.',
    ...(progress.timers ? { timers: { ...progress.timers } } : {}) };
}

/**
 * Whether this page is shown. Chrome runs a hidden page's timers about once a second, so the Run writes
 * nothing in a hidden page. Injected into the helper tab's main world: self-contained, reads only.
 */
export function readPpPageVisibility(): string {
  return String(document.visibilityState ?? '');
}
