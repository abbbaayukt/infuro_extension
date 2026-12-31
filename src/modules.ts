import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { detectWorkspaceRoot } from './settings';

export type ModuleKind = 'frontend' | 'nest' | 'custom';
export type BuildChoice = 'skip' | 'rebuild';

export interface ModuleDef {
  id: string;
  label: string;
  kind: ModuleKind;
  nestProject?: string;
  cwd: string;
  envFile?: string | null;
  port?: number;
  defaultEnabled?: boolean;
  defaultMode?: string;
  defaultBuild?: BuildChoice;
  modes?: string[];
  builds?: BuildChoice[];
  customStartCommand?: string;
  customBuildCommand?: string;
  /** Start these module ids first (among the enabled set for this run). */
  startAfter?: string[];
}

export interface ModulesConfig {
  version?: number;
  alwaysOn: string[];
  modules: ModuleDef[];
}

export interface ModuleSelection {
  id: string;
  enabled: boolean;
  mode: string;
  build: BuildChoice;
  envFile: string | null;
}

const WORKSPACE_CONFIG_REL = path.join('.vscode', 'infuro-modules.json');
/** Bumped so old "frontend/auth always on" saved ticks are discarded once. */
const STATE_KEY = 'infuroDevRunner.selections.v2';

export function getWorkspaceRoot(): string | undefined {
  return detectWorkspaceRoot();
}

export function getWorkspaceConfigPath(): string | undefined {
  const root = getWorkspaceRoot();
  return root ? path.join(root, WORKSPACE_CONFIG_REL) : undefined;
}

function readJsonFile<T>(filePath: string): T {
  return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T;
}

/** Ensure `.vscode/infuro-modules.json` exists (copy from extension defaults). */
export function ensureWorkspaceConfig(extensionPath: string): string {
  const root = getWorkspaceRoot();
  if (!root) {
    throw new Error('Open the Infuro ERP workspace folder first.');
  }
  const target = path.join(root, WORKSPACE_CONFIG_REL);
  const dir = path.dirname(target);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  if (!fs.existsSync(target)) {
    const def = path.join(extensionPath, 'config', 'modules.default.json');
    fs.copyFileSync(def, target);
  }
  return target;
}

export function loadModulesConfig(extensionPath: string): ModulesConfig {
  const configPath = ensureWorkspaceConfig(extensionPath);
  const raw = readJsonFile<ModulesConfig>(configPath);
  const alwaysOn = Array.isArray(raw.alwaysOn) ? raw.alwaysOn : [];
  const modules = Array.isArray(raw.modules) ? raw.modules : [];
  return { version: raw.version ?? 1, alwaysOn, modules };
}

export function defaultSelections(config: ModulesConfig): ModuleSelection[] {
  return config.modules.map((m) => ({
    id: m.id,
    enabled: config.alwaysOn.includes(m.id) ? true : !!m.defaultEnabled,
    mode: m.defaultMode || (m.kind === 'frontend' ? 'serve' : 'watch'),
    build: (m.defaultBuild || 'skip') as BuildChoice,
    envFile: m.envFile ?? null,
  }));
}

export function loadSavedSelections(
  context: vscode.ExtensionContext,
  config: ModulesConfig,
): ModuleSelection[] {
  const defaults = defaultSelections(config);
  const saved = context.workspaceState.get<ModuleSelection[]>(STATE_KEY);
  if (!saved?.length) {
    return defaults;
  }
  const byId = new Map(saved.map((s) => [s.id, s]));
  return defaults.map((d) => {
    const prev = byId.get(d.id);
    if (!prev) return d;
    const always = config.alwaysOn.includes(d.id);
    return {
      id: d.id,
      enabled: always ? true : prev.enabled,
      mode: prev.mode || d.mode,
      build: prev.build || d.build,
      envFile: prev.envFile !== undefined ? prev.envFile : d.envFile,
    };
  });
}

export async function saveSelections(
  context: vscode.ExtensionContext,
  selections: ModuleSelection[],
): Promise<void> {
  await context.workspaceState.update(STATE_KEY, selections);
}

/** Drop saved ticks and rebuild from config `defaultEnabled` / defaults. */
export async function resetSelectionsFromConfig(
  context: vscode.ExtensionContext,
  config: ModulesConfig,
): Promise<ModuleSelection[]> {
  const selections = defaultSelections(config);
  await saveSelections(context, selections);
  return selections;
}

export function resolveModuleCwd(erpRoot: string, mod: ModuleDef): string {
  return path.join(erpRoot, mod.cwd);
}

export function moduleCwdExists(erpRoot: string, mod: ModuleDef): boolean {
  const cwd = resolveModuleCwd(erpRoot, mod);
  try {
    return fs.existsSync(cwd) && fs.statSync(cwd).isDirectory();
  } catch {
    return false;
  }
}

export function getCwdStatusMap(
  erpRoot: string | undefined,
  modules: ModuleDef[],
): Record<string, { ok: boolean; path: string }> {
  const out: Record<string, { ok: boolean; path: string }> = {};
  for (const m of modules) {
    const p = erpRoot ? resolveModuleCwd(erpRoot, m) : path.join(m.cwd);
    out[m.id] = {
      ok: erpRoot ? moduleCwdExists(erpRoot, m) : false,
      path: p,
    };
  }
  return out;
}

/**
 * Topological order of enabled module ids using startAfter.
 * Deps that are already running are treated as satisfied (no warning).
 * Missing deps that are neither enabled nor running → ignored (caller may warn).
 * Cycle → throws.
 */
export function orderModulesByStartAfter(
  modules: ModuleDef[],
  enabledIds: string[],
  alreadyRunningIds?: Set<string>,
): { order: string[]; missingDepWarnings: string[] } {
  const enabled = new Set(enabledIds);
  const running = alreadyRunningIds ?? new Set<string>();
  const byId = new Map(modules.map((m) => [m.id, m]));
  const missingDepWarnings: string[] = [];

  const deps = new Map<string, string[]>();
  for (const id of enabledIds) {
    const mod = byId.get(id);
    const raw = Array.isArray(mod?.startAfter) ? mod!.startAfter! : [];
    const filtered: string[] = [];
    for (const d of raw) {
      if (enabled.has(d)) {
        filtered.push(d);
      } else if (running.has(d)) {
        // Already running — dependency is satisfied, no need to select or warn.
      } else if (byId.has(d)) {
        missingDepWarnings.push(
          `${id}: startAfter "${d}" is not selected or running (ignored)`,
        );
      } else {
        missingDepWarnings.push(
          `${id}: startAfter "${d}" is unknown (ignored)`,
        );
      }
    }
    deps.set(id, filtered);
  }

  const order: string[] = [];
  const visiting = new Set<string>();
  const done = new Set<string>();

  function visit(id: string): void {
    if (done.has(id)) return;
    if (visiting.has(id)) {
      throw new Error(`Circular startAfter dependency involving "${id}"`);
    }
    visiting.add(id);
    for (const d of deps.get(id) || []) {
      visit(d);
    }
    visiting.delete(id);
    done.add(id);
    order.push(id);
  }

  // Stable: alwaysOn-ish preference already in enabledIds order for roots
  for (const id of enabledIds) {
    visit(id);
  }

  return { order, missingDepWarnings };
}
