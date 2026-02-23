/**
 * SSH argument construction and shell escaping for remote execution.
 */

import type { RemoteSettings } from '../types/settings';

/**
 * Escape a string for safe use in a remote shell command.
 * Wraps in single quotes and escapes any embedded single quotes.
 */
export function shellEscape(s: string): string {
  if (s === '') return "''";
  // If the string is safe (alphanumeric, hyphens, underscores, dots, slashes, tildes), no quoting needed
  if (/^[a-zA-Z0-9_.\/~:=-]+$/.test(s)) return s;
  return "'" + s.replace(/'/g, "'\\''") + "'";
}

/**
 * Parse a space-separated SSH args string into an array.
 * Handles quoted values (e.g., -o "StrictHostKeyChecking=no").
 */
export function parseExtraSshArgs(argsString: string): string[] {
  if (!argsString.trim()) return [];
  const args: string[] = [];
  const regex = /(?:[^\s"']+|"[^"]*"|'[^']*')+/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(argsString)) !== null) {
    // Strip surrounding quotes
    let arg = match[0];
    if ((arg.startsWith('"') && arg.endsWith('"')) || (arg.startsWith("'") && arg.endsWith("'"))) {
      arg = arg.slice(1, -1);
    }
    args.push(arg);
  }
  return args;
}

/** SSH ControlMaster multiplexing arguments for connection reuse. */
const MULTIPLEXING_ARGS = [
  '-o', 'ControlMaster=auto',
  '-o', 'ControlPath=/tmp/claudian-ssh-%C',
  '-o', 'ControlPersist=3600',
];

/**
 * Build the full SSH argument array from remote settings.
 * Used by both spawnRemote and SshConnectionManager for consistency.
 *
 * NOTE: We intentionally omit BatchMode=yes. Meta OD infrastructure uses
 * x2ssh ProxyCommand with auth mechanisms (Duo 2FA) that are incompatible
 * with BatchMode. After `dev connect`, x2ssh reuses cached credentials
 * non-interactively, so BatchMode is unnecessary. We rely on timeouts
 * instead to detect hung connections.
 *
 * StrictHostKeyChecking=accept-new prevents hanging on first-time host keys
 * without silently accepting changed keys (safer than =no).
 * RequestTTY=no ensures no PTY allocation, protecting JSON stdio integrity.
 */
export function buildSshArgs(settings: RemoteSettings): string[] {
  const args: string[] = [
    ...MULTIPLEXING_ARGS,
    ...parseExtraSshArgs(settings.remoteSshArgs),
    '-o', 'StrictHostKeyChecking=accept-new',
    '-o', 'RequestTTY=no',
  ];
  if (settings.remoteUser) {
    args.push('-l', settings.remoteUser);
  }
  return args;
}

/**
 * Build the remote command string that runs on the SSH host.
 * Changes to the remote working directory and executes claude with the given args.
 */
export function buildRemoteCommand(
  settings: RemoteSettings,
  sdkArgs: string[]
): string {
  const remoteCwd = settings.remoteCwd || '~/gdrive';
  const claudePath = settings.remoteClaudePath || 'claude';
  const escapedArgs = sdkArgs.map(a => shellEscape(a));
  return `cd ${shellEscape(remoteCwd)} && ${claudePath} ${escapedArgs.join(' ')}`;
}
