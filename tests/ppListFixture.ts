// Shared fixtures for the PP list read tests. The session key is fake.
import { ppListResponse, type PpListPage } from '../src/entrypoints/background/ppList';

export const FAKE_KEY = 'feedc0ffee1234567890abcdef123456';
export const ADMIN = 'https://bestofgifts.pt/admin_fixture';
export const optionsJson = (faces: unknown[], items: unknown[]): string => JSON.stringify({ sub_options: { sub_options: faces }, sub_options_items: { sub_options_items: items } });
export const listItem = (id: number, label: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  attributesetcustomoptions_id: String(id), attribute_set_name: label, attribute_set_id: '479', option_title: 'Title ' + id,
  translations: '{"2":"Title EN"}',
  options: optionsJson([{ record_id: '0', key_id: 'f1', name: 'Frente', description: '{"2":"Front"}', sort: '1', store_view: '0' }],
    [{ record_id: '0', parent: 'f1', name: 'Laser', name_option: '12', sort: '1', store_view: '0' }]),
  actions: { edit: { href: `${ADMIN}/toogas_attributesetcustomoptions/attributesetcustomoptions/edit/attributesetcustomoptions_id/${id}/key/${FAKE_KEY}/`, label: 'Edit' } },
  ...extra,
});
/** A loaded admin page as REA saw it live: mage/apply has removed every x-magento-init script, so no update_url is left in the DOM. */
export const LIVE_ADMIN_DOM = '<!doctype html><body><script type="text/javascript">require(["mage/apply/main"]);</script><div id="anchor-content"></div></body>';
export const listRead =(pages: PpListPage[], extra: Record<string, unknown> = {}) => ({ state: 'read', pages, ...extra });
/** The background passes the host from the tab's own address; these tests use the production host. */
export const respond = (read: unknown, readAt = 1, host = 'bestofgifts.pt') => ppListResponse(read, readAt, host);
