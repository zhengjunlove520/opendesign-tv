import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { findExecutable, localPath } from '../executables.ts';

const run = promisify(execFile);

// The desktop app adds its versioned resources folder to its own PATH only.
// Query the current user's registered package without enumerating WindowsApps.
async function codexPackageLocation(): Promise<string> {
  if (process.platform !== 'win32') return '';
  const shell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const { stdout } = await run(shell, ['-NoProfile', '-NonInteractive', '-Command',
    "[Console]::OutputEncoding = [Text.Encoding]::UTF8; Get-AppxPackage -Name OpenAI.Codex | " +
    "Where-Object PackageFamilyName -eq 'OpenAI.Codex_2p2nqsd0c76g0' | Select-Object -First 1 -ExpandProperty InstallLocation",
  ], { windowsHide: true, timeout: 5000, maxBuffer: 16384 });
  return stdout;
}

export async function findBundledCodex(query = codexPackageLocation): Promise<string | null> {
  const directory = localPath((await query().catch(() => '')).trim());
  if (!directory) return null;
  return (await findExecutable([path.join(directory, 'app', 'resources', 'codex.exe')])) ?? null;
}
