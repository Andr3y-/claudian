# SSH Remote Execution Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use 10x-engineer:executing-plans to implement this plan task-by-task.

**Goal:** Run Claude Code on a remote Meta OD (or any SSH host) from Claudian, with interactive host discovery via `dev list`, connection testing, status indicator, SSH multiplexing, and error handling.

**Architecture:** The SDK communicates via JSON over stdin/stdout pipes. SSH naturally forwards these. We modify only the spawn function to route through SSH when remote mode is enabled. Settings hold stable config (cwd, CLI path, SSH args). The host is managed interactively via a connection modal triggered from the status bar. Host discovery runs `dev list` to suggest available ODs.

**Tech Stack:** TypeScript, Obsidian API (`Modal`, `Notice`, `Setting`, `setIcon`), Node.js `child_process.spawn`/`exec`, Claude Agent SDK (`SpawnOptions`, `SpawnedProcess`)

---

## Task 1: Add Remote Settings Types & Defaults

**Files:**
- Modify: `src/core/types/settings.ts:236-362`

**Step 1: Add `RemoteSettings` interface and fields to `ClaudianSettings`**

Add after the existing imports at the top of the file (after line 6):

```typescript
/** Remote execution settings for SSH-based spawning. */
export interface RemoteSettings {
  remoteEnabled: boolean;
  remoteHost: string;
  remoteUser: string;
  remoteCwd: string;
  remoteClaudePath: string;
  remoteSshArgs: string;
  remoteDiscoveryCommand: string;
}
```

Add these fields to the `ClaudianSettings` interface (after the `openInMainTab` field, before `hiddenSlashCommands`):

```typescript
  // Remote execution (SSH)
  remoteEnabled: boolean;
  remoteHost: string;
  remoteUser: string;
  remoteCwd: string;
  remoteClaudePath: string;
  remoteSshArgs: string;
  remoteDiscoveryCommand: string;
```

Add defaults to `DEFAULT_SETTINGS` (after `openInMainTab: false`):

```typescript
  // Remote execution (SSH)
  remoteEnabled: false,
  remoteHost: '',
  remoteUser: '',
  remoteCwd: '~/gdrive',
  remoteClaudePath: 'claude',
  remoteSshArgs: '-o ServerAliveInterval=30 -o ServerAliveCountMax=3',
  remoteDiscoveryCommand: 'dev list',
```

**Step 2: Export `RemoteSettings` from the barrel**

In `src/core/types/index.ts`, ensure `RemoteSettings` is re-exported from `settings`.

**Step 3: Build to verify types compile**

```bash
cd /Users/staroseltsev/coding/claudian-ssh && npx tsc --noEmit 2>&1 | head -20
```

Expected: No errors related to remote settings.

**Step 4: Commit**

```bash
git add src/core/types/settings.ts src/core/types/index.ts && git commit -m "feat: add remote execution settings types and defaults"
```

---

## Task 2: Create SSH Argument Helpers

**Files:**
- Create: `src/core/remote/sshArgs.ts`
- Create: `src/core/remote/index.ts`

**Step 1: Create `src/core/remote/sshArgs.ts`**

```typescript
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
  '-o', 'ControlPath=/tmp/claudian-ssh-%r@%h:%p',
  '-o', 'ControlPersist=600',
];

/**
 * Build the full SSH argument array from remote settings.
 * Used by both spawnRemote and SshConnectionManager for consistency.
 */
export function buildSshArgs(settings: RemoteSettings): string[] {
  const args: string[] = [
    ...MULTIPLEXING_ARGS,
    ...parseExtraSshArgs(settings.remoteSshArgs),
    '-o', 'BatchMode=yes',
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
```

**Step 2: Create `src/core/remote/index.ts`**

```typescript
export { buildRemoteCommand, buildSshArgs, parseExtraSshArgs, shellEscape } from './sshArgs';
```

**Step 3: Build to verify**

```bash
cd /Users/staroseltsev/coding/claudian-ssh && npx tsc --noEmit 2>&1 | head -20
```

**Step 4: Commit**

```bash
git add src/core/remote/ && git commit -m "feat: add SSH argument helpers and shell escaping"
```

---

## Task 3: Create SSH Error Detector

**Files:**
- Create: `src/core/remote/SshErrorDetector.ts`
- Modify: `src/core/remote/index.ts`

**Step 1: Create `src/core/remote/SshErrorDetector.ts`**

```typescript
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
```

**Step 2: Add export to `src/core/remote/index.ts`**

