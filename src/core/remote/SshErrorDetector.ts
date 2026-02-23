/**
 * Detects SSH-specific errors from stderr output and process exit codes.
 * Surfaces user-friendly messages via Obsidian Notices.
 */

import { Notice } from 'obsidian';
import type { ChildProcess } from 'child_process';

interface SshErrorPattern {
  pattern: RegExp;
  message: string;
}

const SSH_ERROR_PATTERNS: SshErrorPattern[] = [
  { pattern: /Connection refused/i, message: 'Connection refused. Is your OD running? Check with `dev list`' },
  { pattern: /Permission denied/i, message: 'SSH auth failed. Run `dev connect` to refresh your session' },
  { pattern: /Connection timed out/i, message: 'Connection timed out. Check network/VPN' },
  { pattern: /Could not resolve/i, message: 'Unknown host. Check the hostname' },
  { pattern: /No route to host/i, message: 'No route to host. Check network/VPN' },
  { pattern: /Host key verification failed/i, message: 'Host key verification failed. Check SSH config' },
];

/**
 * Attach SSH error detection to a spawned SSH process.
 * Monitors stderr for known error patterns and shows Obsidian Notices.
 * Also handles exit code 255 (SSH connection lost).
 */
export function attachSshErrorDetector(child: ChildProcess): void {
  let stderrBuffer = '';
  let errorShown = false;

  if (child.stderr) {
    child.stderr.on('data', (chunk: Buffer) => {
      stderrBuffer += chunk.toString();

      if (errorShown) return;

      for (const { pattern, message } of SSH_ERROR_PATTERNS) {
        if (pattern.test(stderrBuffer)) {
          new Notice(`Remote: ${message}`, 8000);
          errorShown = true;
          return;
        }
      }
    });
  }

  child.on('exit', (code) => {
    if (code === 255 && !errorShown) {
      new Notice('Remote: SSH connection lost', 6000);
    }
  });
}
