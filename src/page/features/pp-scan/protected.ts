// Business PP codes the PP Apply/Save lane must never write in Magento.
//
// PP429 is UNCERTAIN: an earlier run may have partially applied it, so it must never be replayed.
// PP601 is protected. The background handlers refuse these before a helper tab opens or Save is
// pressed, and the injected page functions repeat a self-contained copy of the same check before
// any click (they cannot import this module). That copy is the `<pp-guard>` block in apply.ts,
// remove.ts and save.ts; the drift test in tests/ppApply.test.ts keeps all four in step.
import type { ScanPpDraftResponse } from '../../../core/messages';

/** Protected business codes. Changing this list means changing the three `<pp-guard>` copies too. */
export const PROTECTED_PP_CODE_LIST: readonly string[] = ['429', '601'];

/**
 * Protected Magento custom-option entity ids. Live evidence of 2026-12-07 (REA, read-only, the
 * Options Grid list) shows label `AS>PP0429` on entity 429 and `AS>PP0601` on entity 601, with no
 * other record for either code, so these are the real record ids. A later record with another id
 * is still refused by its label and title. Changing this list means changing the three
 * `<pp-guard>` copies too.
 */
export const PROTECTED_PP_ENTITY_IDS: readonly string[] = ['429', '601'];

export const PROTECTED_PP_CODES: Readonly<Record<string, string>> = {
  '429': 'PP429 is UNCERTAIN (possibly partially applied) and must never be replayed.',
  '601': 'PP601 is protected and must not be changed.',
};


/** A paired business code such as `429`, `PP429`, `PP 0429` or `PP-429`, as plain digits. */
export function ppBusinessCode(value: unknown): string | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const match = /^\s*(?:PP)?\s*[-_#.]?\s*0*(\d{1,6})\s*$/i.exec(String(value));
  return match ? match[1]! : null;
}

/** A protected code written in free text, such as a title `PP 429 …` or a set `AS>PP0601_…`. */
export function protectedPpCodeIn(text: unknown): string | null {
  const source = typeof text === 'string' ? text : (() => {
    try { return JSON.stringify(text) ?? ''; } catch { return ''; }
  })();
  // The same match as the <pp-guard> copies: every `PP<digits>` not preceded by a letter, then
  // the digits without leading zeros are looked up in the list.
  for (const hit of source.matchAll(/(?<![a-z])PP\s*[-_#.]?\s*0*(\d+)/gi)) {
    if (PROTECTED_PP_CODE_LIST.includes(hit[1]!)) return hit[1]!;
  }
  return null;
}

export function protectedPpRefusal(code: string, where: string): string {
  return `Refused: ${where} names PP${code}. ${PROTECTED_PP_CODES[code] ?? ''} Nothing was changed in Magento.`.replace(/\s+/g, ' ');
}

/** The Magento form's own title and title translations, as read by the scan. */
export function protectedPpInSnapshot(snapshot: ScanPpDraftResponse | null | undefined): string | null {
  if (!snapshot) return null;
  const general = snapshot.general ?? {};
  return protectedPpCodeIn(general.option_title) ?? protectedPpCodeIn(general.translations) ??
    protectedPpCodeIn(general.translationsData) ?? protectedPpCodeIn(snapshot.generalTranslations?.raw) ??
    protectedPpCodeIn(snapshot.generalTranslations?.parsed);
}

/**
 * Check one Apply or Save request. The paired Notion code must be present and not protected,
 * and a protected entity id is refused whatever the pairing says.
 */
export function protectedPpRequest(ppCode: unknown, entityId: unknown): string | null {
  const code = ppBusinessCode(ppCode);
  if (code === null) return 'The paired Notion PP code is missing or not a PP code. Pair the Notion record again, then retry. Nothing was changed in Magento.';
  if (PROTECTED_PP_CODE_LIST.includes(code)) return protectedPpRefusal(code, 'the paired Notion record');
  const entity = typeof entityId === 'string' ? entityId : '';
  if (PROTECTED_PP_ENTITY_IDS.includes(entity)) {
    return `Refused: Magento entity ${entity} is a protected PP record (PP429 is uncertain and never replayed; PP601 is protected). Nothing was changed in Magento.`;
  }
  return null;
}

/**
 * The decision the `<pp-guard>` page copies make, written once here so the drift test can compare
 * them. The page refuses on the paired code, the record id in its own address, the form title or a
 * selected Attribute Set label, and refuses when the title (`undefined`) or every set label
 * (none, or all blank) cannot be read. It does not refuse a missing code: the background already did.
 */
export function protectedPpPageDecision(input: { ppCode?: unknown; entityId?: string; title?: string; attributeSets?: string[] }): boolean {
  const code = ppBusinessCode(input.ppCode);
  if (code !== null && PROTECTED_PP_CODE_LIST.includes(code)) return true;
  if (input.entityId !== undefined && PROTECTED_PP_ENTITY_IDS.includes(input.entityId)) return true;
  if (input.title === undefined || protectedPpCodeIn(input.title)) return true;
  const sets = input.attributeSets ?? [];
  if (!sets.some(label => label.trim() !== '')) return true;
  return sets.some(label => protectedPpCodeIn(label) !== null);
}