```typescript
export { attachSshErrorDetector } from './SshErrorDetector';
export { buildRemoteCommand, buildSshArgs, parseExtraSshArgs, shellEscape } from './sshArgs';
```

**Step 3: Build to verify**

```bash
cd /Users/staroseltsev/coding/claudian-ssh && npx tsc --noEmit 2>&1 | head -20
```

**Step 4: Commit**

```bash
git add src/core/remote/ && git commit -m "feat: add SSH error detector for user-friendly error messages"
```

---

## Task 4: Modify `customSpawn.ts` — Add Remote Spawn Branch

**Files:**
- Modify: `src/core/agent/customSpawn.ts`

**Step 1: Rewrite `customSpawn.ts` to support remote spawning**

Replace the entire file content:

```typescript
/**
 * Custom spawn logic for Claude Agent SDK.
 *
 * Local mode: resolves the full path to Node.js instead of relying on PATH lookup.
 * Remote mode: spawns SSH with the remote command, forwarding stdio for the SDK.
 */

import type { SpawnedProcess, SpawnOptions } from '@anthropic-ai/claude-agent-sdk';
import { spawn } from 'child_process';

import type { RemoteSettings } from '../types/settings';
import { findNodeExecutable } from '../../utils/env';
import { attachSshErrorDetector } from '../remote/SshErrorDetector';
import { buildRemoteCommand, buildSshArgs } from '../remote/sshArgs';

function spawnLocal(enhancedPath: string, options: SpawnOptions): SpawnedProcess {
  let { command } = options;
  const { args, cwd, env, signal } = options;
  const shouldPipeStderr = !!env?.DEBUG_CLAUDE_AGENT_SDK;

  // Resolve full path to avoid PATH lookup issues in GUI apps
  if (command === 'node') {
    const nodeFullPath = findNodeExecutable(enhancedPath);
    if (nodeFullPath) {
      command = nodeFullPath;
    }
  }

  const child = spawn(command, args, {
    cwd,
    env: env as NodeJS.ProcessEnv,
    signal,
    stdio: ['pipe', 'pipe', shouldPipeStderr ? 'pipe' : 'ignore'],
    windowsHide: true,
  });

  if (shouldPipeStderr && child.stderr && typeof child.stderr.on === 'function') {
    child.stderr.on('data', () => {});
  }

  if (!child.stdin || !child.stdout) {
    throw new Error('Failed to create process streams');
  }

  return child as unknown as SpawnedProcess;
}

function spawnRemote(remoteSettings: RemoteSettings, options: SpawnOptions): SpawnedProcess {
  const { args, signal } = options;

  const sshArgs = [
    ...buildSshArgs(remoteSettings),
    remoteSettings.remoteHost,
    buildRemoteCommand(remoteSettings, args),
  ];

  const child = spawn('ssh', sshArgs, {
    stdio: ['pipe', 'pipe', 'pipe'],
    signal,
  });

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
```

**Step 2: Build to verify**

```bash
cd /Users/staroseltsev/coding/claudian-ssh && npx tsc --noEmit 2>&1 | head -20
```

**Step 3: Commit**

```bash
git add src/core/agent/customSpawn.ts && git commit -m "feat: add remote SSH spawn branch to custom spawn function"
```

---

## Task 5: Wire Remote Settings Through `QueryOptionsBuilder.ts`

**Files:**
- Modify: `src/core/agent/QueryOptionsBuilder.ts:243,318`

**Step 1: Import `RemoteSettings`**

Add to the imports at the top (after line 21):

```typescript
import type { RemoteSettings } from '../types/settings';
```

**Step 2: Create a helper to extract remote settings**

Add as a private static method on `QueryOptionsBuilder` (before the closing `}`):

```typescript
  private static extractRemoteSettings(settings: ClaudianSettings): RemoteSettings {
    return {
      remoteEnabled: settings.remoteEnabled,
      remoteHost: settings.remoteHost,
      remoteUser: settings.remoteUser,
      remoteCwd: settings.remoteCwd,
      remoteClaudePath: settings.remoteClaudePath,
      remoteSshArgs: settings.remoteSshArgs,
      remoteDiscoveryCommand: settings.remoteDiscoveryCommand,
    };
  }
```

**Step 3: Update `buildPersistentQueryOptions` (line 243)**

Change:
```typescript
    options.spawnClaudeCodeProcess = createCustomSpawnFunction(ctx.enhancedPath);
```
To:
```typescript
    options.spawnClaudeCodeProcess = createCustomSpawnFunction(
      ctx.enhancedPath,
      QueryOptionsBuilder.extractRemoteSettings(ctx.settings)
    );
```

