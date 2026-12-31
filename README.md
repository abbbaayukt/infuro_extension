# Infuro Dev Runner (VS Code Extension)

VS Code sidebar extension to start, stop, and manage Infuro ERP frontend and NestJS backend modules — one terminal per module — with profiles, configurable settings, env file injection, and dependency-aware start ordering.

- **Version:** `0.4.0`
- **Publisher:** `infuro`
- **VS Code engine:** `^1.85.0`
- **License:** `UNLICENSED`

## Features

- **Modules tab** — tick services to run, with live `running` / `stopped` / missing-folder badges and quick **Folder** / **Env** links per row.
- **Settings tab** — configure ERP root, terminal name prefix/suffix, soft-stop wait time, start delay, custom shell path, default profile, missing-folder behavior, and start-order enforcement.
- **Profiles** — save, apply, and delete named checkbox/mode/build/env presets.
- **`startAfter` ordering** — topological start ordering (e.g., NestJS apps start after `auth`). Already-running dependencies are treated as satisfied; unselected dependencies log a warning; circular dependencies abort startup.
- **Bulk select** — None / Invert / Select kind / Only this kind.
- **Apply mode/build** — batch-apply `watch`/`start`/`serve` and `skip`/`rebuild` to selected rows or all rows.
- **Env file loading** — parses each module's `.env` file (`KEY=VALUE`, `#` comments, optional quotes) and injects its variables into that module's terminal process along with `INFURO_DEV_ENV_FILE`.
- **Safer stop** — sends `Ctrl+C` (`\u0003`), waits `softStopWaitMs`, and then disposes the terminal if it is still open.
- **Reload config vs Reset defaults** — reload `.vscode/infuro-modules.json` while keeping your current ticks, or reset selections back to `defaultEnabled`.
- **File watcher** — automatically reloads config when `.vscode/infuro-modules.json` is created or modified.

## Prerequisites

- **VS Code** `1.85.0` or newer
- **Node.js** and `npm` (for building/packaging the extension and running ERP modules)

## Installation

### Install from VSIX (Recommended for the team)

Share `dist/infuro-dev-runner.vsix`. Teammates can install it via:

- **UI:** Extensions view → `…` → **Install from VSIX…** → select `infuro-dev-runner.vsix`
- **CLI:**
  ```powershell
  code --install-extension path\to\infuro-dev-runner.vsix
  ```

Then run **Developer: Reload Window**, open your **`erp`** workspace, and click the **Infuro Dev** icon in the Activity Bar.

If the opened workspace folder is not the ERP root, set **Settings → ERP root** in the extension panel.

### Build & Package from Source

```powershell
cd path\to\infuro-dev-runner
npm install
npm run package
```

This compiles TypeScript into `out/` and packages `dist/infuro-dev-runner.vsix`.

## Commands

Available from the Command Palette and the **Infuro Dev** view title bar:

| Command ID | Title | Description |
|---|---|---|
| `infuroDevRunner.open` | `Infuro Dev: Open Runner` | Focuses the Infuro Dev sidebar panel |
| `infuroDevRunner.startSelected` | `Infuro Dev: Start Selected Modules` | Starts all enabled modules in start order |
| `infuroDevRunner.stopAll` | `Infuro Dev: Stop All Modules` | Soft-stops all running Infuro module terminals |
| `infuroDevRunner.reloadConfig` | `Infuro Dev: Reload Modules Config` | Reloads `.vscode/infuro-modules.json` (keeps ticks) |
| `infuroDevRunner.openConfig` | `Infuro Dev: Edit Modules Config` | Ensures and opens `.vscode/infuro-modules.json` |

## Usage

1. Open **Infuro Dev** in the Activity Bar.
2. In **Settings**, confirm the **ERP root** and optional terminal name prefix/suffix (e.g., `infuro-` + `auth` → `infuro-auth`).
3. In **Modules**, tick the modules you need — or use bulk select / a saved **Profile**.
4. Optionally pick a **Mode** / **Build** option and click **Apply to selected** (or all).
5. Click **Start selected**. Terminals are opened one per module, honoring `startAfter` and `startDelayMs`.
6. Use **Reload config** after editing `.vscode/infuro-modules.json` to keep your current selections, or **Reset defaults** to restore `defaultEnabled`.

## Settings Reference

Stored in VS Code `workspaceState` (`infuroDevRunner.settings.v1`):

| Setting | Default | Description |
|---|---|---|
| `erpRoot` | `""` | Override ERP workspace root; empty auto-detects the workspace folder |
| `terminalNamePrefix` | `""` | Prefix prepended to each module's terminal name |
| `terminalNameSuffix` | `""` | Suffix appended to each module's terminal name |
| `softStopWaitMs` | `900` | Wait time (ms, `0–60000`) between `Ctrl+C` and disposing the terminal |
| `startDelayMs` | `0` | Delay (ms, `0–60000`) between launching consecutive modules |
| `defaultProfileId` | `""` | Optional default profile ID |
| `shellPath` | `""` | Optional custom shell executable path for module terminals |
| `skipMissingFolders` | `true` | Skip modules whose `cwd` is missing (`false` aborts start/restart) |
| `respectStartOrder` | `true` | Respect `startAfter` dependency ordering when starting/restarting |

