import * as fs from 'fs';
import * as vscode from 'vscode';
import { loadModuleEnv } from './env';
import {
  ModuleDef,
  ModuleSelection,
  ModulesConfig,
  moduleCwdExists,
  orderModulesByStartAfter,
  resolveModuleCwd,
} from './modules';
import {
  RunnerSettings,
  resolveErpRoot,
  terminalNameFor,
} from './settings';

/** Terminal names we started (full name including prefix/suffix). */
const managedTerminalNames = new Set<string>();

/** Active naming settings for find/stop (updated on each start/stop call). */
let activeSettings: RunnerSettings | null = null;

function isWin(): boolean {
  return process.platform === 'win32';
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function q(arg: string): string {
  if (!/[\s"]/.test(arg)) return arg;
  return `"${arg.replace(/"/g, '\\"')}"`;
}

function nameOf(moduleId: string, settings: RunnerSettings): string {
  return terminalNameFor(moduleId, settings);
}

function findExistingTerminal(
  moduleId: string,
  settings: RunnerSettings,
): vscode.Terminal | undefined {
  const name = nameOf(moduleId, settings);
  return vscode.window.terminals.find((t) => t.name === name);
}

export function isModuleRunning(
  moduleId: string,
  settings: RunnerSettings,
): boolean {
  return !!findExistingTerminal(moduleId, settings);
}

export function getRunningStatus(
  moduleIds: string[],
  settings: RunnerSettings,
): Record<string, 'running' | 'stopped'> {
  const out: Record<string, 'running' | 'stopped'> = {};
  for (const id of moduleIds) {
    out[id] = isModuleRunning(id, settings) ? 'running' : 'stopped';
  }
  return out;
}

export function focusModuleTerminal(
  moduleId: string,
  settings: RunnerSettings,
): boolean {
  const t = findExistingTerminal(moduleId, settings);
  if (!t) return false;
  t.show(true);
  return true;
}

export async function softStopTerminal(
  moduleId: string,
  settings: RunnerSettings,
  waitMs?: number,
): Promise<boolean> {
  const existing = findExistingTerminal(moduleId, settings);
  const tName = nameOf(moduleId, settings);
  if (!existing) {
    managedTerminalNames.delete(tName);
    return false;
  }

  try {
    existing.show(false);
    existing.sendText('\u0003', false);
  } catch {
    // ignore
  }

  await sleep(waitMs ?? settings.softStopWaitMs);

  const still = findExistingTerminal(moduleId, settings);
  if (still) {
    still.dispose();
  }
  managedTerminalNames.delete(tName);
  return true;
}

function nestStartCommand(project: string, mode: string): string {
  if (mode === 'start') {
    return `npx nest start ${q(project)}`;
  }
  return `npx nest start ${q(project)} --watch`;
}

function nestBuildCommand(project: string): string {
  return `npx nest build ${q(project)}`;
}

function frontendCommand(): string {
  return 'npm start';
}

function buildShellLine(
  erpRoot: string,
  mod: ModuleDef,
  sel: ModuleSelection,
): { cwd: string; lines: string[] } {
  const cwd = resolveModuleCwd(erpRoot, mod);
  const lines: string[] = [];

  if (mod.kind === 'frontend') {
    lines.push(frontendCommand());
    return { cwd, lines };
  }

  if (mod.kind === 'custom') {
    if (sel.build === 'rebuild' && mod.customBuildCommand) {
      lines.push(mod.customBuildCommand);
    }
    if (!mod.customStartCommand) {
      throw new Error(
        `Module ${mod.id}: customStartCommand is required for kind=custom`,
      );
    }
    lines.push(mod.customStartCommand);
    return { cwd, lines };
  }

  const project = mod.nestProject || mod.id;
  if (sel.build === 'rebuild') {
    lines.push(nestBuildCommand(project));
  }
  lines.push(nestStartCommand(project, sel.mode));
  return { cwd, lines };
}

export async function startModule(
  mod: ModuleDef,
  sel: ModuleSelection,
  settings: RunnerSettings,
  options?: { forceRestart?: boolean; erpRoot?: string },
): Promise<{
  terminal?: vscode.Terminal;
  skippedAlreadyRunning: boolean;
  skippedMissingCwd?: boolean;
  envWarning?: string;
  cwdPath?: string;
}> {
  activeSettings = settings;
  const erpRoot = options?.erpRoot || resolveErpRoot(settings);
  if (!erpRoot) {
    throw new Error('No ERP root set. Open the erp workspace or set it in Settings.');
  }

  const cwdPath = resolveModuleCwd(erpRoot, mod);
  if (!moduleCwdExists(erpRoot, mod)) {
    return {
      skippedAlreadyRunning: false,
      skippedMissingCwd: true,
      cwdPath,
    };
  }

  if (!options?.forceRestart && isModuleRunning(mod.id, settings)) {
    managedTerminalNames.add(nameOf(mod.id, settings));
    return { skippedAlreadyRunning: true, cwdPath };
  }

  if (isModuleRunning(mod.id, settings)) {
    await softStopTerminal(mod.id, settings, Math.min(700, settings.softStopWaitMs));
  }

  const { cwd, lines } = buildShellLine(erpRoot, mod, sel);
  const envLoad = loadModuleEnv(cwd, sel.envFile);
  let envWarning: string | undefined;
  if (envLoad.missing && sel.envFile) {
    envWarning = `${mod.id}: env file not found (${envLoad.resolvedPath})`;
  }

  const termOptions: vscode.TerminalOptions = {
    name: nameOf(mod.id, settings),
    cwd,
    env: {
      ...envLoad.vars,
      ...(sel.envFile ? { INFURO_DEV_ENV_FILE: sel.envFile } : {}),
    },
  };
  if (settings.shellPath) {
    if (!fs.existsSync(settings.shellPath)) {
      throw new Error(`Custom shell not found: ${settings.shellPath}`);
    }
    termOptions.shellPath = settings.shellPath;
  }

  const term = vscode.window.createTerminal(termOptions);
  term.show(true);

  const joined = isWin() ? lines.join(' ; ') : lines.join(' && ');
  term.sendText(joined, true);
  managedTerminalNames.add(nameOf(mod.id, settings));
  return {
    terminal: term,
    skippedAlreadyRunning: false,
    envWarning,
    cwdPath,
  };
}

function enabledPairs(
  config: ModulesConfig,
  selections: ModuleSelection[],
): { mod: ModuleDef; sel: ModuleSelection }[] {
  const byId = new Map(config.modules.map((m) => [m.id, m]));
  const out: { mod: ModuleDef; sel: ModuleSelection }[] = [];
  for (const m of config.modules) {
    const sel = selections.find((s) => s.id === m.id);
    if (!sel) continue;
    const enabled = config.alwaysOn.includes(m.id) ? true : sel.enabled;
    if (!enabled) continue;
    const mod = byId.get(m.id);
    if (mod) out.push({ mod, sel: { ...sel, enabled: true } });
  }
  return out;
}

async function runInStartOrder(
  config: ModulesConfig,
  selections: ModuleSelection[],
  settings: RunnerSettings,
  fn: (mod: ModuleDef, sel: ModuleSelection) => Promise<void>,
): Promise<{ missingDepWarnings: string[] }> {
  const pairs = enabledPairs(config, selections);
  const enabledIds = pairs.map((p) => p.mod.id);
  // Prefer alwaysOn first in the seed list for stable roots
  const seed = [
    ...config.alwaysOn.filter((id) => enabledIds.includes(id)),
    ...enabledIds.filter((id) => !config.alwaysOn.includes(id)),
  ];

  let order: string[];
  let missingDepWarnings: string[] = [];

  if (settings.respectStartOrder) {
    const runningIds = new Set(
      config.modules
        .map((m) => m.id)
        .filter((id) => isModuleRunning(id, settings)),
    );
    const sorted = orderModulesByStartAfter(config.modules, seed, runningIds);
    order = sorted.order;
    missingDepWarnings = sorted.missingDepWarnings;
  } else {
    order = seed;
  }

  const byId = new Map(pairs.map((p) => [p.mod.id, p]));

  for (let i = 0; i < order.length; i++) {
    const id = order[i];
    const pair = byId.get(id);
    if (!pair) continue;
    await fn(pair.mod, pair.sel);
    if (settings.startDelayMs > 0 && i < order.length - 1) {
      await sleep(settings.startDelayMs);
    }
  }

  return { missingDepWarnings };
}

export async function startSelected(
  config: ModulesConfig,
  selections: ModuleSelection[],
  settings: RunnerSettings,
): Promise<{
  started: string[];
  alreadyRunning: string[];
  skippedMissing: string[];
  notSelected: string[];
  envWarnings: string[];
  depWarnings: string[];
  aborted?: string;
}> {
  const erpRoot = resolveErpRoot(settings);
  if (!erpRoot) {
    throw new Error('No ERP root set. Open the erp workspace or set it in Settings.');
  }

  const started: string[] = [];
  const alreadyRunning: string[] = [];
  const skippedMissing: string[] = [];
  const notSelected: string[] = [];
  const envWarnings: string[] = [];

  for (const m of config.modules) {
    const sel = selections.find((s) => s.id === m.id);
    const enabled = config.alwaysOn.includes(m.id) ? true : !!sel?.enabled;
    if (!enabled) notSelected.push(m.id);
  }

  // Pre-check missing when skipMissingFolders is false → abort
  if (!settings.skipMissingFolders) {
    const missing: string[] = [];
    for (const { mod } of enabledPairs(config, selections)) {
      if (!moduleCwdExists(erpRoot, mod)) {
        missing.push(`${mod.id} (${resolveModuleCwd(erpRoot, mod)})`);
      }
    }
    if (missing.length) {
      return {
        started: [],
        alreadyRunning: [],
        skippedMissing: missing,
        notSelected,
        envWarnings: [],
        depWarnings: [],
        aborted: `Missing folders (Start aborted): ${missing.join('; ')}`,
      };
    }
  }

  const { missingDepWarnings } = await runInStartOrder(
    config,
    selections,
    settings,
    async (mod, sel) => {
      const result = await startModule(mod, sel, settings, {
        forceRestart: false,
        erpRoot,
      });
      if (result.skippedMissingCwd) {
        skippedMissing.push(`${mod.id} (${result.cwdPath})`);
        return;
      }
      if (result.skippedAlreadyRunning) {
        alreadyRunning.push(mod.id);
      } else {
        started.push(mod.id);
      }
      if (result.envWarning) envWarnings.push(result.envWarning);
    },
  );

  return {
    started,
    alreadyRunning,
    skippedMissing,
    notSelected,
    envWarnings,
    depWarnings: missingDepWarnings,
  };
}

export async function restartSelected(
  config: ModulesConfig,
  selections: ModuleSelection[],
  settings: RunnerSettings,
): Promise<{
  restarted: string[];
  skippedMissing: string[];
  envWarnings: string[];
  depWarnings: string[];
  aborted?: string;
}> {
  const erpRoot = resolveErpRoot(settings);
  if (!erpRoot) {
    throw new Error('No ERP root set. Open the erp workspace or set it in Settings.');
  }

  const restarted: string[] = [];
  const skippedMissing: string[] = [];
  const envWarnings: string[] = [];

  if (!settings.skipMissingFolders) {
    const missing: string[] = [];
    for (const { mod } of enabledPairs(config, selections)) {
      if (!moduleCwdExists(erpRoot, mod)) {
        missing.push(`${mod.id} (${resolveModuleCwd(erpRoot, mod)})`);
      }
    }
    if (missing.length) {
      return {
        restarted: [],
        skippedMissing: missing,
        envWarnings: [],
        depWarnings: [],
        aborted: `Missing folders (Restart aborted): ${missing.join('; ')}`,
      };
    }
  }

  const { missingDepWarnings } = await runInStartOrder(
    config,
    selections,
    settings,
    async (mod, sel) => {
      const result = await startModule(mod, sel, settings, {
        forceRestart: true,
        erpRoot,
      });
      if (result.skippedMissingCwd) {
        skippedMissing.push(`${mod.id} (${result.cwdPath})`);
        return;
      }
      restarted.push(mod.id);
      if (result.envWarning) envWarnings.push(result.envWarning);
    },
  );

  return {
    restarted,
    skippedMissing,
    envWarnings,
    depWarnings: missingDepWarnings,
  };
}

export async function stopAllInfuroTerminals(
  knownModuleIds: string[],
  settings: RunnerSettings,
): Promise<number> {
  activeSettings = settings;
  let n = 0;
  for (const id of knownModuleIds) {
    if (await softStopTerminal(id, settings)) n++;
  }
  managedTerminalNames.clear();
  return n;
}

export async function stopSelected(
  config: ModulesConfig,
  selections: ModuleSelection[],
  settings: RunnerSettings,
): Promise<number> {
  let n = 0;
  for (const { mod } of enabledPairs(config, selections)) {
    if (isModuleRunning(mod.id, settings)) {
      if (await softStopTerminal(mod.id, settings)) n++;
    }
  }
  return n;
}
