/**
 * Promise-returning wrapper for RemoteConnectionModal.
 * Returns the selected host on successful connection, or null if cancelled.
 */

import type { App } from 'obsidian';

import type { RemoteSettings } from '../../core/types/settings';
import { RemoteConnectionModal } from '../../features/settings/ui/RemoteConnectionModal';

export function chooseRemoteHost(
  app: App,
  getRemoteSettings: () => RemoteSettings
): Promise<string | null> {
  return new Promise(resolve => {
    let resolved = false;

    const modal = new RemoteConnectionModal(app, {
      getRemoteSettings,
      onConnect: async (host: string) => {
        resolved = true;
        resolve(host);
      },
      onDisconnect: async () => {
        resolved = true;
        resolve(null);
      },
    });

    // Intercept close to resolve with null if not already resolved
    const originalOnClose = modal.onClose.bind(modal);
    modal.onClose = () => {
      originalOnClose();
      if (!resolved) {
        resolved = true;
        resolve(null);
      }
    };

    modal.open();
  });
}
