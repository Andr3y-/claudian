/**
 * SSH connection management: host discovery, connection testing, and Claude verification.
 */

import { exec } from 'child_process';

import { getEnhancedPath } from '../../utils/env';
import type { RemoteSettings } from '../types/settings';
import { buildSshArgs } from './sshArgs';

/**
 * Build an env object with enhanced PATH for exec calls.
 * Obsidian (Electron) GUI apps have a minimal PATH that may not include
 * Meta tools like x2ssh. This ensures SSH ProxyCommand can find them.
 */
function buildExecEnv(): NodeJS.ProcessEnv {
  return {
    ...process.env,
    PATH: getEnhancedPath(),
  };
}

/** The ControlPath pattern used by both Claudian and the setup command. */
const CONTROL_PATH = '/tmp/claudian-ssh-%C';

/**
 * Build the terminal command a user must run to establish a ControlMaster.
 * This is needed when SSH requires 2FA (keyboard-interactive) after publickey,
 * which can only be completed in an interactive terminal.
 */
export function buildTunnelCommand(host: string): string {
  return [
    'ssh',
    '-o', 'ControlMaster=yes',
    '-o', `ControlPath=${CONTROL_PATH}`,
    '-o', 'ControlPersist=3600',
    host,
    'echo', '"Claudian tunnel ready"',
  ].join(' ');
}

export interface DiscoveredHost {
  hostname: string;
  info: string;
}

export interface ConnectionTestResult {
  ok: boolean;
  message: string;
  version?: string;
  /** When true, the failure is due to 2FA requiring a ControlMaster tunnel. */
  needsTunnel?: boolean;
  /** The command to run in the terminal to establish the tunnel. */
  tunnelCommand?: string;
}

/**
 * Discover available OD hosts by running the discovery command (default: `dev list`).
 * Parses output for *.od hostnames.
 * Returns empty array on failure (no error — just no suggestions).
 */
export function discoverHosts(discoveryCommand: string): Promise<DiscoveredHost[]> {
  return new Promise((resolve) => {
    const timeout = 10000;
    const child = exec(discoveryCommand, { timeout, env: buildExecEnv() }, (error, stdout) => {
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
 *
 * Detects the common Meta OD 2FA pattern: publickey succeeds with "partial success"
 * but keyboard-interactive fails because there's no TTY. In this case, returns
 * a needsTunnel flag with the command to establish a ControlMaster.
 */
export function testConnection(settings: RemoteSettings): Promise<ConnectionTestResult> {
  return new Promise((resolve) => {
    const sshArgs = buildSshArgs(settings);
    // Use -v to capture verbose auth details for 2FA detection
    const command = ['ssh', '-v', ...sshArgs, settings.remoteHost, 'echo __CLAUDIAN_OK__'].join(' ');

    exec(command, { timeout: 15000, env: buildExecEnv() }, (error, stdout, stderr) => {
      if (error) {
        const combinedOutput = (stderr || '') + (error.message || '');

        // Detect 2FA pattern: publickey partial success + keyboard-interactive needs TTY
        if (/partial success/i.test(combinedOutput) && /can't open \/dev\/tty/i.test(combinedOutput)) {
          const tunnelCmd = buildTunnelCommand(settings.remoteHost);
          resolve({
            ok: false,
            needsTunnel: true,
            tunnelCommand: tunnelCmd,
            message: 'SSH requires 2FA. Run the tunnel command in your terminal first.',
          });
          return;
        }

        if (/Permission denied/i.test(combinedOutput)) {
          resolve({ ok: false, message: 'SSH auth failed. Run `dev connect` to refresh credentials' });
        } else if (/Connection refused/i.test(combinedOutput)) {
          resolve({ ok: false, message: 'Connection refused. Is the OD running?' });
        } else if (/Connection timed out/i.test(combinedOutput)) {
          resolve({ ok: false, message: 'Connection timed out. Check network/VPN' });
        } else if (/Could not resolve/i.test(combinedOutput)) {
          resolve({ ok: false, message: 'Unknown host. Check hostname' });
        } else {
          resolve({ ok: false, message: `SSH failed: ${(stderr || error.message || '').trim().split('\n')[0] || 'unknown error'}` });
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

    exec(command, { timeout: 15000, env: buildExecEnv() }, (error, stdout) => {
      if (error) {
        resolve({ ok: false, message: `Claude not found at "${claudePath}" on remote host` });
        return;
      }

      const version = stdout.trim().split('\n')[0];
      resolve({ ok: true, version, message: `Claude ${version}` });
    });
  });
}