**Step 4: Update `buildColdStartQueryOptions` (line 318)**

Change:
```typescript
    options.spawnClaudeCodeProcess = createCustomSpawnFunction(ctx.enhancedPath);
```
To:
```typescript
    options.spawnClaudeCodeProcess = createCustomSpawnFunction(
      ctx.enhancedPath,
      QueryOptionsBuilder.extractRemoteSettings(ctx.settings)
    );
```

**Step 5: Add remote settings to restart detection**

In `needsRestart`, add before `return false`:

```typescript
    // Remote mode changes require restart (different spawn function)
    if (currentConfig.remoteHost !== newConfig.remoteHost) return true;
    if (currentConfig.remoteEnabled !== newConfig.remoteEnabled) return true;
```

In `buildPersistentQueryConfig`, add to the returned object:

```typescript
      remoteEnabled: ctx.settings.remoteEnabled,
      remoteHost: ctx.settings.remoteHost,
```

In `src/core/agent/types.ts`, add to the `PersistentQueryConfig` interface:

```typescript
  remoteEnabled: boolean;
  remoteHost: string;
```

**Step 6: Build to verify**

```bash
cd /Users/staroseltsev/coding/claudian-ssh && npx tsc --noEmit 2>&1 | head -20
```

**Step 7: Commit**

```bash
git add src/core/agent/QueryOptionsBuilder.ts src/core/agent/types.ts && git commit -m "feat: wire remote settings through QueryOptionsBuilder"
```

---

## Task 6: Create SSH Connection Manager

**Files:**
- Create: `src/core/remote/SshConnectionManager.ts`
- Modify: `src/core/remote/index.ts`

**Step 1: Create `src/core/remote/SshConnectionManager.ts`**

```typescript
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
```

**Step 2: Update `src/core/remote/index.ts`**

```typescript
export { attachSshErrorDetector } from './SshErrorDetector';
export { checkRemoteClaude, discoverHosts, testConnection } from './SshConnectionManager';
export type { ConnectionTestResult, DiscoveredHost } from './SshConnectionManager';
export { buildRemoteCommand, buildSshArgs, parseExtraSshArgs, shellEscape } from './sshArgs';
```

**Step 3: Build to verify**

```bash
cd /Users/staroseltsev/coding/claudian-ssh && npx tsc --noEmit 2>&1 | head -20
```

**Step 4: Commit**

```bash
git add src/core/remote/ && git commit -m "feat: add SSH connection manager with host discovery and testing"
```

---

## Task 7: Create Remote Connection Modal

**Files:**
- Create: `src/features/settings/ui/RemoteConnectionModal.ts`

**Step 1: Create the modal**

