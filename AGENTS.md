# Send2Me (Rust App) — Project Rules & Directives

*Last synced: 2026-12-06*

## 1. Architecture & Scope
- **Monorepo Workspace**: Rust core crates (`crates/`) + Tauri v2 desktop app (`apps/desktop/` with React + Vite + Tailwind + `src-tauri/`).
- Direct 100% private P2P file transfer and live folder sync across devices with zero cloud bottlenecks.
- Local secrets, signing keys, and ship automation live in `apps/desktop/.env.local`, `apps/desktop/.tauri/`, and `scripts/{ship,deploy-base,check-files}.mjs` (ignored by git, packed in `send2me-vault.enc`).

## 2. Build, Versioning & Push Policy
- **Strict Single-Digit Decimal Versioning**: `0.0.1` -> `0.0.9` -> `0.1.0` -> `0.9.9` -> `1.0.0`.
- **Silent OTA Updates**: Pure binary handoff with zero patch-notes popups, atomic NTFS shadow swap, and autonomous rollback.
- **No Unrequested Production Builds or Pushes**: Never run `ship.mjs`, full `tauri build`, or `git push` without explicit user permission.

## 3. Vault & Fresh Clone Decrypt Directive (`send2me-vault.enc`)
- On a fresh clone, check whether `apps/desktop/.env.local`, `apps/desktop/.tauri/`, and `scripts/ship.mjs` exist. If missing, **do NOT invent placeholder secrets** — immediately tell the user: *"Vault detected (`send2me-vault.enc`). Enter your vault password to unlock the workspace."*
- Run `node scripts/vault.mjs unpack --pass "<password>"` only with the password the user provides (never guess). If decryption fails, relay the vault defense response (`"Nice try... go get a life."` on Attempt 1/2; `"Nice try, hacker... go get a life."` if Attempt 2/2 scrambles the vault).
- `npm run vault:pack` / `npm run vault:unpack` / `npm run vault:status` manages `send2me-vault.enc` (AES-256-GCM + scrypt `N=65536`). Whenever `.env*`, `.tauri/`, `scripts/`, or `AGENTS.md` change, re-pack via `npm run vault:pack`.
