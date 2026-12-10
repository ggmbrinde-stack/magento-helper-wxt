// Magento's own Save control is pressed from the page's main world so its handlers,
// validation, redirect and messages all run exactly as if the operator clicked it.
//
// These functions are injected with `chrome.scripting.executeScript`, which serialises
// the function alone: no imports, no module-level constants, no references outside the
// body. A module constant here fails as an undefined name in the live page.
import type { PpSortCapture, ScanPpDraftResponse } from '../../../core/messages';

export interface PpSavePress { clicked: boolean; label: string; reason: string }
export interface PpSaveOutcome { success: string[]; errors: string[] }

/** Keep only the row fields needed to compare Sort before and after Save. */
export function ppSortCapture(snapshot: ScanPpDraftResponse | null | undefined, at: number): PpSortCapture {
  const available = !!snapshot && ['ok', 'partial'].includes(snapshot.status) &&
    snapshot.locations.state === 'available' && snapshot.items.state === 'available';
  const capture: PpSortCapture = { at, available, truncated: !!snapshot &&
    (snapshot.locations.truncated || snapshot.items.truncated), rows: [] };
  if (!available || !snapshot) return capture;
  const text = (value: unknown): string => typeof value === 'string' ? value : typeof value === 'number' ? String(value) : '';
  const name = (value: unknown): string => {
    if (typeof value === 'string' && value.trim().startsWith('{')) {
      try { value = JSON.parse(value); } catch { return ''; }
    }
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const names = value as Record<string, unknown>;
      return text(names['1']) || Object.values(names).map(text).find(Boolean) || '';
    }
    return text(value);
  };
  const faces = new Map(snapshot.locations.rows.map(row => [text(row.values.key_id),
    name(row.translations?.name?.parsed ?? row.values.name)]));
  const catalogue = new Map((snapshot.catalogue ?? []).map(row => [row.id, row.label]));
  capture.rows = snapshot.items.rows.map(row => {
    const catalogueId = text(row.values.name_option ?? row.values.name);
    return {
      face: faces.get(text(row.values.parent)) || '(unresolved face)',
      name: text(snapshot.itemLabels?.[text(row.values.record_id) || String(row.position)]) || catalogue.get(catalogueId) || '',
      catalogueId, sort: text(row.values.sort),
    };
  });
  return capture;
}

export function pressPpSave(ppCode: unknown = ''): PpSavePress {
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
    return { clicked: false, label: '', reason: `Refused: ${protectedPp}. PP429 is uncertain and never replayed; PP601 is protected. Save was not pressed.` };
  }
  const selectors = [
    '#save',
    'button[data-ui-id="page-actions-buttons-save"]',
    '[data-action="save"]',
    '.page-actions-buttons button[type="submit"]',
  ];
  const plain = (value: unknown): string => String(value ?? '').replace(/\s+/g, ' ').trim();
  const ignored = (node: Element): boolean => !!node.closest('.modal-popup, .modal-slide, .admin__modal');
  const isContinue = (node: Element): boolean =>
    /save[_ -]?and[_ -]?continue/i.test(`${node.id} ${node.getAttribute('data-action') ?? ''} ${node.getAttribute('data-ui-id') ?? ''}`);
  let button: HTMLElement | null = null;
  for (const selector of selectors) {
    const found = Array.from(document.querySelectorAll<HTMLElement>(selector))
      .find(node => !ignored(node) && !isContinue(node));
    if (found) { button = found; break; }
  }
  if (!button) return { clicked: false, label: '', reason: 'Magento Save was not found on this page. Nothing was pressed.' };
  const disabled = (button as HTMLButtonElement).disabled === true || button.getAttribute('aria-disabled') === 'true';
  if (disabled) return { clicked: false, label: '', reason: 'Magento Save is disabled. Fix the form validation first; nothing was pressed.' };
  const label = plain(button.textContent) || 'Save';
  button.click();
  return { clicked: true, label: label.slice(0, 40), reason: '' };
}

/** The page key for one row: the face label normalised the same way the apply lane does. */
export function ppItemPair(magentoFace: unknown, catalogueId: unknown): string {
  const key = String(magentoFace ?? '').replace(/\s+/g, ' ').trim().toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ').trim().split(' ').sort().join('');
  return `${key}|${String(catalogueId ?? '').trim()}`;
}

/**
 * Read the face and catalogue pairs that are in the form now, one entry per row. A reloaded or
 * edited helper tab drops the added rows, and this is how the save lane notices before pressing
 * Save. A repeated pair is reported as often as it appears, so one copy is never read as two.
 */
export function readPpItemPairs(): string[] {
  const plain = (value: unknown): string => String(value ?? '').replace(/\s+/g, ' ').trim();
  const key = (value: unknown): string => plain(value).toLowerCase().replace(/[^a-z0-9]+/g, ' ')
    .trim().split(' ').sort().join('');
  const pairs: string[] = [];
  for (const node of Array.from(document.querySelectorAll('select[name*="[sub_options_items]"][name*="[parent]"]'))) {
    const select = node as HTMLSelectElement;
    const row = select.closest ? select.closest('tr') : null;
    const option = row ? row.querySelector<HTMLSelectElement>('select[name*="[name_option]"]') : null;
    if (!row || !option) continue;
    const id = String(option.value ?? '').trim();
    if (!/^[1-9]\d{0,15}$/.test(id)) continue;
    pairs.push(`${key(select.options[select.selectedIndex]?.text)}|${id}`);
  }
  return pairs;
}

export function readPpSaveOutcome(): PpSaveOutcome {
  const plain = (node: Element): string => String(node.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 400);
  const collect = (selector: string, limit: number): string[] => {
    const out: string[] = [];
    for (const node of Array.from(document.querySelectorAll(selector))) {
      if (node.closest('#mhx-pp-catalog, #mhx-pp-draft-scan')) continue;
      const value = plain(node);
      if (value && out.indexOf(value) === -1) out.push(value);
      if (out.length >= limit) break;
    }
    return out;
  };
  return {
    success: collect('.message-success, [data-ui-id="messages-message-success"]', 3),
    errors: collect('.message-error, [data-ui-id="messages-message-error"], .admin__field-error, .validation-advice', 5),
  };
}
