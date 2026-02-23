/**
 * Remote connection modal: discover ODs, select host, test & connect.
 * Opened by clicking the remote indicator in the status bar.
 */

import { Modal, Notice } from 'obsidian';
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
        const infoText = host.info.replace(host.hostname, '').trim();
        if (infoText) {
          infoSpan.setText(infoText);
        }

        itemEl.addEventListener('click', () => {
          this.selectedHost = host.hostname;
          const radios = listEl.querySelectorAll('input[type=radio]') as NodeListOf<HTMLInputElement>;
          radios.forEach(r => { r.checked = r.value === this.selectedHost; });
          const items = listEl.querySelectorAll('.claudian-remote-host-item');
          items.forEach(i => i.removeClass('selected'));
          itemEl.addClass('selected');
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

    // Tunnel command area (hidden initially)
    const tunnelEl = contentEl.createDiv({ cls: 'claudian-remote-tunnel' });
    tunnelEl.style.display = 'none';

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
      tunnelEl.style.display = 'none';
      tunnelEl.empty();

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

        // Show tunnel setup command if 2FA is the issue
        if (sshResult.needsTunnel && sshResult.tunnelCommand) {
          this.renderTunnelInstructions(tunnelEl, sshResult.tunnelCommand);
        }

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
      setTimeout(() => this.close(), 800);
    });
  }

  /** Render tunnel setup instructions with a copyable command. */
  private renderTunnelInstructions(container: HTMLElement, command: string): void {
    container.empty();
    container.style.display = 'block';

    container.createDiv({ cls: 'claudian-remote-tunnel-label' })
      .setText('Run this in your terminal to establish the SSH tunnel:');

    const codeWrapper = container.createDiv({ cls: 'claudian-remote-tunnel-code' });
    const codeEl = codeWrapper.createEl('code');
    codeEl.setText(command);

    const copyBtn = codeWrapper.createEl('button', {
      text: 'Copy',
      cls: 'claudian-remote-tunnel-copy',
    });
    copyBtn.addEventListener('click', () => {
      navigator.clipboard.writeText(command);
      copyBtn.setText('Copied!');
      new Notice('Tunnel command copied to clipboard');
      setTimeout(() => copyBtn.setText('Copy'), 2000);
    });

    container.createDiv({ cls: 'claudian-remote-tunnel-hint' })
      .setText('After the tunnel is established, click "Test & Connect" again.');
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
