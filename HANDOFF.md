# BOG Studio: Handoff

Short verified state. Rules: [AGENTS.md](AGENTS.md). Commands and links:
[docs/REFERENCE.md](docs/REFERENCE.md). Older handoffs in `docs/shared/` are history.

## Current state (2026-12-04)

- Checkout `C:\Users\User\Videos\GGM\repos\bog-studio`, branch `experimental`.
- `experimental` pushed through `41cc055` (BOG Helper tool); the follow-up fixes from the user's
  real-PC tests are the next commit.
- **BOG Helper tool** (`41cc055` + fixes): `install.cmd` installs on first run, then opens a pt-PT
  menu (install or update, check, repair, rollback to any GitHub release or one of 3 local verified
  versions, remove, open folder). It places itself at `%LOCALAPPDATA%\BOG-Helper\BOG-Helper.cmd`
  (Win+R), self-updates from a verified `install.cmd` release asset when `# BOG-TOOL-VERSION` is
  higher, keeps `state.json`, a lock and `logs\bog-helper.log`. Check reads Chrome
  `Secure Preferences`/`Preferences` read-only: an entry counts only when its path holds a
  `manifest.json` (current Chrome stores unpacked installs name-less, Secure-only).
  `npm run test:install` (95 PowerShell tests, not in `npm test`). Reviewed three times.
- Step 2 (approved, not started): dashboard-only update notice (daily GitHub check, "Copiar
  comando" for Win+R, "Recarregar" self-reload). Needs `api.github.com` access.
- `main` at `dba3f42` (2026-11-06), protected, not promoted since. No version tags yet; the first
  release will be tag `0.2.2` (no `v`). Archive tags: `archive/experimental-2026-12-03`,
  `preservation/20261125/experimental-drime-integration`.
- Version in `package.json`: `0.2.1`.
- The Claude Code setup is commit `ce97ee1`.
- `2dbcf73`: the manifest `key` pins the extension ID to `eebpgbhafbgfielomiflmmogplbdoaeg`. The
  private key is outside the repo at `C:\Users\User\Videos\GGM\keys\bog-helper\` (back it up).
  Guide: `docs/shared/INSTALACAO-COLEGAS.md` (PT).
- Colleagues get `install.cmd` from a checkout or as a release asset, never from a raw GitHub link
  (the index stores LF; CRLF comes only on checkout).
- Sessions (sidebar `BOG_Studio`): Command Center (Opus, medium) with standing Coding (Sonnet,
  medium), Complex Coding (Opus, high), Reviewer (Opus, medium), Release (Opus, medium).
  `SendMessage` briefs and reports work both ways.

## Verified

2026-12-03, Node 22.23.5, this checkout (all exit 0):

- `npm test` 414/414 pass; `npm run typecheck` pass (lanes L1-L5, features F1-F5); `npm run check:ui`
  (G1-G6) pass; `npm run check:notion` pass; `npm run zip` builds
  `magento-helper-wxt-0.2.1-chrome.zip`, whose manifest contains the `key`.
- `install.cmd` in test mode (`BOG_TEST=1`, temp `LOCALAPPDATA`): `npm run test:install` 95/95.
- 2026-12-04, user's PC: real double-click, arrow-key menu, Verificar, Remover (names Profile 11
  when it loads BOG Helper), double Remove, "nenhuma versão publicada" header and install error.
- 2026-12-03, user in a new Chrome profile: test-mode install of 0.2.1 loaded with ID
  `eebpgbhafbgfielomiflmmogplbdoaeg`; update to a temp 0.2.1.1 build plus Reload kept the setting;
  `-Rollback` plus Reload returned to 0.2.1. pt-PT labels confirmed. The installer copies the
  `current` path to the clipboard for Load unpacked.
- CI green on `ce97ee1`, `c3479c1` and `2dbcf73`.
- GitHub: secret scanning and push protection on; the exposed Notion token was rotated; the four
  alerts are resolved as revoked.

## Not verified

- Authenticated Chrome/Magento behaviour and live Notion access.
- `install.cmd` downloading from a real GitHub release (none exists yet; double-click with no
  release correctly reports "no release"), and Chrome locking files.
- The PowerShell forms of the permission rules (they load; not exercised).

## Decisions

- 2026-12-03: `experimental` for all work, `main` for tested releases via PR + green `validate` +
  merge commit. Feature freeze lifted; Magento/Notion write changes, UI redesigns and broad refactors
  still need approval.
- 2026-12-03: repository stays public (owner decision).
- 2026-12-03: Claude Code Command Center with standing specialists (Coding, Complex Coding,
  Reviewer, Release); release tags `n.n.n` without `v`; the handoff lives in this root file.
- 2026-12-03: colleagues install with a script (option A), Chrome only, into
  `%LOCALAPPDATA%\BOG-Helper\`; they receive only `install.cmd`; guide in Portuguese for now. Chrome
  Web Store (unlisted) may come later and would change the ID once more.
- `.codex/` stays for Codex; `docs/shared/AGENT-WORKFLOW.md` and `AGENT-CHATS.md` are history.
- PP429 uncertain (never replay); PP601 protected.

## Open decisions

- Whether CI attaches the ZIP (and `install.cmd`, `.sha256`) to releases automatically (Release, CI
  change needs approval).
- A project specialist (Magento/PP) later, if needed.
- Retire the old installs in the frozen checkout (`chrome-installs/`) once the installer is piloted.
- Triage of 17 npm vulnerabilities.
- Notion update: BOG Studio home and the AI Setup handoff page are stale.

## Next actions

1. User: authenticated read-only checks (Magento UI, Resolver, Disable to Enable), see
   `docs/shared/RELEASE-WORKFLOW.md`.
2. Release: first promotion (PR to `main`, version `0.2.2`, tag `0.2.2`, GitHub release with the ZIP).
3. User: run `install.cmd` by double-click against release `0.2.2` (real GitHub download).
4. One colleague, then everyone.
