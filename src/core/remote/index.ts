export { buildRemoteCommand, buildSshArgs, parseExtraSshArgs, shellEscape } from './sshArgs';
export type { ConnectionTestResult, DiscoveredHost } from './SshConnectionManager';
export { buildTunnelCommand, checkRemoteClaude, discoverHosts, testConnection } from './SshConnectionManager';
export { attachSshErrorDetector } from './SshErrorDetector';
