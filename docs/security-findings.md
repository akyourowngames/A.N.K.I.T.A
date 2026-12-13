# Desktop security findings — 2026-12-13

Scope: audit of the Ankita desktop app (Electron main process `desktop/electron`,
preload, `src/` tool host, local servers). Statuses reflect the cleanup shipped
with this record. This is an internal engineering record, not user-facing copy.

## Fixed in this pass

1. **Duplicate legacy auto-approve path (high).** A second approval bypass
   (`AUTO_APPROVE` env/config in `src/core/config.mjs`, read by
   `src/core/tool-host.mjs` and `src/automation/daemon.mjs`) could skip the
   permission-mode matrix. Removed; the session grant ("Always allow", CLI
   `--yes`) now routes through `effectiveMode()` in
   `desktop/shared/permissions.mjs`, so there is exactly one decision function.
   Engine-side reads in `desktop/electron/engine.mjs` were removed with it.
2. **IPC channels without sender validation (medium-high).** `window:action`,
   `island:action`, `open-external`, `app:action` and `update:action` accepted
   calls from any renderer. All now use `assertOwnSender()`
   (`desktop/electron/ipc-guard.mjs`): only the main window and the island,
   top frame only. `engine:invoke` shares the same helper.

## Open — documented, not changed

3. **Plaintext API keys on disk (medium).** Provider keys live in
   `<userData>/settings.json`, `CONFIG_DIR/config.env`, `auth.json`,
   `channels.json`, `companion-capture.json` (POSIX mode 0600, ignored on
   Windows). The Browser vault itself is OS-encrypted (DPAPI/Keychain/libsecret)
   and is the model to follow. Fix would be an OS-vault migration for provider
   keys; larger change, separate decision.
4. **Auto-mode shell check is textual (medium).** In Auto mode `run_command`
   skips approval unless the command string names an absolute path outside the
   workspace (`src/core/permission-policy.mjs` `commandEscapesWorkspace`).
   `..\..\`, `%USERPROFILE%`, `cd / ...`, and pipelines bypass the heuristic.
   Auto is not a filesystem boundary for shell commands; document it as such or
   move enforcement into the job launcher.
5. **Island window lacks navigation guards (medium).** The main window denies
   navigation and new windows; the island does not. It loads only local files,
   but injected content could open a real child window. Mirror the main window
   guards.
6. **No default-session permission handler (medium).** Electron grants renderer
   permission requests by default; the main window can request media,
   notifications, etc. A scoped allowlist (microphone only, for voice) needs a
   product decision first because voice capture paths differ by provider.
7. **`http:` allowed for custom API bases (low-medium).** `normalizeApiBase`
   accepts plain `http://`, which would send a provider key in cleartext.
   Restrict non-loopback bases to https.
8. **Aux executables shipped unsigned (medium).** `tunnel-client.exe` and
   `cloudflared.exe` are excluded from publisher signing; the base electron-
   builder config is unsigned unless the Azure signing overlay is enabled.
   Releases rely on electron-updater checksums plus whatever signature CI
   produced.

## Explicit non-goals (user decision)

- MCP server commands and the computer-use driver intentionally execute
  renderer-supplied commands after the UI shows the exact command. Left as-is.
- Composio pagination/protocol and the Browser vault design are unchanged.

## Verified strengths worth preserving

- All app windows: `contextIsolation`, `sandbox`, `nodeIntegration:false`,
  no remote/webview, scheme-filtered `openExternal`.
- Browser vault: OS encryption only, no bespoke KDF, origin-scoped records,
  passwords never returned to the model.
- Phone pairing: pinned self-signed TLS, SHA-256-hashed bearer tokens,
  timing-safe compare, rate limits; Android client pins the certificate.
- Workspace containment: realpath/symlink checks, code-signing-safe
  subprocess launches (`shell:false` everywhere), SHA-pinned tunnel helper.
- Secret scrubber at persistence boundaries.
