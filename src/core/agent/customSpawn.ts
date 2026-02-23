/**
 * Custom spawn logic for Claude Agent SDK.
 *
 * Local mode: resolves the full path to Node.js instead of relying on PATH lookup.
 * Remote mode: spawns SSH with the remote command, forwarding stdio for the SDK.
 */

import type { SpawnedProcess, SpawnOptions } from '@anthropic-ai/claude-agent-sdk';
import { spawn } from 'child_process';

import { findNodeExecutable } from '../../utils/env';
import { buildRemoteCommand, buildSshArgs } from '../remote/sshArgs';
import { attachSshErrorDetector } from '../remote/SshErrorDetector';
import type { RemoteSettings } from '../types/settings';

function spawnLocal(enhancedPath: string, options: SpawnOptions): SpawnedProcess {
  let { command } = options;
  const { args, cwd, env, signal } = options;

  // Resolve full path to avoid PATH lookup issues in GUI apps
  if (command === 'node') {
    const nodeFullPath = findNodeExecutable(enhancedPath);
    if (nodeFullPath) {
      command = nodeFullPath;
    }
  }

  // NOTE: We do NOT pass `signal` to spawn() because Electron's Node.js
  // version may not support AbortSignal as EventTarget (required by spawn's
  // internal signal handling). Instead, we handle abort manually below.
  //
  // Always pipe stderr so startup errors (auth failures, missing config, etc.)
  // are visible in the dev console instead of silently swallowed.
  const child = spawn(command, args, {
    cwd,
    env: env as NodeJS.ProcessEnv,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });

  // Handle abort manually: kill the process when the signal fires
  if (signal) {
    if (signal.aborted) {
      child.kill();
    } else {
      signal.addEventListener('abort', () => {
        child.kill();
      }, { once: true });
    }
  }

  if (child.stderr && typeof child.stderr.on === 'function') {
    child.stderr.on('data', () => {});
  }

  if (!child.stdin || !child.stdout) {
    throw new Error('Failed to create process streams');
  }

  return child as unknown as SpawnedProcess;
}

function spawnRemote(remoteSettings: RemoteSettings, options: SpawnOptions): SpawnedProcess {
  const { args, env, signal } = options;

  const sshArgs = [
    ...buildSshArgs(remoteSettings),
    remoteSettings.remoteHost,
    buildRemoteCommand(remoteSettings, args),
  ];

  // Pass through the SDK's enhanced env so SSH can find x2ssh and other
  // tools that may not be in Obsidian's minimal GUI PATH. Also preserves
  // SSH_AUTH_SOCK for agent-based auth after `dev connect`.
  //
  // NOTE: We do NOT pass `signal` to spawn() because Electron's Node.js
  // version may not support AbortSignal as EventTarget (required by spawn's
  // internal signal handling). Instead, we handle abort manually below.
  const child = spawn('ssh', sshArgs, {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: env as NodeJS.ProcessEnv | undefined,
  });

  // Handle abort manually: kill the SSH process when the signal fires
  if (signal) {
    if (signal.aborted) {
      child.kill();
    } else {
      signal.addEventListener('abort', () => {
        child.kill();
      }, { once: true });
    }
  }

  // Attach error detector for SSH-specific stderr monitoring
  attachSshErrorDetector(child);

  if (!child.stdin || !child.stdout) {
    throw new Error('Failed to create SSH process streams');
  }

  return child as unknown as SpawnedProcess;
}

export function createCustomSpawnFunction(
  enhancedPath: string,
  remoteSettings?: RemoteSettings
): (options: SpawnOptions) => SpawnedProcess {
  return (options: SpawnOptions): SpawnedProcess => {
    if (remoteSettings?.remoteEnabled && remoteSettings.remoteHost) {
      return spawnRemote(remoteSettings, options);
    }
    return spawnLocal(enhancedPath, options);
  };
}
