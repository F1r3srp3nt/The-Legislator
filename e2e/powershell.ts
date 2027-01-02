import { execFileSync } from 'node:child_process';

/**
 * Runs a Windows PowerShell 5.1 command and returns its output. PSModulePath is dropped because
 * PowerShell 7 exports its own: started from there, 5.1 cannot load its built-in modules.
 */
export function powershell(command: string): string {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toLowerCase() !== 'psmodulepath'));
  return execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', command], { encoding: 'utf8', env }).trim();
}
export const quoted = (s: string) => `'${s.replace(/'/g, "''")}'`;
export const signatureStatus = (file: string) => powershell(`(Get-AuthenticodeSignature -LiteralPath ${quoted(file)}).Status`);
