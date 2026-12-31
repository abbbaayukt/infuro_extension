import * as fs from 'fs';
import * as path from 'path';

/** Minimal dotenv parser (KEY=VALUE, # comments, optional quotes). */
export function parseEnvFile(filePath: string): Record<string, string> {
  if (!fs.existsSync(filePath)) {
    return {};
  }
  const text = fs.readFileSync(filePath, 'utf8');
  const out: Record<string, string> = {};

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;

    const eq = line.indexOf('=');
    if (eq <= 0) continue;

    const key = line.slice(0, eq).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;

    let val = line.slice(eq + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    out[key] = val;
  }

  return out;
}

/**
 * Load env file relative to module cwd (or absolute).
 * Returns empty object if missing / unset — caller still starts the process.
 */
export function loadModuleEnv(
  cwd: string,
  envFile: string | null | undefined,
): { vars: Record<string, string>; resolvedPath: string | null; missing: boolean } {
  if (!envFile || !envFile.trim()) {
    return { vars: {}, resolvedPath: null, missing: false };
  }
  const resolved = path.isAbsolute(envFile)
    ? envFile
    : path.join(cwd, envFile);
  const missing = !fs.existsSync(resolved);
  return {
    vars: missing ? {} : parseEnvFile(resolved),
    resolvedPath: resolved,
    missing,
  };
}