```typescript
/**
 * Remote connection modal: discover ODs, select host, test & connect.
 * Opened by clicking the remote indicator in the status bar.
 */

import { Modal, Notice, Setting } from 'obsidian';
import type { App } from 'obsidian';

import {
  checkRemoteClaude,
  discoverHosts,
  testConnection,
} from '../../../core/remote';
import type { DiscoveredHost } from '../../../core/remote';
import type { RemoteSettings } from '../../../core/types/settings';

export interface RemoteConnectionCallbacks {
  getRemoteSettings: () => RemoteSettings;
  onConnect: (host: string) => Promise<void>;
  onDisconnect: () => Promise<void>;
}

export class RemoteConnectionModal extends Modal {
  private callbacks: RemoteConnectionCallbacks;
  private discoveredHosts: DiscoveredHost[] = [];
  private selectedHost: string = '';
  private isConnecting = false;

  constructor(app: App, callbacks: RemoteConnectionCallbacks) {
    super(app);
    this.callbacks = callbacks;
    this.selectedHost = callbacks.getRemoteSettings().remoteHost || '';
  }

  async onOpen(): Promise<void> {
    const { contentEl } = this;
    contentEl.addClass('claudian-remote-modal');
    contentEl.empty();

    contentEl.createEl('h3', { text: 'Connect to Remote' });

    // Show spinner while discovering
    const spinnerEl = contentEl.createDiv({ cls: 'claudian-remote-spinner' });
    spinnerEl.setText('Discovering ODs...');

    const settings = this.callbacks.getRemoteSettings();

    // Run discovery in background
    this.discoveredHosts = await discoverHosts(settings.remoteDiscoveryCommand);
    spinnerEl.remove();

    this.renderContent();
  }

  private renderContent(): void {
    const { contentEl } = this;
    const settings = this.callbacks.getRemoteSettings();

    // Discovery results
    if (this.discoveredHosts.length > 0) {
      const listEl = contentEl.createDiv({ cls: 'claudian-remote-host-list' });
      const labelEl = listEl.createDiv({ cls: 'claudian-remote-label' });
      labelEl.setText('Available ODs:');

      for (const host of this.discoveredHosts) {
        const itemEl = listEl.createDiv({ cls: 'claudian-remote-host-item' });
        if (host.hostname === this.selectedHost) {
          itemEl.addClass('selected');
        }

        const radioEl = itemEl.createEl('input', { type: 'radio' });
        radioEl.name = 'claudian-remote-host';
        radioEl.value = host.hostname;
        radioEl.checked = host.hostname === this.selectedHost;

        const labelSpan = itemEl.createSpan({ cls: 'claudian-remote-host-name' });
        labelSpan.setText(host.hostname);

        const infoSpan = itemEl.createSpan({ cls: 'claudian-remote-host-info' });
        // Extract useful info from the line (after hostname)
        const infoText = host.info.replace(host.hostname, '').trim();
        if (infoText) {
          infoSpan.setText(infoText);
        }

        itemEl.addEventListener('click', () => {
          this.selectedHost = host.hostname;
          // Update radio buttons
          const radios = listEl.querySelectorAll('input[type=radio]') as NodeListOf<HTMLInputElement>;
          radios.forEach(r => { r.checked = r.value === this.selectedHost; });
          const items = listEl.querySelectorAll('.claudian-remote-host-item');
          items.forEach(i => i.removeClass('selected'));
          itemEl.addClass('selected');
          // Also update the manual input
          const manualInput = contentEl.querySelector('.claudian-remote-manual-input') as HTMLInputElement | null;
          if (manualInput) manualInput.value = this.selectedHost;
        });
      }
    } else {
      const emptyEl = contentEl.createDiv({ cls: 'claudian-remote-no-hosts' });
      emptyEl.setText('No ODs found. Enter hostname manually:');
    }

    // Manual input
    const manualEl = contentEl.createDiv({ cls: 'claudian-remote-manual' });
    if (this.discoveredHosts.length > 0) {
      manualEl.createDiv({ cls: 'claudian-remote-label' }).setText('Or enter manually:');
    }

    const inputEl = manualEl.createEl('input', {
      type: 'text',
      placeholder: '12345.od',
      cls: 'claudian-remote-manual-input',
      value: this.selectedHost,
    });
    inputEl.addEventListener('input', () => {
      this.selectedHost = inputEl.value.trim();
    });

    // Status area
    const statusEl = contentEl.createDiv({ cls: 'claudian-remote-status' });

    // Buttons
    const btnRow = contentEl.createDiv({ cls: 'claudian-remote-buttons' });

    if (settings.remoteHost) {
      const disconnectBtn = btnRow.createEl('button', { text: 'Disconnect', cls: 'claudian-remote-disconnect-btn' });
      disconnectBtn.addEventListener('click', async () => {
        await this.callbacks.onDisconnect();
        this.close();
      });
    }

    const connectBtn = btnRow.createEl('button', { text: 'Test & Connect', cls: 'claudian-remote-connect-btn mod-cta' });
    connectBtn.addEventListener('click', async () => {
      if (this.isConnecting) return;
      if (!this.selectedHost) {
        statusEl.setText('Enter a hostname first');
        statusEl.addClass('error');
        return;
      }

      this.isConnecting = true;
      connectBtn.setText('Testing...');
      connectBtn.setAttribute('disabled', 'true');
      statusEl.setText('');
      statusEl.removeClass('error');
      statusEl.removeClass('success');

      // Build a temporary RemoteSettings with the selected host
      const testSettings: RemoteSettings = {
        ...settings,
        remoteHost: this.selectedHost,
      };

      // Step 1: Test SSH
      statusEl.setText('Testing SSH connection...');
      const sshResult = await testConnection(testSettings);
      if (!sshResult.ok) {
        statusEl.setText(sshResult.message);
        statusEl.addClass('error');
        connectBtn.setText('Test & Connect');
        connectBtn.removeAttribute('disabled');
        this.isConnecting = false;
        return;
      }

      // Step 2: Check Claude
      statusEl.setText('Checking Claude on remote...');
      const claudeResult = await checkRemoteClaude(testSettings);
      if (!claudeResult.ok) {
        statusEl.setText(claudeResult.message);
        statusEl.addClass('error');
        connectBtn.setText('Test & Connect');
        connectBtn.removeAttribute('disabled');
        this.isConnecting = false;
        return;
      }

      // Success
      statusEl.setText(`Connected! ${claudeResult.message}`);
      statusEl.addClass('success');
      await this.callbacks.onConnect(this.selectedHost);

      this.isConnecting = false;
      // Close after brief delay so user sees success
      setTimeout(() => this.close(), 800);
    });
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
```

