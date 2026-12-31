import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import {
  ModuleSelection,
  ModulesConfig,
  getCwdStatusMap,
  loadModulesConfig,
  loadSavedSelections,
  resetSelectionsFromConfig,
  resolveModuleCwd,
  saveSelections,
} from './modules';
import {
  applyProfileToSelections,
  deleteProfile,
  loadProfiles,
  RunnerProfile,
  upsertProfile,
} from './profiles';
import {
  focusModuleTerminal,
  getRunningStatus,
  restartSelected,
  startSelected,
  stopAllInfuroTerminals,
  stopSelected,
} from './runner';
import {
  RunnerSettings,
  detectWorkspaceRoot,
  loadSettings,
  resolveErpRoot,
  rootLooksLikeInfuro,
  saveSettings,
} from './settings';

export class InfuroDevViewProvider implements vscode.WebviewViewProvider {
  public static readonly viewType = 'infuroDevRunner.panel';

  private view?: vscode.WebviewView;
  private config!: ModulesConfig;
  private selections: ModuleSelection[] = [];
  private profiles: RunnerProfile[] = [];
  private settings!: RunnerSettings;
  private statusTimer?: ReturnType<typeof setInterval>;
  private appliedDefaultProfile = false;

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly extensionUri: vscode.Uri,
  ) {
    this.settings = loadSettings(context);
    void this.reload(false);
  }

  dispose(): void {
    if (this.statusTimer) {
      clearInterval(this.statusTimer);
      this.statusTimer = undefined;
    }
  }

  /** Reload config from disk. fromDefaults=true resets ticks; false keeps them. */
  async reload(fromDefaults = false): Promise<void> {
    try {
      this.config = loadModulesConfig(this.context.extensionPath);
      this.profiles = loadProfiles(this.context);
      this.settings = loadSettings(this.context);
      if (fromDefaults) {
        this.selections = await resetSelectionsFromConfig(
          this.context,
          this.config,
        );
      } else {
        this.selections = loadSavedSelections(this.context, this.config);
      }
      this.postState();
    } catch (e: any) {
      vscode.window.showErrorMessage(
        `Infuro Dev: failed to reload config — ${e?.message || e}`,
      );
    }
  }

  resolveWebviewView(
    webviewView: vscode.WebviewView,
    _context: vscode.WebviewViewResolveContext,
    _token: vscode.CancellationToken,
  ): void {
    this.view = webviewView;
    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [this.extensionUri],
    };
    webviewView.webview.html = this.getHtml();
    webviewView.webview.onDidReceiveMessage(async (msg) => {
      await this.onMessage(msg);
    });
    void this.maybeApplyDefaultProfile().then(() => {
      this.postState();
      this.startStatusPolling();
    });
  }

  private async maybeApplyDefaultProfile(): Promise<void> {
    if (this.appliedDefaultProfile) return;
    this.appliedDefaultProfile = true;
    const id = this.settings.defaultProfileId;
    if (!id) return;
    const profile = this.profiles.find((p) => p.id === id);
    if (!profile) return;
    this.selections = applyProfileToSelections(this.config, profile);
    await saveSelections(this.context, this.selections);
  }

  refreshStatus(): void {
    if (!this.view || !this.config) return;
    const root = resolveErpRoot(this.settings);
    const ids = this.config.modules.map((m) => m.id);
    this.view.webview.postMessage({
      type: 'status',
      running: getRunningStatus(ids, this.settings),
      cwdStatus: getCwdStatusMap(root, this.config.modules),
    });
  }

  private startStatusPolling(): void {
    if (this.statusTimer) clearInterval(this.statusTimer);
    this.refreshStatus();
    this.statusTimer = setInterval(() => this.refreshStatus(), 2000);
  }

  private postState(): void {
    if (!this.config) return;
    const root = resolveErpRoot(this.settings);
    this.view?.webview.postMessage({
      type: 'state',
      alwaysOn: this.config.alwaysOn,
      modules: this.config.modules,
      selections: this.selections,
      profiles: this.profiles.map((p) => ({ id: p.id, name: p.name })),
      settings: this.settings,
      detectedRoot: detectWorkspaceRoot() || '',
      effectiveRoot: root || '',
      running: getRunningStatus(
        this.config.modules.map((m) => m.id),
        this.settings,
      ),
      cwdStatus: getCwdStatusMap(root, this.config.modules),
    });
  }

  private async onMessage(msg: any): Promise<void> {
    switch (msg?.type) {
      case 'ready':
        this.postState();
        break;
      case 'update': {
        const next = msg.selections as ModuleSelection[];
        if (!Array.isArray(next)) return;
        this.selections = next.map((s) => ({
          ...s,
          enabled: this.config.alwaysOn.includes(s.id) ? true : !!s.enabled,
        }));
        await saveSelections(this.context, this.selections);
        break;
      }
      case 'start':
        await this.start();
        break;
      case 'restart':
        await this.restart();
        break;
      case 'stop':
        await this.stop();
        break;
      case 'stopSelected':
        await this.stopOnlySelected();
        break;
      case 'reloadConfig':
        await this.reload(false);
        vscode.window.showInformationMessage(
          'Infuro Dev: config reloaded (selections kept).',
        );
        break;
      case 'resetDefaults':
        await this.reload(true);
        vscode.window.showInformationMessage(
          'Infuro Dev: selections reset to config defaults.',
        );
        break;
      case 'editConfig':
        await vscode.commands.executeCommand('infuroDevRunner.openConfig');
        break;
      case 'focusTerminal':
        if (typeof msg.id === 'string') {
          if (!focusModuleTerminal(msg.id, this.settings)) {
            vscode.window.showInformationMessage(
              `Infuro Dev: no terminal for ${msg.id}`,
            );
          }
        }
        break;
      case 'openCwd':
        await this.openCwd(String(msg.id || ''));
        break;
      case 'openEnv':
        await this.openEnv(String(msg.id || ''));
        break;
      case 'applyProfile':
        await this.applyProfile(String(msg.id || ''));
        break;
      case 'saveProfile':
        await this.saveProfileAs();
        break;
      case 'deleteProfile':
        await this.deleteProfileById(String(msg.id || ''));
        break;
      case 'browseRoot':
        await this.browseRoot();
        break;
      case 'useWorkspaceRoot': {
        const detected = detectWorkspaceRoot() || '';
        this.settings = await saveSettings(this.context, {
          ...this.settings,
          erpRoot: detected,
        });
        this.postState();
        break;
      }
      case 'saveSettings':
        await this.persistSettings(msg.settings);
        break;
      default:
        break;
    }
  }

  private async persistSettings(raw: Partial<RunnerSettings>): Promise<void> {
    const next = await saveSettings(this.context, {
      ...this.settings,
      ...raw,
    });
    this.settings = next;
    const root = resolveErpRoot(next);
    if (root && !rootLooksLikeInfuro(root)) {
      vscode.window.showWarningMessage(
        `Infuro Dev: root does not look like an erp folder (${root}). You can still use it.`,
      );
    } else {
      vscode.window.showInformationMessage('Infuro Dev: settings saved.');
    }
    this.postState();
  }

  private async browseRoot(): Promise<void> {
    const picked = await vscode.window.showOpenDialog({
      canSelectFiles: false,
      canSelectFolders: true,
      canSelectMany: false,
      openLabel: 'Use as ERP root',
      defaultUri: this.settings.erpRoot
        ? vscode.Uri.file(this.settings.erpRoot)
        : vscode.workspace.workspaceFolders?.[0]?.uri,
    });
    if (!picked?.[0]) return;
    this.settings = await saveSettings(this.context, {
      ...this.settings,
      erpRoot: picked[0].fsPath,
    });
    this.postState();
  }

  private async openCwd(id: string): Promise<void> {
    const mod = this.config.modules.find((m) => m.id === id);
    if (!mod) return;
    const root = resolveErpRoot(this.settings);
    if (!root) {
      vscode.window.showErrorMessage('Infuro Dev: set ERP root in Settings first.');
      return;
    }
    const cwd = resolveModuleCwd(root, mod);
    if (!fs.existsSync(cwd)) {
      vscode.window.showWarningMessage(`Infuro Dev: folder missing: ${cwd}`);
      return;
    }
    await vscode.commands.executeCommand(
      'revealFileInOS',
      vscode.Uri.file(cwd),
    );
  }

  private async openEnv(id: string): Promise<void> {
    const mod = this.config.modules.find((m) => m.id === id);
    const sel = this.selections.find((s) => s.id === id);
    if (!mod) return;
    const envRel = sel?.envFile ?? mod.envFile;
    if (!envRel) {
      vscode.window.showInformationMessage(
        `Infuro Dev: ${id} has no env file configured.`,
      );
      return;
    }
    const root = resolveErpRoot(this.settings);
    if (!root) {
      vscode.window.showErrorMessage('Infuro Dev: set ERP root in Settings first.');
      return;
    }
    const cwd = resolveModuleCwd(root, mod);
    const full = path.isAbsolute(envRel) ? envRel : path.join(cwd, envRel);
    if (!fs.existsSync(full)) {
      vscode.window.showWarningMessage(`Infuro Dev: env file missing: ${full}`);
      return;
    }
    const doc = await vscode.workspace.openTextDocument(full);
    await vscode.window.showTextDocument(doc, { preview: true });
  }

  private async applyProfile(id: string): Promise<void> {
    const profile = this.profiles.find((p) => p.id === id);
    if (!profile) {
      vscode.window.showWarningMessage('Infuro Dev: profile not found.');
      return;
    }
    this.selections = applyProfileToSelections(this.config, profile);
    await saveSelections(this.context, this.selections);
    this.postState();
    vscode.window.showInformationMessage(
      `Infuro Dev: applied profile “${profile.name}”.`,
    );
  }

  private async saveProfileAs(): Promise<void> {
    const name = await vscode.window.showInputBox({
      title: 'Save Infuro Dev profile',
      prompt: 'Profile name (same name overwrites)',
      placeHolder: 'e.g. Sales stack',
      validateInput: (v) => (v.trim() ? undefined : 'Name required'),
    });
    if (!name) return;
    try {
      const saved = await upsertProfile(this.context, name, this.selections);
      this.profiles = loadProfiles(this.context);
      this.postState();
      vscode.window.showInformationMessage(
        `Infuro Dev: saved profile “${saved.name}”.`,
      );
    } catch (e: any) {
      vscode.window.showErrorMessage(`Infuro Dev: ${e?.message || e}`);
    }
  }

  private async deleteProfileById(id: string): Promise<void> {
    if (!id) return;
    const profile = this.profiles.find((p) => p.id === id);
    if (!profile) return;
    const ok = await vscode.window.showWarningMessage(
      `Delete profile “${profile.name}”?`,
      { modal: true },
      'Delete',
    );
    if (ok !== 'Delete') return;
    await deleteProfile(this.context, id);
    this.profiles = loadProfiles(this.context);
    if (this.settings.defaultProfileId === id) {
      this.settings = await saveSettings(this.context, {
        ...this.settings,
        defaultProfileId: '',
      });
    }
    this.postState();
    vscode.window.showInformationMessage(
      `Infuro Dev: deleted profile “${profile.name}”.`,
    );
  }

  async start(): Promise<void> {
    try {
      const result = await startSelected(
        this.config,
        this.selections,
        this.settings,
      );
      if (result.aborted) {
        vscode.window.showErrorMessage(`Infuro Dev: ${result.aborted}`);
        this.refreshStatus();
        return;
      }
      const parts: string[] = [];
      if (result.started.length) parts.push(`started ${result.started.join(', ')}`);
      if (result.alreadyRunning.length) {
        parts.push(`already running: ${result.alreadyRunning.join(', ')}`);
      }
      if (result.skippedMissing.length) {
        parts.push(`skipped missing: ${result.skippedMissing.join(', ')}`);
      }
      if (!parts.length) parts.push('nothing new to start');
      vscode.window.showInformationMessage(`Infuro Dev: ${parts.join(' · ')}`);
      for (const w of [...result.envWarnings, ...result.depWarnings]) {
        vscode.window.showWarningMessage(`Infuro Dev: ${w}`);
      }
      this.refreshStatus();
    } catch (e: any) {
      vscode.window.showErrorMessage(`Infuro Dev: ${e?.message || e}`);
    }
  }

  async restart(): Promise<void> {
    try {
      const result = await restartSelected(
        this.config,
        this.selections,
        this.settings,
      );
      if (result.aborted) {
        vscode.window.showErrorMessage(`Infuro Dev: ${result.aborted}`);
        this.refreshStatus();
        return;
      }
      vscode.window.showInformationMessage(
        result.restarted.length
          ? `Infuro Dev: restarted ${result.restarted.join(', ')}`
          : 'Infuro Dev: no checked modules to restart.',
      );
      if (result.skippedMissing.length) {
        vscode.window.showWarningMessage(
          `Infuro Dev: skipped missing: ${result.skippedMissing.join(', ')}`,
        );
      }
      for (const w of [...result.envWarnings, ...result.depWarnings]) {
        vscode.window.showWarningMessage(`Infuro Dev: ${w}`);
      }
      this.refreshStatus();
    } catch (e: any) {
      vscode.window.showErrorMessage(`Infuro Dev: ${e?.message || e}`);
    }
  }

  async stop(): Promise<void> {
    const ids = this.config.modules.map((m) => m.id);
    const n = await stopAllInfuroTerminals(ids, this.settings);
    vscode.window.showInformationMessage(
      n
        ? `Infuro Dev: stopped ${n} terminal(s).`
        : 'Infuro Dev: no Infuro terminals to stop.',
    );
    this.refreshStatus();
  }

  async stopOnlySelected(): Promise<void> {
    const n = await stopSelected(this.config, this.selections, this.settings);
    vscode.window.showInformationMessage(
      n
        ? `Infuro Dev: stopped ${n} selected terminal(s).`
        : 'Infuro Dev: no selected running terminals to stop.',
    );
    this.refreshStatus();
  }

  private getHtml(): string {
    const csp = [
      "default-src 'none'",
      "style-src 'unsafe-inline'",
      "script-src 'unsafe-inline'",
    ].join('; ');

    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="${csp}" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Infuro Dev</title>
  <style>
    :root {
      --fg: var(--vscode-foreground);
      --muted: var(--vscode-descriptionForeground);
      --border: var(--vscode-widget-border, #444);
      --input: var(--vscode-input-background);
      --btn: var(--vscode-button-background);
      --btnFg: var(--vscode-button-foreground);
      --btn2: var(--vscode-button-secondaryBackground);
      --btn2Fg: var(--vscode-button-secondaryForeground);
      --run: var(--vscode-testing-iconPassed, #3fb950);
      --warn: var(--vscode-editorWarning-foreground, #d29922);
      --stop: var(--vscode-descriptionForeground);
      --tab: var(--vscode-tab-inactiveBackground, transparent);
      --tabActive: var(--vscode-tab-activeBackground, transparent);
    }
    body {
      padding: 8px;
      font-family: var(--vscode-font-family);
      font-size: 12px;
      color: var(--fg);
      background: transparent;
    }
    .tabs { display: flex; gap: 4px; margin-bottom: 10px; }
    .tab {
      background: var(--tab); color: var(--fg); border: 1px solid var(--border);
      padding: 4px 10px; cursor: pointer; border-radius: 2px 2px 0 0;
    }
    .tab.active { background: var(--tabActive); font-weight: 600; border-bottom-color: transparent; }
    .panel { display: none; }
    .panel.active { display: block; }
    h2 { font-size: 13px; margin: 0 0 8px; font-weight: 600; }
    .hint { color: var(--muted); margin-bottom: 10px; line-height: 1.35; }
    .actions, .bulk, .profiles, .form-row {
      display: flex; flex-wrap: wrap; gap: 6px; align-items: center;
      margin-bottom: 10px;
    }
    .bulk, .profiles {
      padding: 6px 8px;
      border: 1px solid var(--border);
      border-radius: 4px;
    }
    .bulk label, .profiles label, .form-row label { color: var(--muted); font-size: 11px; }
    .form-row { margin-bottom: 8px; }
    .form-row label { min-width: 120px; display: inline-block; }
    .form-row input[type="text"], .form-row input[type="number"], .form-row select {
      flex: 1; min-width: 140px; max-width: none;
    }
    button {
      border: none; padding: 5px 10px; cursor: pointer;
      border-radius: 2px; font-size: 12px;
    }
    button.primary { background: var(--btn); color: var(--btnFg); }
    button.secondary { background: var(--btn2); color: var(--btn2Fg); }
    button.linkish {
      background: none; border: none; padding: 0 4px; margin: 0;
      color: var(--muted); cursor: pointer; font-size: 10px; text-decoration: underline;
    }
    table { width: 100%; border-collapse: collapse; }
    th, td {
      text-align: left; padding: 4px 2px;
      border-bottom: 1px solid var(--border); vertical-align: middle;
    }
    th { color: var(--muted); font-weight: 500; font-size: 11px; }
    select, input[type="text"], input[type="number"] {
      width: 100%; max-width: 110px; background: var(--input); color: var(--fg);
      border: 1px solid var(--border); border-radius: 2px; padding: 2px 4px; font-size: 11px;
    }
    .bulk select, .profiles select, .form-row select, .form-row input { max-width: 180px; width: auto; }
    input[type="checkbox"] { margin: 0; }
    .port { color: var(--muted); font-size: 10px; }
    .mod-link {
      background: none; border: none; padding: 0; margin: 0;
      color: var(--fg); cursor: pointer; text-align: left; font: inherit;
      text-decoration: underline; text-underline-offset: 2px;
    }
    .badge {
      display: inline-block; font-size: 10px; padding: 1px 6px;
      border-radius: 8px; border: 1px solid var(--border); white-space: nowrap;
      margin-right: 2px;
    }
    .badge.running { color: var(--run); border-color: var(--run); }
    .badge.stopped { color: var(--stop); opacity: 0.85; }
    .badge.missing { color: var(--warn); border-color: var(--warn); }
    .root-path { font-size: 11px; word-break: break-all; color: var(--muted); margin: -4px 0 8px; }
    details.section {
      border: 1px solid var(--border);
      border-radius: 4px;
      padding: 6px 8px;
      margin-bottom: 10px;
    }
    details.section > summary {
      cursor: pointer;
      font-weight: 600;
      font-size: 11px;
      color: var(--muted);
      user-select: none;
    }
    details.section[open] > summary { margin-bottom: 8px; }
    .sub-row {
      display: flex; flex-wrap: wrap; gap: 6px; align-items: center;
      margin-bottom: 6px;
    }
    .sub-row:last-child { margin-bottom: 0; }
    .sub-row label { color: var(--muted); font-size: 11px; }
    .field-help { color: var(--muted); font-size: 10px; width: 100%; margin-top: -2px; }
  </style>
</head>
<body>
  <div class="tabs">
    <button type="button" class="tab active" data-tab="modules">Modules</button>
    <button type="button" class="tab" data-tab="settings">Settings</button>
  </div>

  <div id="panel-modules" class="panel active">
    <div class="actions">
      <button class="primary" id="btnStart" title="Start checked modules that are not already running">Start selected</button>
      <button class="secondary" id="btnRestart" title="Stop then start checked modules">Restart</button>
      <button class="secondary" id="btnStopSelected" title="Send Ctrl+C then close checked terminals">Stop selected</button>
      <button class="secondary" id="btnStop" title="Stop all Infuro terminals">Stop all</button>
    </div>

    <div class="profiles">
      <label>Saved profile</label>
      <select id="profileSelect"><option value="">—</option></select>
      <button class="secondary" id="btnApplyProfile" type="button" title="Load this profile's ticks and modes">Apply</button>
      <button class="secondary" id="btnSaveProfile" type="button" title="Save current ticks as a named profile">Save…</button>
      <button class="secondary" id="btnDeleteProfile" type="button" title="Delete selected profile">Delete</button>
    </div>

    <details class="section">
      <summary>Bulk select &amp; run options</summary>
      <div class="sub-row">
        <label>Checkboxes:</label>
        <button class="secondary" id="btnSelectNone" type="button" title="Uncheck all modules">Clear all</button>
        <button class="secondary" id="btnInvert" type="button" title="Flip checked and unchecked modules">Flip</button>
      </div>
      <div class="sub-row">
        <label>Mode:</label>
        <select id="bulkMode" title="watch = auto-reload on save, start = run once, serve = frontend">
          <option value="">—</option>
          <option value="watch">watch</option>
          <option value="start">start</option>
          <option value="serve">serve</option>
        </select>
        <label>Build:</label>
        <select id="bulkBuild" title="skip = start directly, rebuild = run nest build first">
          <option value="">—</option>
          <option value="skip">skip</option>
          <option value="rebuild">rebuild</option>
        </select>
        <button class="secondary" id="btnApplySelected" type="button" title="Apply mode/build only to checked rows">Apply to checked</button>
        <button class="secondary" id="btnApplyAll" type="button" title="Apply mode/build to every row">Apply to all</button>
      </div>
    </details>

    <details class="section">
      <summary>Config file</summary>
      <div class="sub-row">
        <button class="secondary" id="btnEdit" title="Open .vscode/infuro-modules.json">Edit config</button>
        <button class="secondary" id="btnReloadConfig" title="Re-read config file and keep your current ticks">Reload (keep ticks)</button>
        <button class="secondary" id="btnResetDefaults" title="Re-read config file and reset ticks to defaultEnabled">Reset defaults</button>
      </div>
    </details>

    <table>
      <thead>
        <tr>
          <th>Run</th>
          <th>Status</th>
          <th>Module</th>
          <th>Mode</th>
          <th>Build</th>
          <th>Env</th>
        </tr>
      </thead>
      <tbody id="rows"></tbody>
    </table>
  </div>

  <div id="panel-settings" class="panel">
    <h2>Settings</h2>
    <div class="hint">Stored per workspace. ERP root is the base folder for frontend, backend, etc.</div>
    <div class="form-row">
      <label>ERP root</label>
      <input type="text" id="setErpRoot" placeholder="Absolute path" />
      <button class="secondary" id="btnBrowseRoot" type="button">Browse…</button>
      <button class="secondary" id="btnUseWorkspace" type="button">Use open workspace</button>
    </div>
    <div class="root-path" id="effectiveRootHint"></div>
    <div class="form-row">
      <label>Terminal prefix</label>
      <input type="text" id="setPrefix" placeholder="e.g. infuro-" />
    </div>
    <div class="form-row">
      <label>Terminal suffix</label>
      <input type="text" id="setSuffix" placeholder="e.g. -dev" />
    </div>
    <div class="form-row">
      <label>Soft-stop wait (ms)</label>
      <input type="number" id="setSoftStop" min="0" max="60000" />
    </div>
    <div class="form-row">
      <label>Start delay (ms)</label>
      <input type="number" id="setStartDelay" min="0" max="60000" />
    </div>
    <div class="form-row">
      <label>Default profile</label>
      <select id="setDefaultProfile"><option value="">— none —</option></select>
    </div>
    <div class="form-row">
      <label>Custom shell</label>
      <input type="text" id="setShell" placeholder="(VS Code default)" />
      <div class="field-help">Optional shell executable path (e.g. pwsh.exe). Leave blank for VS Code default.</div>
    </div>
    <div class="form-row">
      <label>Respect start order</label>
      <input type="checkbox" id="setRespectOrder" />
      <div class="field-help">Honor startAfter in config (e.g. auth before other Nest apps). Already-running deps are treated as satisfied.</div>
    </div>
    <div class="form-row">
      <label>Skip missing folders</label>
      <input type="checkbox" id="setSkipMissing" />
      <div class="field-help">When checked, missing module folders are skipped with a warning instead of aborting Start.</div>
    </div>
    <div class="actions">
      <button class="primary" id="btnSaveSettings" type="button">Save settings</button>
    </div>
  </div>

  <script>
    const vscode = acquireVsCodeApi();
    let alwaysOn = [];
    let modules = [];
    let selections = [];
    let profiles = [];
    let settings = {};
    let running = {};
    let cwdStatus = {};
    let activeTab = 'modules';

    const rowsEl = document.getElementById('rows');
    const profileSelect = document.getElementById('profileSelect');

    document.querySelectorAll('.tab').forEach(btn => {
      btn.onclick = () => {
        activeTab = btn.getAttribute('data-tab');
        document.querySelectorAll('.tab').forEach(t => t.classList.toggle('active', t === btn));
        document.querySelectorAll('.panel').forEach(p => {
          p.classList.toggle('active', p.id === 'panel-' + activeTab);
        });
      };
    });

    document.getElementById('btnStart').onclick = () => vscode.postMessage({ type: 'start' });
    document.getElementById('btnRestart').onclick = () => vscode.postMessage({ type: 'restart' });
    document.getElementById('btnStopSelected').onclick = () => vscode.postMessage({ type: 'stopSelected' });
    document.getElementById('btnStop').onclick = () => vscode.postMessage({ type: 'stop' });
    document.getElementById('btnEdit').onclick = () => vscode.postMessage({ type: 'editConfig' });
    document.getElementById('btnReloadConfig').onclick = () => vscode.postMessage({ type: 'reloadConfig' });
    document.getElementById('btnResetDefaults').onclick = () => vscode.postMessage({ type: 'resetDefaults' });
    document.getElementById('btnApplyProfile').onclick = () => {
      const id = profileSelect.value;
      if (id) vscode.postMessage({ type: 'applyProfile', id });
    };
    document.getElementById('btnSaveProfile').onclick = () => vscode.postMessage({ type: 'saveProfile' });
    document.getElementById('btnDeleteProfile').onclick = () => {
      const id = profileSelect.value;
      if (id) vscode.postMessage({ type: 'deleteProfile', id });
    };
    document.getElementById('btnBrowseRoot').onclick = () => vscode.postMessage({ type: 'browseRoot' });
    document.getElementById('btnUseWorkspace').onclick = () => vscode.postMessage({ type: 'useWorkspaceRoot' });
    document.getElementById('btnSaveSettings').onclick = () => {
      vscode.postMessage({
        type: 'saveSettings',
        settings: {
          erpRoot: document.getElementById('setErpRoot').value.trim(),
          terminalNamePrefix: document.getElementById('setPrefix').value,
          terminalNameSuffix: document.getElementById('setSuffix').value,
          softStopWaitMs: Number(document.getElementById('setSoftStop').value),
          startDelayMs: Number(document.getElementById('setStartDelay').value),
          defaultProfileId: document.getElementById('setDefaultProfile').value,
          shellPath: document.getElementById('setShell').value.trim(),
          respectStartOrder: document.getElementById('setRespectOrder').checked,
          skipMissingFolders: document.getElementById('setSkipMissing').checked,
        }
      });
    };

    document.getElementById('btnSelectNone').onclick = () => {
      for (const s of selections) {
        if (!alwaysOn.includes(s.id)) s.enabled = false;
      }
      emitUpdate(); render();
    };
    document.getElementById('btnInvert').onclick = () => {
      for (const s of selections) {
        if (!alwaysOn.includes(s.id)) s.enabled = !s.enabled;
      }
      emitUpdate(); render();
    };

    document.getElementById('btnApplySelected').onclick = () => applyModeBuild(true);
    document.getElementById('btnApplyAll').onclick = () => applyModeBuild(false);

    function selFor(id) { return selections.find(s => s.id === id); }
    function moduleModes(m) {
      return (m.modes && m.modes.length) ? m.modes : (m.kind === 'frontend' ? ['serve'] : ['watch', 'start']);
    }
    function moduleBuilds(m) {
      return (m.builds && m.builds.length) ? m.builds : ['skip', 'rebuild'];
    }

    function applyModeBuild(selectedOnly) {
      const mode = document.getElementById('bulkMode').value;
      const build = document.getElementById('bulkBuild').value;
      if (!mode && !build) return;
      for (const m of modules) {
        const s = selFor(m.id);
        if (!s) continue;
        if (selectedOnly && !(s.enabled || alwaysOn.includes(m.id))) continue;
        if (mode) {
          const modes = moduleModes(m);
          if (modes.includes(mode)) s.mode = mode;
          else if (m.kind === 'frontend' && modes.includes('serve')) s.mode = 'serve';
        }
        if (build && moduleBuilds(m).includes(build)) s.build = build;
      }
      emitUpdate(); render();
    }

    function emitUpdate() {
      vscode.postMessage({ type: 'update', selections });
    }

    function fillProfileSelects() {
      const keep = profileSelect.value;
      const defKeep = document.getElementById('setDefaultProfile').value || (settings.defaultProfileId || '');
      profileSelect.innerHTML = '<option value="">—</option>';
      const defSel = document.getElementById('setDefaultProfile');
      defSel.innerHTML = '<option value="">— none —</option>';
      for (const p of profiles) {
        const o1 = document.createElement('option');
        o1.value = p.id; o1.textContent = p.name;
        if (p.id === keep) o1.selected = true;
        profileSelect.appendChild(o1);
        const o2 = document.createElement('option');
        o2.value = p.id; o2.textContent = p.name;
        if (p.id === defKeep) o2.selected = true;
        defSel.appendChild(o2);
      }
    }

    function fillSettingsForm() {
      document.getElementById('setErpRoot').value = settings.erpRoot || '';
      document.getElementById('setPrefix').value = settings.terminalNamePrefix || '';
      document.getElementById('setSuffix').value = settings.terminalNameSuffix || '';
      document.getElementById('setSoftStop').value = settings.softStopWaitMs ?? 900;
      document.getElementById('setStartDelay').value = settings.startDelayMs ?? 0;
      document.getElementById('setShell').value = settings.shellPath || '';
      document.getElementById('setRespectOrder').checked = settings.respectStartOrder !== false;
      document.getElementById('setSkipMissing').checked = settings.skipMissingFolders !== false;
      fillProfileSelects();
    }

    function render() {
      rowsEl.innerHTML = '';
      for (const m of modules) {
        const s = selFor(m.id) || {
          id: m.id, enabled: !!m.defaultEnabled,
          mode: m.defaultMode || 'watch', build: m.defaultBuild || 'skip',
          envFile: m.envFile || null
        };
        const locked = alwaysOn.includes(m.id);
        const isRun = running[m.id] === 'running';
        const cwd = cwdStatus[m.id] || { ok: true, path: '' };
        const tr = document.createElement('tr');
        const modes = moduleModes(m);
        const builds = moduleBuilds(m);
        const modeOpts = modes.map(x =>
          '<option value="' + x + '"' + (s.mode === x ? ' selected' : '') + '>' + x + '</option>'
        ).join('');
        const buildOpts = builds.map(x =>
          '<option value="' + x + '"' + (s.build === x ? ' selected' : '') + '>' + x + '</option>'
        ).join('');
        const envVal = s.envFile == null ? '' : s.envFile;
        const port = m.port != null ? '<div class="port">:' + m.port + '</div>' : '';
        let badges = isRun
          ? '<span class="badge running">running</span>'
          : '<span class="badge stopped">stopped</span>';
        if (!cwd.ok) {
          badges += '<span class="badge missing" title="' + (cwd.path || '').replace(/"/g, '&quot;') + '">missing</span>';
        }
        const after = (m.startAfter && m.startAfter.length)
          ? '<div class="port">after: ' + m.startAfter.join(', ') + '</div>' : '';

        tr.innerHTML =
          '<td><input type="checkbox" data-id="' + m.id + '" data-k="enabled"' +
            (s.enabled || locked ? ' checked' : '') + (locked ? ' disabled' : '') + ' /></td>' +
          '<td>' + badges + '</td>' +
          '<td><button type="button" class="mod-link" data-focus="' + m.id + '">' + m.label + '</button>' +
            port + after +
            '<div><button type="button" class="linkish" data-cwd="' + m.id + '">Folder</button>' +
            '<button type="button" class="linkish" data-env="' + m.id + '">Env</button></div></td>' +
          '<td><select data-id="' + m.id + '" data-k="mode"' + (modes.length <= 1 ? ' disabled' : '') + '>' + modeOpts + '</select></td>' +
          '<td><select data-id="' + m.id + '" data-k="build"' + (builds.length <= 1 ? ' disabled' : '') + '>' + buildOpts + '</select></td>' +
          '<td><input type="text" data-id="' + m.id + '" data-k="envFile" value="' +
            envVal.replace(/"/g, '&quot;') + '" placeholder="(default)" /></td>';
        rowsEl.appendChild(tr);
      }
      rowsEl.querySelectorAll('input, select').forEach(el => el.addEventListener('change', onField));
      rowsEl.querySelectorAll('[data-focus]').forEach(el => {
        el.addEventListener('click', () => vscode.postMessage({ type: 'focusTerminal', id: el.getAttribute('data-focus') }));
      });
      rowsEl.querySelectorAll('[data-cwd]').forEach(el => {
        el.addEventListener('click', () => vscode.postMessage({ type: 'openCwd', id: el.getAttribute('data-cwd') }));
      });
      rowsEl.querySelectorAll('[data-env]').forEach(el => {
        el.addEventListener('click', () => vscode.postMessage({ type: 'openEnv', id: el.getAttribute('data-env') }));
      });
    }

    function onField(ev) {
      const el = ev.target;
      const id = el.getAttribute('data-id');
      const k = el.getAttribute('data-k');
      const s = selFor(id);
      if (!s) return;
      if (k === 'enabled') s.enabled = alwaysOn.includes(id) ? true : !!el.checked;
      else if (k === 'mode') s.mode = el.value;
      else if (k === 'build') s.build = el.value;
      else if (k === 'envFile') s.envFile = el.value.trim() ? el.value.trim() : null;
      emitUpdate();
    }

    window.addEventListener('message', (event) => {
      const msg = event.data;
      if (msg.type === 'state') {
        alwaysOn = msg.alwaysOn || [];
        modules = msg.modules || [];
        selections = msg.selections || [];
        profiles = msg.profiles || [];
        settings = msg.settings || {};
        running = msg.running || {};
        cwdStatus = msg.cwdStatus || {};
        document.getElementById('effectiveRootHint').textContent =
          'Effective root: ' + (msg.effectiveRoot || '(not set)') +
          (msg.detectedRoot ? ' · detected: ' + msg.detectedRoot : '');
        fillSettingsForm();
        render();
      } else if (msg.type === 'status') {
        running = msg.running || {};
        cwdStatus = msg.cwdStatus || cwdStatus;
        render();
      }
    });

    vscode.postMessage({ type: 'ready' });
  </script>
</body>
</html>`;
  }
}
