---
name: setup
description: One-time setup for gpu-guard, the Slack channel that frees the user's GPU when a labmate asks. Use when the user runs /gpu-guard:setup, asks to configure or check gpu-guard, or wants to change one of its settings.
user-invocable: true
argument-hint: "[status | set KEY=VALUE]"
allowed-tools:
  - Read
  - Write
  - Edit
  - AskUserQuestion
  - Bash(echo *)
  - Bash(command -v *)
  - Bash(mkdir *)
  - Bash(chmod *)
  - Bash(cp *)
  - Bash(nvidia-smi -L)
  - Bash(hostname *)
  - Bash(claude auth status*)
  - Bash(gpu-guard *)
  - Bash(~/.local/bin/gpu-guard *)
---

# /gpu-guard:setup

gpu-guard runs a locked-down Claude Code session on the user's GPU node. It listens to one Slack conversation. When a labmate asks for a GPU, it stops the user's processes on one GPU (SIGTERM, then SIGKILL after a grace period) and replies in the thread. That session can only check GPU status, free that one GPU, and reply in Slack.

All settings live in one file, `<state>/config.env`. Resolve `<state>` first:

```bash
echo "${GPU_GUARD_STATE_DIR:-${CLAUDE_CONFIG_DIR:-$HOME/.claude}/channels/gpu-guard}"
```

Plugin files are in `${CLAUDE_PLUGIN_ROOT}`. Arguments: `$ARGUMENTS`

## Dispatch

- **`set KEY=VALUE`**: update or add that one line in `config.env`, keep every other line, `chmod 600` the file, and say the change applies after `gpu-guard stop && gpu-guard start` on the GPU node.
- **`status`, or no arguments and `config.env` exists**: show the current settings with tokens masked to their first 9 characters, whether `gpu-guard` is on the PATH, whether `~/.bashrc` contains `gpu-guard autostart`, and the output of `gpu-guard status`. End with one concrete next step.
- **No arguments and no `config.env`**: run the full setup below.

## Full setup

Keep the user's effort low. Ask grouped questions with AskUserQuestion where you can, and never repeat a token back in full.

1. **Check the machine.** Run `command -v bun tmux claude` and `nvidia-smi -L`. The home directory is usually shared between login and GPU nodes, so a missing `nvidia-smi` here is fine. Only mention it. If `bun` is missing, give `curl -fsSL https://bun.sh/install | bash` and offer to run it. If `tmux` is missing, say it is needed on the GPU node.

2. **Create the Slack app.** One app per person, because two guards sharing an app would each get only half of the messages. Tell the user:
   - Open https://api.slack.com/apps?new_app=1, choose **From a manifest**, pick the workspace, and paste the manifest. Show them the contents of `${CLAUDE_PLUGIN_ROOT}/slack-app-manifest.yaml`. Suggest renaming the app to "GPU Guard (their name)".
   - **Basic Information > App-Level Tokens > Generate** with scope `connections:write`. That gives the `xapp-` token.
   - **Install App > Install to Workspace**. That gives the `xoxb-` bot token.
   - Add the app to the Slack conversation: in a channel, `/invite @<app name>`. A group DM may not accept apps. In that case, convert it to a private channel first (click the conversation name, then **Convert to a private channel**).
   - The channel ID is at the bottom of the conversation's details (starts with `C`, `G` or `D`). Member IDs come from a profile: **⋮ > Copy member ID** (start with `U`).

3. **Collect the settings.** Offer that they can paste the tokens here or put them in the file themselves.

   | Key | Meaning | Default |
   | - | - | - |
   | `SLACK_BOT_TOKEN` | `xoxb-...` | required |
   | `SLACK_APP_TOKEN` | `xapp-...` | required |
   | `SLACK_CHANNEL_ID` | the conversation to listen to | required |
   | `OWNER_ID` | the user's own member ID, used to detect @mentions | required |
   | `ALLOWED_USER_IDS` | who may trigger it, comma-separated member IDs, or `*` for everyone in the conversation. Include `OWNER_ID` only if they want to test it themselves | required |
   | `MENTION_WORDS` | words that mean "this person". The first one is used as their name in replies. The host name is always added. E.g. `onur,monurcan,voltash` | their first name |
   | `TRIGGER` | `mention`: act only when a message names them, @mentions them or names this host. `any`: act on every GPU request | `mention` for groups with several people, `any` for a 1:1 setup |
   | `GUARD_GPU` | index or UUID from `nvidia-smi -L` | `1` |
   | `GRACE_SECONDS` | time between SIGTERM and SIGKILL, for checkpointing | `30` |
   | `KILL_GROUP` | `1` also signals each job's process group, which stops launchers like `torchrun` | `0` |
   | `MODEL` | model for the guard session | `sonnet` |
   | `DRY_RUN` | `1` reports only. Start with `1` | `1` |

4. **Write the file.** `mkdir -p <state>`, write `<state>/config.env` with one `KEY=value` per line and no quotes, then `chmod 600` it.

5. **Install the launcher.** Run `mkdir -p ~/.local/bin`, then `cp ${CLAUDE_PLUGIN_ROOT}/bin/gpu-guard ~/.local/bin/gpu-guard`, then `chmod +x ~/.local/bin/gpu-guard`. If `~/.local/bin` is not on `PATH`, offer to add `export PATH="$HOME/.local/bin:$PATH"` to `~/.bashrc`.

6. **Offer autostart.** With `gpu-guard autostart on`, every interactive shell on a machine with `nvidia-smi` starts the guard in the background if it isn't already running somewhere. Ask before turning it on.

7. **Finish** with the next steps, in this order:
   - On the GPU node: `gpu-guard start` (or just open a shell there, with autostart). It confirms Claude Code's development-channel prompt by itself, but only when gpu-guard is the sole channel listed. That prompt appears because gpu-guard is not on Anthropic's approved channel list.
   - Ask a labmate to post something like "@them can I use a GPU?". The guard should reply with what it *would* stop.
   - Then `/gpu-guard:setup set DRY_RUN=0` and restart with `gpu-guard stop && gpu-guard start`.
   - `gpu-guard attach` shows the session. `gpu-guard status` shows where it runs.

## Notes

- The server reads `config.env` only when it starts. Every change needs a restart on the GPU node.
- Only the user's own processes are ever touched, and only on `GUARD_GPU`.
- The guard session needs a working Claude Code login on the GPU node. Run `claude` there once if `gpu-guard start` says it can't start.