**Step 2: Build to verify**

```bash
cd /Users/staroseltsev/coding/claudian-ssh && npx tsc --noEmit 2>&1 | head -20
```

**Step 3: Commit**

```bash
git add src/features/settings/ui/RemoteConnectionModal.ts && git commit -m "feat: add remote connection modal with OD discovery"
```

---

## Task 8: Add Remote Indicator to Input Toolbar

**Files:**
- Modify: `src/features/chat/ui/InputToolbar.ts`

**Step 1: Add `RemoteIndicator` class**

Add after the `ContextUsageMeter` class (before the `createInputToolbar` function, around line 890):

```typescript
export class RemoteIndicator {
  private container: HTMLElement;
  private labelEl: HTMLElement | null = null;
  private onClickCallback: (() => void) | null = null;

  constructor(parentEl: HTMLElement) {
    this.container = parentEl.createDiv({ cls: 'claudian-remote-indicator' });
    this.render();
    // Initially hidden
    this.container.style.display = 'none';
  }

  private render() {
    this.container.empty();

    const iconEl = this.container.createDiv({ cls: 'claudian-remote-indicator-icon' });
    setIcon(iconEl, 'wifi');

    this.labelEl = this.container.createSpan({ cls: 'claudian-remote-indicator-label' });

    this.container.addEventListener('click', (e) => {
      e.stopPropagation();
      this.onClickCallback?.();
    });

    this.container.setAttribute('title', 'Click to manage remote connection');
  }

  setOnClick(callback: () => void): void {
    this.onClickCallback = callback;
  }

  update(enabled: boolean, host: string): void {
    if (!enabled) {
      this.container.style.display = 'none';
      return;
    }

    this.container.style.display = 'flex';

    if (host) {
      this.container.removeClass('disconnected');
      this.container.addClass('connected');
      this.labelEl?.setText(host);
      this.container.setAttribute('title', `Remote: ${host} (click to change)`);
    } else {
      this.container.removeClass('connected');
      this.container.addClass('disconnected');
      this.labelEl?.setText('Remote: --');
      this.container.setAttribute('title', 'Click to connect to remote host');
    }
  }
}
```

**Step 2: Add `RemoteIndicator` to `createInputToolbar`**

Update the function signature and body. Change the return type to include `remoteIndicator`:

```typescript
export function createInputToolbar(
  parentEl: HTMLElement,
  callbacks: ToolbarCallbacks
): {
  modelSelector: ModelSelector;
  thinkingBudgetSelector: ThinkingBudgetSelector;
  contextUsageMeter: ContextUsageMeter | null;
  externalContextSelector: ExternalContextSelector;
  remoteIndicator: RemoteIndicator;
  mcpServerSelector: McpServerSelector;
  permissionToggle: PermissionToggle;
} {
  const modelSelector = new ModelSelector(parentEl, callbacks);
  const thinkingBudgetSelector = new ThinkingBudgetSelector(parentEl, callbacks);
  const contextUsageMeter = new ContextUsageMeter(parentEl);
  const externalContextSelector = new ExternalContextSelector(parentEl, callbacks);
  const remoteIndicator = new RemoteIndicator(parentEl);
  const mcpServerSelector = new McpServerSelector(parentEl);
  const permissionToggle = new PermissionToggle(parentEl, callbacks);

  return { modelSelector, thinkingBudgetSelector, contextUsageMeter, externalContextSelector, remoteIndicator, mcpServerSelector, permissionToggle };
}
```

**Step 3: Wire `RemoteIndicator` in `Tab.ts`**

Find `src/features/chat/tabs/Tab.ts` and locate the `initializeInputToolbar` function. After the toolbar components are created, store a reference to `remoteIndicator` and wire it up.

Search for where `toolbarComponents.externalContextSelector` is stored. Add similar code for `remoteIndicator`:

```typescript
tab.ui.remoteIndicator = toolbarComponents.remoteIndicator;
```

Wire the click handler to open the `RemoteConnectionModal`:

