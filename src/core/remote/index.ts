export { attachSshErrorDetector } from './SshErrorDetector';
export { buildTunnelCommand, checkRemoteClaude, discoverHosts, testConnection } from './SshConnectionManager';
export type { ConnectionTestResult, DiscoveredHost } from './SshConnectionManager';
export { buildRemoteCommand, buildSshArgs, parseExtraSshArgs, shellEscape } from './sshArgs';
