import { defineConfig } from 'wxt';

// QA host default; the live/admin host belongs in extension settings later.
// Never commit secret admin paths or tokens.
export default defineConfig({
  srcDir: 'src',
  manifest: {
    name: 'BOG Helper',
    // Public key only: pins the extension ID so unpacked installs keep their
    // settings across updates. The private key stays outside the repository.
    key: 'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAtIVMc99ZzImka2DEmxn+jV7EXklnEX2+W1vp+itiPZHwZeYj/dLbO2hMvw+SZLMnEL/oED6ZbuGkE0UEOWEFeg+p/rBAkJWQjp1zzsoWCqFsQpQRGPFmKp5nrkj5QBYAJIEDmtqVir1+OeySQivHbdGeJTFCGE0KAMJ5RmAUXNUfJjdjP/kdfD+Ce5v2/0Cx0N/8ciLd8Vd9+3jpKGEc0m9u5AZ1SXeL23hwsK73dCSF5Jn8GEU+E0piBW2bvDspPKr6bi8hbc1o0teCiWCLkccPdIrOy4fMXFArlHootuqPzi0YNYV1XIfyF5gcMAmdmSf1ZFcOeLRYXnfQhF/vEQIDAQAB',
    description:
      'BestOfGifts admin helper: reads Notion fix data and assists Magento listing fixes.',
    permissions: [
      'alarms',
      'clipboardWrite',
      'storage',
      'sidePanel',
      'scripting',
      'tabs',
      'tabGroups',
      'downloads',
      'unlimitedStorage',
    ],
    host_permissions: [
      'https://api.notion.com/*',
      'http://127.0.0.1/*',
      'http://localhost/*',
      'https://bestofgifts.eu/*',
      'https://bestofgifts.es/*',
      'https://bestofgifts.fr/*',
      'https://bestofgifts-pt-qa.toogas.net/*',
      'https://bestofgifts.pt/*',
      // ROLY is read from roly.eu (sitemap + /model_<REF> pages). Only roly.es
      // was granted, so every catalogue check failed with "Failed to fetch".
      'https://roly.eu/*',
      'https://www.roly.eu/*',
      'https://roly.es/*',
      'https://www.roly.es/*',
      'https://roly.pt/*',
      'https://www.roly.pt/*',
      'https://rolymalta.com/*',
      // Makito product pages are read in a user-triggered browser tab so the
      // extension can collect the visible product gallery without bypassing
      // the site's automated-request restrictions.
      'https://makito.eu/*',
      'https://www.makito.eu/*',
      'https://makito.es/*',
      'https://www.makito.es/*',
      'https://makito.pt/*',
      'https://www.makito.pt/*',
      // Model bridge presets (OpenAI-compatible backends). Local servers are
      // covered by the localhost entries above; anything else is requested at
      // runtime from Model bridge settings (optional_host_permissions).
      'https://freebuff.com/*',
      'https://openrouter.ai/*',
      'https://api.groq.com/*',
      'https://generativelanguage.googleapis.com/*',
      'https://api.z.ai/*',
      'https://integrate.api.nvidia.com/*',
      'https://api.mistral.ai/*',
      'https://api.openai.com/*',
      // Drime Cloud API for BOG Studio image storage
      'https://app.drime.cloud/*',
    ],
    optional_host_permissions: ['https://*/*', 'http://*/*'],
    // The single UI-toolkit stylesheet, loaded as a <link> by ensureUi()
    // (src/ui/index.ts). Matches mirror the content script's admin hosts —
    // the sheet only ever loads on those pages.
    web_accessible_resources: [
      {
        resources: ['ui/toolkit.css'],
        matches: [
          'https://bestofgifts-pt-qa.toogas.net/*',
          'https://bestofgifts.pt/*',
          'https://bestofgifts.eu/*',
          'https://bestofgifts.es/*',
          'https://bestofgifts.fr/*',
        ],
      },
    ],
    icons: {
      16: 'icon/16.png',
      32: 'icon/32.png',
      48: 'icon/48.png',
      96: 'icon/96.png',
      128: 'icon/128.png',
    },
    action: {
      default_title: 'BOG Helper',
      default_icon: {
        16: 'icon/16.png',
        32: 'icon/32.png',
        48: 'icon/48.png',
        128: 'icon/128.png',
      },
    },
    side_panel: {
      default_path: 'sidepanel.html',
    },
    browser_specific_settings: {
      gecko: { id: 'bog-helper@bestofgifts' },
    },
  },
});