```typescript
toolbarComponents.remoteIndicator.setOnClick(() => {
  const { RemoteConnectionModal } = require('../../settings/ui/RemoteConnectionModal');
  const modal = new RemoteConnectionModal(tab.plugin.app, {
    getRemoteSettings: () => ({
      remoteEnabled: tab.plugin.settings.remoteEnabled,
      remoteHost: tab.plugin.settings.remoteHost,
      remoteUser: tab.plugin.settings.remoteUser,
      remoteCwd: tab.plugin.settings.remoteCwd,
      remoteClaudePath: tab.plugin.settings.remoteClaudePath,
      remoteSshArgs: tab.plugin.settings.remoteSshArgs,
      remoteDiscoveryCommand: tab.plugin.settings.remoteDiscoveryCommand,
    }),
    onConnect: async (host: string) => {
      tab.plugin.settings.remoteHost = host;
      await tab.plugin.saveSettings();
      toolbarComponents.remoteIndicator.update(tab.plugin.settings.remoteEnabled, host);
    },
    onDisconnect: async () => {
      tab.plugin.settings.remoteHost = '';
      await tab.plugin.saveSettings();
      toolbarComponents.remoteIndicator.update(tab.plugin.settings.remoteEnabled, '');
    },
  });
  modal.open();
});

// Initial state
toolbarComponents.remoteIndicator.update(
  tab.plugin.settings.remoteEnabled,
  tab.plugin.settings.remoteHost
);
```

**Step 4: Build to verify**

```bash
cd /Users/staroseltsev/coding/claudian-ssh && npx tsc --noEmit 2>&1 | head -20
```

**Step 5: Commit**

```bash
git add src/features/chat/ui/InputToolbar.ts src/features/chat/tabs/Tab.ts && git commit -m "feat: add remote indicator to status bar with connection modal"
```

---

## Task 9: Add Remote Settings UI Section

**Files:**
- Modify: `src/features/settings/ClaudianSettings.ts`

**Step 1: Add "Remote Execution" section to the settings tab**

Add after the "Safety" section (after the export paths setting, around line 487), before the "Environment" heading:

```typescript
    new Setting(containerEl).setName('Remote Execution').setHeading();

    new Setting(containerEl)
      .setName('Enable Remote Mode')
      .setDesc('Run Claude Code on a remote host via SSH instead of locally')
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.remoteEnabled)
          .onChange(async (value) => {
            this.plugin.settings.remoteEnabled = value;
            await this.plugin.saveSettings();
            this.display(); // Re-render to show/hide remote fields
          })
      );

    if (this.plugin.settings.remoteEnabled) {
      new Setting(containerEl)
        .setName('Remote Working Directory')
        .setDesc('Working directory on the remote host')
        .addText((text) =>
          text
            .setPlaceholder('~/gdrive')
            .setValue(this.plugin.settings.remoteCwd)
            .onChange(async (value) => {
              this.plugin.settings.remoteCwd = value.trim();
              await this.plugin.saveSettings();
            })
        );

      new Setting(containerEl)
        .setName('Remote Claude Path')
        .setDesc('Path to Claude CLI on the remote host (default: claude)')
        .addText((text) =>
          text
            .setPlaceholder('claude')
            .setValue(this.plugin.settings.remoteClaudePath)
            .onChange(async (value) => {
              this.plugin.settings.remoteClaudePath = value.trim();
              await this.plugin.saveSettings();
            })
        );

      new Setting(containerEl)
        .setName('SSH User')
        .setDesc('SSH username (optional, defaults to system user)')
        .addText((text) =>
          text
            .setPlaceholder('(optional)')
            .setValue(this.plugin.settings.remoteUser)
            .onChange(async (value) => {
              this.plugin.settings.remoteUser = value.trim();
              await this.plugin.saveSettings();
            })
        );

      new Setting(containerEl)
        .setName('Extra SSH Arguments')
        .setDesc('Additional SSH flags (keepalive, proxy, etc.)')
        .addText((text) => {
          text
            .setPlaceholder('-o ServerAliveInterval=30 -o ServerAliveCountMax=3')
            .setValue(this.plugin.settings.remoteSshArgs)
            .onChange(async (value) => {
              this.plugin.settings.remoteSshArgs = value;
              await this.plugin.saveSettings();
            });
          text.inputEl.style.width = '100%';
        });

      new Setting(containerEl)
        .setName('Discovery Command')
        .setDesc('Command to discover available remote hosts (e.g., dev list)')
        .addText((text) =>
          text
            .setPlaceholder('dev list')
            .setValue(this.plugin.settings.remoteDiscoveryCommand)
            .onChange(async (value) => {
              this.plugin.settings.remoteDiscoveryCommand = value.trim();
              await this.plugin.saveSettings();
            })
        );
    }
```

