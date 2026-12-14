import { z } from 'zod';

export const PP_CATALOG_DATABASE = '417b6705-ae1f-81ba-bdfd-c46a86fe4b54';
export const PP_CATALOG_DATA_SOURCE = '431b6705-ae1f-83db-b71c-0739778f9e1a';
/**
 * Body readers join a table row's cells with " | ". A "|" inside a cell's own text is written as this
 * broken bar instead, so a row splits into its real cells; the table parser turns it back into "|".
 */
export const PP_CELL_PIPE = '\u00a6';
export const ppTableRow = (cells: readonly string[]): string => cells.map(cell => cell.replaceAll('|', PP_CELL_PIPE)).join(' | ');

export const PpCatalogDefinitionSchema = z.object({
  pageId: z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i),
  code: z.string(),
  name: z.string(),
  reviewStatus: z.string().nullable(),
  faces: z.array(z.string()).nullable(),
  options: z.array(z.string()).nullable(),
  techniques: z.array(z.string()).nullable(),
  faceCount: z.number().nullable(),
  locationCount: z.number().nullable(),
  body: z.array(z.string()),
  warnings: z.array(z.string()),
  lastEditedAt: z.string().nullable(),
});
export type PpCatalogDefinition = z.infer<typeof PpCatalogDefinitionSchema>;

export const PpCatalogResponseSchema = z.object({
  status: z.enum(['found', 'not-found', 'multiple', 'auth', 'access', 'network', 'partial', 'unavailable', 'invalid']),
  code: z.string(),
  checkedAt: z.string(),
  reason: z.string(),
  definition: PpCatalogDefinitionSchema.optional(),
}).refine(response => response.status !== 'found' || response.definition !== undefined);
export type PpCatalogResponse = z.infer<typeof PpCatalogResponseSchema>;

export const PpCatalogIndexRowSchema = z.object({
  pageId: PpCatalogDefinitionSchema.shape.pageId.nullable(),
  code: z.string().nullable(),
  name: z.string().nullable(),
  reviewStatus: z.string().nullable(),
  /** "Opções de personalização" (short names); null when unreadable, absent from older replies. */
  options: z.array(z.string()).nullable().optional(),
  /** Notion's last_edited_time, so an unchanged page body is not read again; absent from older replies. */
  lastEditedAt: z.string().nullable().optional(),
});
export type PpCatalogIndexRow = z.infer<typeof PpCatalogIndexRowSchema>;
export const PpCatalogIndexPageSchema = z.object({
  status: z.enum(['page', 'auth', 'access', 'network', 'unavailable', 'invalid']),
  rows: z.array(PpCatalogIndexRowSchema).max(100),
  hasMore: z.boolean(), nextCursor: z.string().nullable(),
  checkedAt: z.string(), reason: z.string(),
});
export type PpCatalogIndexPage = z.infer<typeof PpCatalogIndexPageSchema>;

/**
 * The New column of one v2 page, for the migration list. Read only. `newLines` are the column's
 * lines in body-line form (table rows as "a | b | c"), null when the page has no New column;
 * `pendencias` are the lines under its "Pendências técnicas" toggle, null when the toggle was not
 * found or could not be read completely. `partial` marks anything else left unread.
 */
export const PpMigrationDetailSchema = z.object({
  status: z.enum(['found', 'auth', 'access', 'network', 'unavailable', 'invalid']),
  pageId: z.string(),
  checkedAt: z.string(),
  reason: z.string(),
  newLines: z.array(z.string()).nullable(),
  pendencias: z.array(z.string()).nullable(),
  partial: z.boolean(),
});
export type PpMigrationDetail = z.infer<typeof PpMigrationDetailSchema>;

/** A supported edit record, never a storefront or create/duplicate route. */
export function ppCatalogEntity(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (!/^https:\/\/(bestofgifts\.(pt|eu|es|fr)|bestofgifts-pt-qa\.toogas\.net)$/.test(parsed.origin)) return null;
    return parsed.pathname.match(/\/toogas_attributesetcustomoptions\/attributesetcustomoptions\/edit\/attributesetcustomoptions_id\/(\d+)(?:\/|$)/)?.[1] ?? null;
  } catch { return null; }
}
