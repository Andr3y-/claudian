/**
 * SSH connection management: host discovery, connection testing, and Claude verification.
 */

import { exec } from 'child_process';
import { buildSshArgs } from './sshArgs';
import type { RemoteSettings } from '../types/settings';

export interface DiscoveredHost {
  hostname: string;
  info: string;
}

export interface ConnectionTestResult {
  ok: boolean;
  message: string;
  version?: string;
}

/**
 * Discover available OD hosts by running the discovery command (default: `dev list`).
 * Parses output for *.od hostnames.
 * Returns empty array on failure (no error — just no suggestions).
 */
export function discoverHosts(discoveryCommand: string): Promise<DiscoveredHost[]> {
  return new Promise((resolve) => {
    const timeout = 10000;
    const child = exec(discoveryCommand, { timeout }, (error, stdout) => {
      if (error) {
        resolve([]);
        return;
      }

      const hosts: DiscoveredHost[] = [];
      const lines = stdout.split('\n');
      for (const line of lines) {
        // Match lines starting with a hostname like "142133.od"
        const match = line.match(/^(\d+\.od)\b/);
        if (match) {
          hosts.push({
            hostname: match[1],
            info: line.trim(),
          });
        }
      }
      resolve(hosts);
    });

    // Safety: kill if exec doesn't respect timeout
    setTimeout(() => {
      try { child.kill(); } catch { /* ignore */ }
    }, timeout + 1000);
  });
}

/**
 * Test SSH connectivity to a host.
 * Runs: ssh [args] host echo __CLAUDIAN_OK__
 */
export function testConnection(settings: RemoteSettings): Promise<ConnectionTestResult> {
  return new Promise((resolve) => {
    const sshArgs = buildSshArgs(settings);
    const command = ['ssh', ...sshArgs, settings.remoteHost, 'echo __CLAUDIAN_OK__'].join(' ');

    exec(command, { timeout: 10000 }, (error, stdout, stderr) => {
      if (error) {
        // Try to give a specific error message
        const combinedOutput = (stderr || '') + (error.message || '');
        if (/Permission denied/i.test(combinedOutput)) {
          resolve({ ok: false, message: 'SSH auth failed. Run `dev connect` to refresh' });
        } else if (/Connection refused/i.test(combinedOutput)) {
          resolve({ ok: false, message: 'Connection refused. Is the OD running?' });
        } else if (/Connection timed out/i.test(combinedOutput)) {
          resolve({ ok: false, message: 'Connection timed out. Check network/VPN' });
        } else if (/Could not resolve/i.test(combinedOutput)) {
          resolve({ ok: false, message: 'Unknown host. Check hostname' });
        } else {
          resolve({ ok: false, message: `SSH failed: ${error.message?.split('\n')[0] || 'unknown error'}` });
        }
        return;
      }

      if (stdout.includes('__CLAUDIAN_OK__')) {
        resolve({ ok: true, message: 'SSH connected' });
      } else {
        resolve({ ok: false, message: 'Unexpected response from host' });
      }
    });
  });
}

/**
 * Verify Claude is installed on the remote host.
 * Runs: ssh [args] host claude --version
 */
export function checkRemoteClaude(settings: RemoteSettings): Promise<ConnectionTestResult> {
  return new Promise((resolve) => {
    const sshArgs = buildSshArgs(settings);
    const claudePath = settings.remoteClaudePath || 'claude';
    const command = ['ssh', ...sshArgs, settings.remoteHost, claudePath, '--version'].join(' ');

    exec(command, { timeout: 15000 }, (error, stdout) => {
      if (error) {
        resolve({ ok: false, message: `Claude not found at "${claudePath}" on remote host` });
        return;
      }

      const version = stdout.trim().split('\n')[0];
      resolve({ ok: true, version, message: `Claude ${version}` });
    });
  });
}