**Step 2: Build to verify**

```bash
cd /Users/staroseltsev/coding/claudian-ssh && npx tsc --noEmit 2>&1 | head -20
```

**Step 3: Commit**

```bash
git add src/features/settings/ClaudianSettings.ts && git commit -m "feat: add Remote Execution settings UI section"
```

---

## Task 10: Add CSS Styles for Remote UI

**Files:**
- Create: `src/style/toolbar/remote-indicator.css`
- Create: `src/style/modals/remote-connection.css`
- Modify: main style entry (find and update the CSS import/barrel)

**Step 1: Create `src/style/toolbar/remote-indicator.css`**

```css
/* Remote execution indicator in the input toolbar */
.claudian-remote-indicator {
  display: flex;
  align-items: center;
  gap: 4px;
  cursor: pointer;
  padding: 2px 6px;
  border-radius: 4px;
  font-size: 11px;
  transition: background-color 0.15s, color 0.15s;
}

.claudian-remote-indicator:hover {
  background-color: var(--background-modifier-hover);
}

.claudian-remote-indicator-icon {
  display: flex;
  align-items: center;
  width: 14px;
  height: 14px;
}

.claudian-remote-indicator-icon svg {
  width: 14px;
  height: 14px;
}

.claudian-remote-indicator.connected {
  color: var(--text-success);
}

.claudian-remote-indicator.connected .claudian-remote-indicator-icon {
  color: var(--text-success);
}

.claudian-remote-indicator.disconnected {
  color: var(--text-muted);
}

.claudian-remote-indicator-label {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 120px;
}
```

**Step 2: Create `src/style/modals/remote-connection.css`**

```css
/* Remote connection modal */
.claudian-remote-modal {
  max-width: 420px;
}

.claudian-remote-modal h3 {
  margin-top: 0;
  margin-bottom: 12px;
}

.claudian-remote-spinner {
  color: var(--text-muted);
  font-style: italic;
  padding: 8px 0;
}

.claudian-remote-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-muted);
  margin-bottom: 6px;
  margin-top: 12px;
}

.claudian-remote-host-list {
  margin-bottom: 8px;
}

.claudian-remote-host-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  border-radius: 4px;
  cursor: pointer;
  transition: background-color 0.1s;
}

.claudian-remote-host-item:hover,
.claudian-remote-host-item.selected {
  background-color: var(--background-modifier-hover);
}

.claudian-remote-host-name {
  font-weight: 600;
  font-family: var(--font-monospace);
  font-size: 13px;
}

.claudian-remote-host-info {
  font-size: 11px;
  color: var(--text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.claudian-remote-no-hosts {
  color: var(--text-muted);
  font-size: 13px;
  padding: 4px 0;
}

.claudian-remote-manual {
  margin-bottom: 12px;
}

.claudian-remote-manual-input {
  width: 100%;
  padding: 6px 8px;
  font-family: var(--font-monospace);
  font-size: 13px;
}

.claudian-remote-status {
  min-height: 20px;
  font-size: 12px;
  padding: 4px 0;
  margin-bottom: 8px;
}

.claudian-remote-status.error {
  color: var(--text-error);
}

.claudian-remote-status.success {
  color: var(--text-success);
}

.claudian-remote-buttons {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}

.claudian-remote-disconnect-btn {
  color: var(--text-muted);
}
```

**Step 3: Add the CSS imports**

Find the main CSS entry point (likely `src/style/` barrel or referenced in build config). Add imports for the two new files. Check `esbuild.config.mjs` for how CSS is bundled and add accordingly.

**Step 4: Build to verify**

```bash
cd /Users/staroseltsev/coding/claudian-ssh && npm run build 2>&1 | tail -10
```

**Step 5: Commit**

```bash
git add src/style/ && git commit -m "feat: add CSS styles for remote indicator and connection modal"
```

---

## Task 11: Port Model Cycling Commands

**Files:**
- Modify: `src/main.ts`

This ports the model cycling commands from the user's injected `main.js` patch into the proper plugin source.

**Step 1: Read `src/core/types/models.ts`**

Understand the model types and `THINKING_BUDGETS` structure to use in the cycling logic.

