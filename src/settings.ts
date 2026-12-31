import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';

export interface RunnerSettings {
  /** Absolute path used as base for module cwd values. Empty = detect workspace. */
  erpRoot: string;
  terminalNamePrefix: string;
  terminalNameSuffix: string;
  softStopWaitMs: number;
  startDelayMs: number;
  /** Profile id to apply once when the panel first opens; empty = none. */
  defaultProfileId: string;
  /** Optional shell executable for createTerminal; empty = VS Code default. */
  shellPath: string;
  /** If true, skip modules whose cwd is missing; if false, abort the whole Start. */
  skipMissingFolders: boolean;
  /** If true, honor startAfter ordering; if false, start in plain list order. */
  respectStartOrder: boolean;
}

const SETTINGS_KEY = 'infuroDevRunner.settings.v1';

export const DEFAULT_SETTINGS: RunnerSettings = {
  erpRoot: '',
  terminalNamePrefix: '',
  terminalNameSuffix: '',
  softStopWaitMs: 900,
  startDelayMs: 0,
  defaultProfileId: '',
  shellPath: '',
  skipMissingFolders: true,
  respectStartOrder: true,
};

export function loadSettings(
  context: vscode.ExtensionContext,
): RunnerSettings {
  const raw = context.workspaceState.get<Partial<RunnerSettings>>(SETTINGS_KEY);
  return normalizeSettings({ ...DEFAULT_SETTINGS, ...(raw || {}) });
}

export async function saveSettings(
  context: vscode.ExtensionContext,
  settings: RunnerSettings,
): Promise<RunnerSettings> {
  const next = normalizeSettings(settings);
  await context.workspaceState.update(SETTINGS_KEY, next);
  return next;
}

export function normalizeSettings(
  s: Partial<RunnerSettings>,
): RunnerSettings {
  return {
    erpRoot: (s.erpRoot ?? '').trim(),
    terminalNamePrefix: s.terminalNamePrefix ?? '',
    terminalNameSuffix: s.terminalNameSuffix ?? '',
    softStopWaitMs: clampInt(s.softStopWaitMs, 0, 60_000, 900),
    startDelayMs: clampInt(s.startDelayMs, 0, 60_000, 0),
    defaultProfileId: (s.defaultProfileId ?? '').trim(),
    shellPath: (s.shellPath ?? '').trim(),
    skipMissingFolders: s.skipMissingFolders !== false,
    respectStartOrder: s.respectStartOrder !== false,
  };
}

function clampInt(
  v: unknown,
  min: number,
  max: number,
  fallback: number,
): number {
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

/** Prefer folder that has infuro-modules.json, else frontend+backend, else first folder. */
export function detectWorkspaceRoot(): string | undefined {
  const folders = vscode.workspace.workspaceFolders;
  if (!folders?.length) return undefined;

  for (const f of folders) {
    const p = f.uri.fsPath;
    if (fs.existsSync(path.join(p, '.vscode', 'infuro-modules.json'))) {
      return p;
    }
  }
  for (const f of folders) {
    const p = f.uri.fsPath;
    if (
      fs.existsSync(path.join(p, 'frontend')) &&
      fs.existsSync(path.join(p, 'backend'))
    ) {
      return p;
    }
  }
  return folders[0].uri.fsPath;
}

/** Effective ERP root: settings override, else detected workspace. */
export function resolveErpRoot(settings: RunnerSettings): string | undefined {
  if (settings.erpRoot) {
    return settings.erpRoot;
  }
  return detectWorkspaceRoot();
}

export function terminalNameFor(
  moduleId: string,
  settings: RunnerSettings,
): string {
  return `${settings.terminalNamePrefix}${moduleId}${settings.terminalNameSuffix}`;
}

export function rootLooksLikeInfuro(root: string): boolean {
  if (!root || !fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
    return false;
  }
  return (
    fs.existsSync(path.join(root, '.vscode', 'infuro-modules.json')) ||
    fs.existsSync(path.join(root, 'frontend')) ||
    fs.existsSync(path.join(root, 'backend'))
  );
}
