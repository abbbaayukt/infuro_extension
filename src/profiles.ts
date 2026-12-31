import * as vscode from 'vscode';
import { ModuleSelection, ModulesConfig, defaultSelections } from './modules';

export interface RunnerProfile {
  id: string;
  name: string;
  selections: ModuleSelection[];
}

const PROFILES_KEY = 'infuroDevRunner.profiles.v1';

function newId(): string {
  return `p_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export function loadProfiles(
  context: vscode.ExtensionContext,
): RunnerProfile[] {
  const raw = context.workspaceState.get<RunnerProfile[]>(PROFILES_KEY);
  return Array.isArray(raw) ? raw : [];
}

export async function saveProfiles(
  context: vscode.ExtensionContext,
  profiles: RunnerProfile[],
): Promise<void> {
  await context.workspaceState.update(PROFILES_KEY, profiles);
}

export async function upsertProfile(
  context: vscode.ExtensionContext,
  name: string,
  selections: ModuleSelection[],
  existingId?: string,
): Promise<RunnerProfile> {
  const profiles = loadProfiles(context);
  const trimmed = name.trim();
  if (!trimmed) {
    throw new Error('Profile name is required.');
  }

  if (existingId) {
    const idx = profiles.findIndex((p) => p.id === existingId);
    if (idx >= 0) {
      profiles[idx] = {
        ...profiles[idx],
        name: trimmed,
        selections: cloneSelections(selections),
      };
      await saveProfiles(context, profiles);
      return profiles[idx];
    }
  }

  const sameName = profiles.find(
    (p) => p.name.toLowerCase() === trimmed.toLowerCase(),
  );
  if (sameName) {
    sameName.selections = cloneSelections(selections);
    await saveProfiles(context, profiles);
    return sameName;
  }

  const created: RunnerProfile = {
    id: newId(),
    name: trimmed,
    selections: cloneSelections(selections),
  };
  profiles.push(created);
  await saveProfiles(context, profiles);
  return created;
}

export async function deleteProfile(
  context: vscode.ExtensionContext,
  id: string,
): Promise<boolean> {
  const profiles = loadProfiles(context);
  const next = profiles.filter((p) => p.id !== id);
  if (next.length === profiles.length) return false;
  await saveProfiles(context, next);
  return true;
}

export function applyProfileToSelections(
  config: ModulesConfig,
  profile: RunnerProfile,
): ModuleSelection[] {
  const defaults = defaultSelections(config);
  const byId = new Map(profile.selections.map((s) => [s.id, s]));
  return defaults.map((d) => {
    const prev = byId.get(d.id);
    if (!prev) {
      return { ...d, enabled: false };
    }
    const always = config.alwaysOn.includes(d.id);
    return {
      id: d.id,
      enabled: always ? true : !!prev.enabled,
      mode: prev.mode || d.mode,
      build: prev.build || d.build,
      envFile: prev.envFile !== undefined ? prev.envFile : d.envFile,
    };
  });
}

function cloneSelections(selections: ModuleSelection[]): ModuleSelection[] {
  return selections.map((s) => ({ ...s }));
}