**Step 2: Add model cycling commands in `onload()`**

Find where commands are registered in `src/main.ts` (search for `this.addCommand`). Add two new commands after the existing ones:

```typescript
    // Model cycling commands
    this.addCommand({
      id: 'cycle-model-up',
      name: 'Cycle model up (more capable)',
      callback: () => this.cycleModel('up'),
    });

    this.addCommand({
      id: 'cycle-model-down',
      name: 'Cycle model down (faster)',
      callback: () => this.cycleModel('down'),
    });
```

**Step 3: Add the `cycleModel` method to the plugin class**

```typescript
  private async cycleModel(direction: 'up' | 'down'): Promise<void> {
    const models = DEFAULT_CLAUDE_MODELS;
    const currentIndex = models.findIndex(m => m.value === this.settings.model);
    if (currentIndex === -1) return;

    const newIndex = direction === 'up'
      ? (currentIndex + 1) % models.length
      : (currentIndex - 1 + models.length) % models.length;

    const newModel = models[newIndex];
    this.settings.model = newModel.value as ClaudeModel;

    // Set appropriate thinking budget for the new model
    const defaultBudgets: Record<string, ThinkingBudget> = {
      haiku: 'off',
      sonnet: 'off',
      opus: 'medium',
    };
    this.settings.thinkingBudget = defaultBudgets[newModel.value] ?? 'off';

    await this.saveSettings();

    // Refresh UI
    const view = this.getView();
    view?.refreshModelSelector();
    view?.refreshThinkingBudgetSelector();

    new Notice(`Model: ${newModel.label}`);
  }
```

Ensure the necessary imports are available at the top of `main.ts`:
- `DEFAULT_CLAUDE_MODELS` from `core/types`
- `Notice` from `obsidian` (likely already imported)

Check if `getView()` returns the `ClaudianView` and whether it has `refreshModelSelector` / `refreshThinkingBudgetSelector` methods. If not, route through the tab manager.

**Step 4: Build to verify**

```bash
cd /Users/staroseltsev/coding/claudian-ssh && npx tsc --noEmit 2>&1 | head -20
```

**Step 5: Commit**

```bash
git add src/main.ts && git commit -m "feat: add model cycling commands (cycle-model-up, cycle-model-down)"
```

---

## Task 12: Port CSS Snippet — User Message Styling

**Files:**
- Modify: `src/style/` (find the appropriate component CSS file)

**Step 1: Find the existing user message styling**

Search for `.claudian-message-user` in the style directory. Add or modify the rule:

```css
.claudian-message-user {
  background: rgba(217, 119, 87, 0.12) !important;
}
```

**Step 2: Find the thinking indicator styling**

Search for `.claudian-thinking` in the style directory. Add or modify:

```css
.claudian-thinking {
  font-size: 13px !important;
}
```

**Step 3: Build to verify**

```bash
cd /Users/staroseltsev/coding/claudian-ssh && npm run build 2>&1 | tail -10
```

**Step 4: Commit**

```bash
git add src/style/ && git commit -m "feat: add user message styling and thinking font size fix"
```

---

## Task 13: Full Build & Smoke Test

**Step 1: Clean build**

```bash
cd /Users/staroseltsev/coding/claudian-ssh && npm run build 2>&1
```

Expected: Build succeeds with `main.js`, `manifest.json`, `styles.css` output.

**Step 2: Run existing tests**

```bash
cd /Users/staroseltsev/coding/claudian-ssh && npm test 2>&1 | tail -30
```

Expected: All existing tests pass (our changes don't break anything).

**Step 3: Manual smoke test checklist**

Copy built files to vault:
```bash
cp main.js manifest.json styles.css ~/obsidian-vault-base/.obsidian/plugins/claudian/
```

In Obsidian:
1. Reload plugin (Ctrl+R or toggle off/on)
2. Open Settings → Claudian → verify "Remote Execution" section appears
3. Enable remote mode → verify extra fields appear
4. Close settings → verify remote indicator shows in bottom bar as `Remote: --`
5. Click remote indicator → verify connection modal opens
6. Modal should run `dev list` and show discovered hosts (or manual input if no dev CLI)
7. Enter a host → click Test & Connect → verify two-step test runs
8. On success → verify indicator turns green with hostname
9. Send a message → verify it routes through SSH to remote Claude
10. Test model cycling: Cmd+P → "Cycle model up" → verify model changes

**Step 4: Commit any fixes**

```bash
git add -A && git commit -m "fix: address build/test issues from integration"
```
