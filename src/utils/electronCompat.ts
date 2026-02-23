/**
 * Electron compatibility patches.
 *
 * Electron's bundled Node.js may not recognize AbortSignal as an EventTarget
 * in events.setMaxListeners(). The Claude Agent SDK calls setMaxListeners on
 * AbortSignal internally, which crashes in Electron. This patch wraps the
 * function to silently swallow that specific failure.
 */

let patched = false;

export function patchSetMaxListeners(): void {
  if (patched) return;
  patched = true;

  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const events = require('events');
  const original = events.setMaxListeners;

  events.setMaxListeners = function patchedSetMaxListeners(
    ...args: unknown[]
  ): void {
    try {
      return original.apply(events, args);
    } catch {
      // Electron's Node.js may not recognize AbortSignal as EventTarget.
      // Failing here only means the max-listener warning threshold isn't raised,
      // which is harmless.
    }
  };
}