## Configuration (`.vscode/infuro-modules.json`)

On activation, the extension ensures `.vscode/infuro-modules.json` exists in your ERP workspace (copying from `config/modules.default.json` if missing).

### Schema fields

- `version` — config version number (default: `1`)
- `alwaysOn` — array of module IDs that cannot be disabled (default: `[]`)
- `modules[]` — list of modules:
  - `id` *(required)* — unique module identifier
  - `label` *(required)* — display name in the sidebar
  - `kind` *(required)* — `"frontend"` | `"nest"` | `"custom"`
  - `cwd` *(required)* — working directory relative to ERP root
  - `nestProject` — NestJS project name for `kind: "nest"` (defaults to `id`)
  - `envFile` — path relative to `cwd` (or absolute), or `null`
  - `port` — default port number
  - `defaultEnabled` — whether checked by default
  - `defaultMode` — `"serve"` (frontend) or `"watch"` / `"start"` (nest)
  - `defaultBuild` — `"skip"` | `"rebuild"`
  - `modes` / `builds` — allowed options shown in the UI
  - `customStartCommand` / `customBuildCommand` — commands for `kind: "custom"`
  - `startAfter` — array of module IDs that must start before this module

### Example: `startAfter`

```json
{
  "id": "sales",
  "kind": "nest",
  "cwd": "backend",
  "startAfter": ["auth"]
}
```

To add a new module, append an entry to `modules` in `.vscode/infuro-modules.json` and click **Reload config**.

## Environment Files

The extension does **not** use a `.env` file of its own. Instead, each module loads the `envFile` defined in `.vscode/infuro-modules.json` relative to its `cwd`:

- Missing env files are ignored with a warning (the module still starts).
- Loaded variables are passed directly into the terminal's `env`.
- When `envFile` is set, `INFURO_DEV_ENV_FILE` is also added to the terminal environment.

## Default Modules & Ports

Defaults match `frontend/proxy.conf.json` and `apps/*/.env.*`:

| ID | Label | Kind | `cwd` | Port | `envFile` (relative to `cwd`) | Default Enabled | `startAfter` |
|---|---|---|---|---|---|---|---|
| `frontend` | Frontend (Angular) | `frontend` | `frontend` | — | `null` | `false` | — |
| `auth` | Auth | `nest` | `backend` | 3000 | `apps/auth/.env.auth` | `false` | — |
| `crm` | CRM | `nest` | `backend` | 3001 | `apps/crm/.env.crm` | `false` | `auth` |
| `inventory` | Inventory | `nest` | `backend` | 3002 | `apps/inventory/.env.inventory` | `true` | `auth` |
| `accounting` | Accounting | `nest` | `backend` | 3003 | `apps/accounting/.env.accounting` | `true` | `auth` |
| `hrm` | HRM | `nest` | `backend` | 3004 | `apps/hrm/.env.hrm` | `false` | `auth` |
| `sales` | Sales | `nest` | `backend` | 3005 | `apps/sales/.env.sales` | `true` | `auth` |
| `smart-hub` | Smart Hub | `nest` | `backend` | 3007 | `apps/smart-hub/.env.smart-hub` | `true` | `auth` |
| `integrations` | Integrations | `nest` | `backend` | 3009 | `apps/integrations/.env.integrations` | `false` | `auth` |
| `mfg` | Manufacturing | `nest` | `backend` | 3011 | `apps/mfg/.env.mfg` | `false` | `auth` |
| `procurement` | Procurement | `nest` | `backend` | 3012 | `apps/procurement/.env.procurement` | `true` | `auth` |
| `project` | Project | `nest` | `backend` | 3013 | `null` | `false` | `auth` |
| `education` | Education | `nest` | `backend` | 3014 | `null` | `false` | `auth` |

## NPM Scripts

| Script | Command | Description |
|---|---|---|
| `compile` | `tsc -p ./` | Compile TypeScript source to `out/` |
| `watch` | `tsc -watch -p ./` | Watch and recompile on changes |
| `vscode:prepublish` | `npm run compile` | Pre-publish build hook |
| `package` | `npm run compile && ... && vsce package --allow-missing-repository --out dist/infuro-dev-runner.vsix` | Build and package the `.vsix` archive |

## Notes

- Workspace artifacts ignored by Git include `node_modules/`, `out/`, `dist/`, `*.vsix`, and `.env` / `.env.*` (keeping `.env.example` allowed).
- Terminals are intentionally left running when the extension deactivates.
