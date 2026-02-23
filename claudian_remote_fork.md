# Claudian Remote Fork: SSH/OD Support

Build guide for forking the [Claudian](https://github.com/YishenTu/claudian) Obsidian plugin to run Claude Code on a remote Meta OD via SSH.

**Build this on your laptop** — the plugin runs inside Obsidian locally and SSHs into the OD.

---

## How It Works Today

```
Obsidian → Claudian → child_process.spawn("claude", args) → local Claude Code
                       ↑ stdin/stdout pipes via Agent SDK
```

## How It Will Work

```
Obsidian → Claudian → child_process.spawn("ssh", [host, "claude", args]) → OD Claude Code
                       ↑ stdin/stdout pipes forwarded over SSH (SDK unchanged)
```

The key insight: `@anthropic-ai/claude-agent-sdk` communicates via JSON over stdin/stdout pipes. SSH naturally forwards these. The SDK doesn't care where the process runs. We only need to change the **spawn function**.

---

## Prerequisites

1. `dev connect --hostname <OD>.od` running in a terminal (sets up SSH config)
2. Obsidian installed locally with vault pointing to `Google Drive → My Drive → claude/`
3. Node.js and npm on your laptop

---

## Phase 1: MVP — Remote Spawn (Core Change)

### Step 1: Fork and clone Claudian

```bash
git clone https://github.com/YishenTu/claudian.git claudian-remote
cd claudian-remote
npm install
```

### Step 2: Add remote settings to the settings interface

**File: `src/features/settings/` (settings interface/defaults)**

Add these fields:
```typescript
remoteEnabled: boolean;        // false
remoteHost: string;            // "" (e.g., "12345.od")
remoteUser: string;            // "" (defaults to system user)
remoteCwd: string;             // "~/gdrive"
remoteSshArgs: string;         // "-o ServerAliveInterval=30 -o ServerAliveCountMax=3"
```

### Step 3: Add settings UI section

**File: `src/features/settings/` (settings tab component)**

Add a "Remote Execution" section:
- Toggle: "Enable Remote Mode"
- Text: "SSH Host" (only shown when remote enabled)
- Text: "SSH User" (optional)
- Text: "Remote Working Directory" (default: ~/gdrive)
- Text: "Extra SSH Arguments"
- Button: "Test Connection" → runs `ssh <host> echo ok`

### Step 4: Modify the spawn function (THE core change)

**File: `src/core/agent/customSpawn.ts`**

Add a `spawnRemote()` branch alongside existing `spawnLocal()`:

```typescript
function spawnRemote(settings, command, args, signal) {
    const remoteCwd = settings.remoteCwd || '~/gdrive';
    const escapedArgs = args.map(a => shellEscape(a));
    const remoteCommand = `cd ${shellEscape(remoteCwd)} && ${command} ${escapedArgs.join(' ')}`;

    const sshArgs = [
        ...parseArgs(settings.remoteSshArgs),
        '-o', 'BatchMode=yes',       // Fail fast, don't prompt
        // NO -tt flag: preserves clean JSON stdio for the SDK
    ];
    if (settings.remoteUser) sshArgs.push('-l', settings.remoteUser);
    sshArgs.push(settings.remoteHost, remoteCommand);

    return spawn('ssh', sshArgs, {
        stdio: ['pipe', 'pipe', 'pipe'],
        signal,
    });
}
```

**Critical: Do NOT use `-tt` flag.** The SDK uses JSON over stdio. A pseudo-terminal would corrupt the stream with `\r\n` endings and echo.

### Step 5: Wire it up in QueryOptionsBuilder

**File: `src/core/agent/QueryOptionsBuilder.ts`**

Ensure the settings object is passed to `createCustomSpawnFunction()` so the spawn function knows whether remote mode is on.

### Step 6: Build and install

```bash
npm run build
# Copy main.js, manifest.json, styles.css to vault/.obsidian/plugins/claudian/
```

---

## Phase 2: Error Handling & Connection Management

### Step 7: SSH error detection

**File: `src/core/agent/customSpawn.ts`**

Add stderr monitoring on the spawned SSH process:
- "Connection refused" → Notice: "Is your OD running?"
- "Permission denied" → Notice: "Run `dev connect` to refresh your session"
- "Connection timed out" → Notice: "Check network/VPN"
- Exit code 255 → Notice: "SSH connection lost"

### Step 8: Connection test utility

**New file: `src/core/remote/SshConnectionManager.ts`**

- `testConnection()` — runs `ssh host echo __OK__` with 5s timeout
- `checkRemoteClaude()` — runs `ssh host claude --version`
- Used by the "Test Connection" button in settings

### Step 9: Status indicator in chat UI

Add a small indicator in the chat header:
- "Remote: 12345.od" when remote mode is active
- Error state when connection fails

---

## Phase 3: Polish

### Step 10: SSH multiplexing for performance

Add ControlMaster to default SSH args:
```
-o ControlMaster=auto
-o ControlPath=/tmp/claudian-ssh-%r@%h:%p
-o ControlPersist=600
```

Reuses a single SSH connection across multiple queries.

### Step 11: Documentation

- README section on remote mode setup
- Troubleshooting guide for common SSH issues

---

## Files to Modify/Create

| File | Action | Phase |
|------|--------|-------|
| Settings interface (types) | Modify — add remote fields | 1 |
| Settings tab (UI) | Modify — add Remote Execution section | 1 |
| `src/core/agent/customSpawn.ts` | Modify — add `spawnRemote()` branch | 1 |
| `src/core/agent/QueryOptionsBuilder.ts` | Modify — pass settings to spawn | 1 |
| `src/core/remote/SshConnectionManager.ts` | Create — connection test/health | 2 |
| Chat view component | Modify — remote status indicator | 2 |
| README.md | Modify — remote mode docs | 3 |

## Key Technical Decisions

| Decision | Choice | Rationale |
|----------|--------|-----------|
| `-tt` flag | No | SDK uses JSON over stdio; PTY corrupts the stream |
| `dev connect` automation | No | Requires YubiKey; user runs it manually first |
| SSH command | Plain `ssh` | After `dev connect`, `ssh hostname.od` just works |
| Working directory | `cd remoteCwd && claude` | Reliable; doesn't depend on CLI flags |
| Env forwarding | Don't forward local env | Remote OD has its own correct env |
| Auth failure | `BatchMode=yes` + clear error | Fail fast, don't hang on prompts |

## Risks

| Risk | Mitigation |
|------|------------|
| Claude CLI may check `isatty()` and behave differently | The SDK runs Claude in agent mode which is non-interactive by design |
| SSH connection drops mid-query | Detect exit code 255, show retry button |
| OD expires (18h lifetime) | Clear error message directing user to create new OD |
| Google Drive sync delay (15-30s) | Acceptable; user understands this from current workflow |

## Testing

1. Build locally: `npm run build`
2. Install in Obsidian vault (copy to `.obsidian/plugins/claudian/`)
3. Run `dev connect --hostname <OD>` in terminal
4. Enable remote mode in Claudian settings, enter OD hostname
5. Click "Test Connection" — should succeed
6. Send a message — should get response from OD's Claude Code
7. Ask Claude to create a file — verify it appears in local vault after ~15-30s sync
8. Kill SSH connection — verify graceful error handling

## Alternative Considered

**Jamie Wilson's sidebar plugin** already does OD connection from Obsidian, but it's a terminal wrapper (not the rich Claudian chat UI). This fork gives you the best of both: Claudian's UI + OD execution.
