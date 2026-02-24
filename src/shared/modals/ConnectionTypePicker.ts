/**
 * Modal for choosing connection type when creating a new tab.
 * Returns 'local' | 'remote' | null (cancelled).
 */

import { type App, Modal } from 'obsidian';

export type ConnectionType = 'local' | 'remote';

export function chooseConnectionType(app: App): Promise<ConnectionType | null> {
  return new Promise(resolve => {
    new ConnectionTypeModal(app, resolve).open();
  });
}

class ConnectionTypeModal extends Modal {
  private resolve: (type: ConnectionType | null) => void;
  private resolved = false;

  constructor(app: App, resolve: (type: ConnectionType | null) => void) {
    super(app);
    this.resolve = resolve;
  }

  onOpen() {
    this.setTitle('New tab connection');
    this.modalEl.addClass('claudian-connection-type-modal');

    const list = this.contentEl.createDiv({ cls: 'claudian-connection-type-list' });

    this.createOption(list, 'local', 'Local', 'Run Claude on this machine');
    this.createOption(list, 'remote', 'Remote', 'Connect to a remote OD via SSH');
  }

  private createOption(
    container: HTMLElement,
    type: ConnectionType,
    label: string,
    description: string
  ): void {
    const item = container.createDiv({ cls: 'claudian-connection-type-option' });
    item.createDiv({ cls: 'claudian-connection-type-label', text: label });
    item.createDiv({ cls: 'claudian-connection-type-desc', text: description });
    item.addEventListener('click', () => {
      this.resolved = true;
      this.resolve(type);
      this.close();
    });
  }

  onClose() {
    if (!this.resolved) {
      this.resolve(null);
    }
    this.contentEl.empty();
  }
}
