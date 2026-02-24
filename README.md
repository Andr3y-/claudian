# Claudian SSH

> **Fork of [Claudian](https://github.com/YishenTu/claudian)** with SSH remote execution support and Meta OnDemand (OD) integration.

An Obsidian plugin that embeds Claude Code as an AI collaborator in your vault. This fork adds the ability to run Claude Code on a remote host over SSH while controlling it from your local Obsidian instance.

## Setup

### Prerequisites

- [Claude Code CLI](https://code.claude.com/docs/en/overview) installed **on the remote host**
- Obsidian v1.8.9+ on your local machine
- SSH access to the remote host (key-based auth or 2FA supported)

### Installation

1. Build the plugin:
   ```bash
   cd /path/to/claudian-ssh
   npm install
   npm run build
   ```

2. Copy the built files to your vault's plugin folder:
   ```bash
   cp main.js styles.css manifest.json /path/to/vault/.obsidian/plugins/claudian/
   ```

3. Enable Claudian in Obsidian: Settings > Community plugins > Enable "Claudian"

### Connecting to a Remote Host

1. Open Claudian settings > **Remote Execution**
2. Enable **Remote mode**
3. Fill in your remote host details:
   - **Host**: hostname or IP (e.g., `142133.od.fbinfra.net`)
   - **User**: SSH username (e.g., `svcscm`)
   - **Remote CWD**: working directory on the remote host (e.g., `~/gdrive`)
   - **Claude CLI path**: path to `claude` on the remote host (leave empty for auto-detection)
   - **Extra SSH args**: additional SSH flags (optional)
4. Click **Test & Connect**

### Two-Factor Authentication (2FA)

If your SSH setup requires 2FA (e.g., Meta's Duo auth), Claudian detects this automatically and shows a tunnel command. The flow:

1. Click **Test & Connect** — Claudian detects 2FA is needed
2. Copy the displayed tunnel command
3. Run it in your terminal — complete the 2FA prompt (Duo push, etc.)
4. Click **Test & Connect** again — Claudian multiplexes through the authenticated tunnel

The tunnel persists for 1 hour (`ControlPersist=3600`). Once it expires, repeat the process.

### OnDemand Discovery

For Meta ODs, click **Discover OD** to auto-detect running OnDemand instances via `dev list`. Select one and it auto-fills the host/user fields.

### Deploying Updates to the Remote Plugin Folder

After building locally:
```bash
npm run build
scp main.js styles.css manifest.json <host>:/path/to/vault/.obsidian/plugins/claudian/
```

Increment `SSH_BUILD_VERSION` in `src/features/chat/constants.ts` before building — the `ssh-vN` label in the header lets you verify the running version matches.

### Enabling Fast Mode (Opus 4.6)

On the remote host, add to `~/.claude/settings.json`:
```json
{"fastMode": true}
```
Then restart the Claude session (toggle remote mode off/on, or start a new conversation).

---

## What's Different from Vanilla Claudian

### SSH Remote Execution

Run Claude Code on a remote machine while keeping the Obsidian UI local. The remote host handles all file operations, bash commands, and tool calls — your local machine only renders the chat.

**Architecture:**

| Module | File(s) | Purpose |
|--------|---------|---------|
| SSH args | `src/core/remote/sshArgs.ts` | SSH arguments with ControlMaster multiplexing |
| Connection manager | `src/core/remote/SshConnectionManager.ts` | Connection testing, OD discovery, 2FA detection |
| Custom spawn | `src/core/agent/customSpawn.ts` | Spawns Claude CLI over SSH instead of locally |
| Remote settings | `src/core/types/settings.ts` | `remoteEnabled`, `remoteHost`, `remoteUser`, `remoteCwd`, etc. |
| Query options | `src/core/agent/QueryOptionsBuilder.ts` | Uses remote CWD for system prompt and SDK paths |
| UI: Settings | `src/features/settings/ui/RemoteSettingsSection.ts` | Remote configuration panel |
| UI: Connection modal | `src/features/settings/ui/RemoteConnectionModal.ts` | Test & Connect with OD discovery and tunnel instructions |
| UI: Status indicator | `src/features/chat/ui/InputToolbar.ts` | Connection status in toolbar |

**ControlMaster multiplexing:**

```
Terminal (once):  ssh -o ControlMaster=yes -o ControlPath=/tmp/claudian-ssh-%C -o ControlPersist=3600 <host>
                  → Authenticates (including 2FA), creates persistent socket

Obsidian (many):  ssh -o ControlMaster=auto -o ControlPath=/tmp/claudian-ssh-%C <host> claude ...
                  → Multiplexes through existing socket, no re-auth needed
```

### Other Additions

- **Per-tab connection type**: Each tab carries its own connection type (local or remote), chosen at creation time via a picker modal. Local tabs never touch the remote host, even on cold-start fallback. Remote tabs persist their host across reloads.
- **Keyboard shortcuts**: `Option+1-5` switches tabs by index, `Option+W` closes the active tab (with confirmation if it has messages).
- **Tab close confirmation**: Closing a tab with an active conversation prompts for confirmation.
- **Session expiration recovery**: When a remote session expires, a Notice is shown and the conversation restarts cleanly instead of failing silently.
- **Model cycling commands**: Command palette actions to cycle through models without opening settings (`src/core/commands/builtInCommands.ts`)
- **Build version indicator**: `ssh-vN` label in the header for verifying which build is running (`src/features/chat/constants.ts`)
- **CSS tweaks**: User message background color, thinking block font size, remote indicator and connection modal styles

---

## Vanilla Claudian

*Everything below is from the upstream [Claudian](https://github.com/YishenTu/claudian) project.*

---

![Preview](Preview.png)

An Obsidian plugin that embeds Claude Code as an AI collaborator in your vault. Your vault becomes Claude's working directory, giving it full agentic capabilities: file read/write, search, bash commands, and multi-step workflows.

## Features

- **Full Agentic Capabilities**: Leverage Claude Code's power to read, write, and edit files, search, and execute bash commands, all within your Obsidian vault.
- **Context-Aware**: Automatically attach the focused note, mention files with `@`, exclude notes by tag, include editor selection (Highlight), and access external directories for additional context.
- **Vision Support**: Analyze images by sending them via drag-and-drop, paste, or file path.
- **Inline Edit**: Edit selected text or insert content at cursor position directly in notes with word-level diff preview and read-only tool access for context.
- **Instruction Mode (`#`)**: Add refined custom instructions to your system prompt directly from the chat input, with review/edit in a modal.
- **Slash Commands**: Create reusable prompt templates triggered by `/command`, with argument placeholders, `@file` references, and optional inline bash substitutions.
- **Skills**: Extend Claudian with reusable capability modules that are automatically invoked based on context, compatible with Claude Code's skill format.
- **Custom Agents**: Define custom subagents that Claude can invoke, with support for tool restrictions and model overrides.
- **Claude Code Plugins**: Enable Claude Code plugins installed via the CLI, with automatic discovery from `~/.claude/plugins` and per-vault configuration. Plugin skills, agents, and slash commands integrate seamlessly.
- **MCP Support**: Connect external tools and data sources via Model Context Protocol servers (stdio, SSE, HTTP) with context-saving mode and `@`-mention activation.
- **Advanced Model Control**: Select between Haiku, Sonnet, and Opus, configure custom models via environment variables, fine-tune thinking budget, and enable Sonnet with 1M context window (requires Max subscription).
- **Plan Mode**: Toggle plan mode via Shift+Tab in the chat input. Claudian explores and designs before implementing, presenting a plan for approval with options to approve in a new session, continue in the current session, or provide feedback.
- **Security**: Permission modes (YOLO/Safe/Plan), safety blocklist, and vault confinement with symlink-safe checks.
- **Claude in Chrome**: Allow Claude to interact with Chrome through the `claude-in-chrome` extension.

## Requirements

- [Claude Code CLI](https://code.claude.com/docs/en/overview) installed (strongly recommend install Claude Code via Native Install)
- Obsidian v1.8.9+
- Claude subscription/API or Custom model provider that supports Anthropic API format ([Openrouter](https://openrouter.ai/docs/guides/guides/claude-code-integration), [Kimi](https://platform.moonshot.ai/docs/guide/agent-support), [GLM](https://docs.z.ai/devpack/tool/claude), [DeepSeek](https://api-docs.deepseek.com/guides/anthropic_api), etc.)
- Desktop only (macOS, Linux, Windows)

## Installation

### From GitHub Release (recommended)

1. Download `main.js`, `manifest.json`, and `styles.css` from the [latest release](https://github.com/YishenTu/claudian/releases/latest)
2. Create a folder called `claudian` in your vault's plugins folder:
   ```
   /path/to/vault/.obsidian/plugins/claudian/
   ```
3. Copy the downloaded files into the `claudian` folder
4. Enable the plugin in Obsidian:
   - Settings → Community plugins → Enable "Claudian"

### Using BRAT

[BRAT](https://github.com/TfTHacker/obsidian42-brat) (Beta Reviewers Auto-update Tester) allows you to install and automatically update plugins directly from GitHub.

1. Install the BRAT plugin from Obsidian Community Plugins
2. Enable BRAT in Settings → Community plugins
3. Open BRAT settings and click "Add Beta plugin"
4. Enter the repository URL: `https://github.com/YishenTu/claudian`
5. Click "Add Plugin" and BRAT will install Claudian automatically
6. Enable Claudian in Settings → Community plugins

> **Tip**: BRAT will automatically check for updates and notify you when a new version is available.

### From source (development)

1. Clone this repository into your vault's plugins folder:
   ```bash
   cd /path/to/vault/.obsidian/plugins
   git clone https://github.com/YishenTu/claudian.git
   cd claudian
   ```

2. Install dependencies and build:
   ```bash
   npm install
   npm run build
   ```

3. Enable the plugin in Obsidian:
   - Settings → Community plugins → Enable "Claudian"

### Development

```bash
# Watch mode
npm run dev

# Production build
npm run build
```

> **Tip**: Copy `.env.local.example` to `.env.local` or `npm install` and setup your vault path to auto-copy files during development.

## Usage

**Two modes:**
1. Click the bot icon in ribbon or use command palette to open chat
2. Select text + hotkey for inline edit

Use it like Claude Code—read, write, edit, search files in your vault.

### Context

- **File**: Auto-attaches focused note; type `@` to attach other files
- **@-mention dropdown**: Type `@` to see MCP servers, agents, external contexts, and vault files
  - `@Agents/` shows custom agents for selection
  - `@mcp-server` enables context-saving MCP servers
  - `@folder/` filters to files from that external context (e.g., `@workspace/`)
  - Vault files shown by default
- **Selection**: Select text in editor, then chat—selection included automatically
- **Images**: Drag-drop, paste, or type path; configure media folder for `![[image]]` embeds
- **External contexts**: Click folder icon in toolbar for access to directories outside vault

### Features

- **Inline Edit**: Select text + hotkey to edit directly in notes with word-level diff preview
- **Instruction Mode**: Type `#` to add refined instructions to system prompt
- **Slash Commands**: Type `/` for custom prompt templates or skills
- **Skills**: Add `skill/SKILL.md` files to `~/.claude/skills/` or `{vault}/.claude/skills/`, recommended to use Claude Code to manage skills
- **Custom Agents**: Add `agent.md` files to `~/.claude/agents/` (global) or `{vault}/.claude/agents/` (vault-specific); select via `@Agents/` in chat, or prompt Claudian to invoke agents
- **Claude Code Plugins**: Enable plugins via Settings → Claude Code Plugins, recommended to use Claude Code to manage plugins
- **MCP**: Add external tools via Settings → MCP Servers; use `@mcp-server` in chat to activate

## Configuration

### Settings

**Customization**
- **User name**: Your name for personalized greetings
- **Excluded tags**: Tags that prevent notes from auto-loading (e.g., `sensitive`, `private`)
- **Media folder**: Configure where vault stores attachments for embedded image support (e.g., `attachments`)
- **Custom system prompt**: Additional instructions appended to the default system prompt (Instruction Mode `#` saves here)
- **Enable auto-scroll**: Toggle automatic scrolling to bottom during streaming (default: on)
- **Auto-generate conversation titles**: Toggle AI-powered title generation after the first user message is sent
- **Title generation model**: Model used for auto-generating conversation titles (default: Auto/Haiku)
- **Vim-style navigation mappings**: Configure key bindings with lines like `map w scrollUp`, `map s scrollDown`, `map i focusInput`

**Hotkeys**
- **Inline edit hotkey**: Hotkey to trigger inline edit on selected text
- **Open chat hotkey**: Hotkey to open the chat sidebar

**Slash Commands**
- Create/edit/import/export custom `/commands` (optionally override model and allowed tools)

**MCP Servers**
- Add/edit/verify/delete MCP server configurations with context-saving mode

**Claude Code Plugins**
- Enable/disable Claude Code plugins discovered from `~/.claude/plugins`
- User-scoped plugins available in all vaults; project-scoped plugins only in matching vault

**Safety**
- **Load user Claude settings**: Load `~/.claude/settings.json` (user's Claude Code permission rules may bypass Safe mode)
- **Enable command blocklist**: Block dangerous bash commands (default: on)
- **Blocked commands**: Patterns to block (supports regex, platform-specific)
- **Allowed export paths**: Paths outside the vault where files can be exported (default: `~/Desktop`, `~/Downloads`). Supports `~`, `$VAR`, `${VAR}`, and `%VAR%` (Windows).

**Environment**
- **Custom variables**: Environment variables for Claude SDK (KEY=VALUE format, supports `export ` prefix)
- **Environment snippets**: Save and restore environment variable configurations

**Advanced**
- **Claude CLI path**: Custom path to Claude Code CLI (leave empty for auto-detection)

## Safety and Permissions

| Scope | Access |
|-------|--------|
| **Vault** | Full read/write (symlink-safe via `realpath`) |
| **Export paths** | Write-only (e.g., `~/Desktop`, `~/Downloads`) |
| **External contexts** | Full read/write (session-only, added via folder icon) |

- **YOLO mode**: No approval prompts; all tool calls execute automatically (default)
- **Safe mode**: Approval prompt per tool call; Bash requires exact match, file tools allow prefix match
- **Plan mode**: Explores and designs a plan before implementing. Toggle via Shift+Tab in the chat input

## Privacy & Data Use

- **Sent to API**: Your input, attached files, images, and tool call outputs. Default: Anthropic; custom endpoint via `ANTHROPIC_BASE_URL`.
- **Local storage**: Settings, session metadata, and commands stored in `vault/.claude/`; session messages in `~/.claude/projects/` (SDK-native); legacy sessions in `vault/.claude/sessions/`.
- **No telemetry**: No tracking beyond your configured API provider.

## Troubleshooting

### Claude CLI not found

If you encounter `spawn claude ENOENT` or `Claude CLI not found`, the plugin can't auto-detect your Claude installation. Common with Node version managers (nvm, fnm, volta).

**Solution**: Find your CLI path and set it in Settings → Advanced → Claude CLI path.

| Platform | Command | Example Path |
|----------|---------|--------------|
| macOS/Linux | `which claude` | `/Users/you/.volta/bin/claude` |
| Windows (native) | `where.exe claude` | `C:\Users\you\AppData\Local\Claude\claude.exe` |
| Windows (npm) | `npm root -g` | `{root}\@anthropic-ai\claude-code\cli.js` |

> **Note**: On Windows, avoid `.cmd` wrappers. Use `claude.exe` or `cli.js`.

**Alternative**: Add your Node.js bin directory to PATH in Settings → Environment → Custom variables.

### npm CLI and Node.js not in same directory

If using npm-installed CLI, check if `claude` and `node` are in the same directory:
```bash
dirname $(which claude)
dirname $(which node)
```

If different, GUI apps like Obsidian may not find Node.js.

**Solutions**:
1. Install native binary (recommended)
2. Add Node.js path to Settings → Environment: `PATH=/path/to/node/bin`

**Still having issues?** [Open a GitHub issue](https://github.com/YishenTu/claudian/issues) with your platform, CLI path, and error message.

## Architecture

```
src/
├── main.ts                      # Plugin entry point
├── core/                        # Core infrastructure
│   ├── agent/                   # Claude Agent SDK wrapper (ClaudianService)
│   ├── agents/                  # Custom agent management (AgentManager)
│   ├── commands/                # Slash command management (SlashCommandManager)
│   ├── hooks/                   # PreToolUse/PostToolUse hooks
│   ├── images/                  # Image caching and loading
│   ├── mcp/                     # MCP server config, service, and testing
│   ├── plugins/                 # Claude Code plugin discovery and management
│   ├── prompts/                 # System prompts for agents
│   ├── sdk/                     # SDK message transformation
│   ├── security/                # Approval, blocklist, path validation
│   ├── storage/                 # Distributed storage system
│   ├── tools/                   # Tool constants and utilities
│   └── types/                   # Type definitions
├── features/                    # Feature modules
│   ├── chat/                    # Main chat view + UI, rendering, controllers, tabs
│   ├── inline-edit/             # Inline edit service + UI
│   └── settings/                # Settings tab UI
├── shared/                      # Shared UI components and modals
│   ├── components/              # Input toolbar bits, dropdowns, selection highlight
│   ├── mention/                 # @-mention dropdown controller
│   ├── modals/                  # Instruction modal
│   └── icons.ts                 # Shared SVG icons
├── i18n/                        # Internationalization (10 locales)
├── utils/                       # Modular utility functions
└── style/                       # Modular CSS (→ styles.css)
```

## Roadmap

- [x] Claude Code Plugin support
- [x] Custom agent (subagent) support
- [x] Claude in Chrome support
- [x] `/compact` command
- [x] Plan mode
- [x] `rewind` and `fork` support (including `/fork` command)
- [x] `!command` support
- [ ] Tool renderers refinement
- [ ] Hooks and other advanced features
- [ ] More to come!

## License

Licensed under the [MIT License](LICENSE).

## Star History

[![Star History Chart](https://api.star-history.com/svg?repos=YishenTu/claudian&type=date&legend=top-left)](https://www.star-history.com/#YishenTu/claudian&type=date&legend=top-left)

## Acknowledgments

- [Obsidian](https://obsidian.md) for the plugin API
- [Anthropic](https://anthropic.com) for Claude and the [Claude Agent SDK](https://platform.claude.com/docs/en/agent-sdk/overview)
