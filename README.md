# gpu-guard

A Claude Code plugin for sharing interactive GPU nodes. When a labmate asks for a GPU in your Slack group, a Claude Code session on your GPU node stops your jobs on one GPU and replies in the thread. Jobs get SIGTERM first and a grace period, so they can save a checkpoint.

```
labmate in Slack ──► your Slack app ──► gpu-guard channel ──► Claude Code session on the GPU node
                                             ▲                          │
                                             └─ gpu_status · free_gpu · reply
```

## Install once

In Claude Code:

```
/plugin marketplace add monurcan/gpu-guard        # or a local path to this folder
/plugin install gpu-guard@gpu-guard
/gpu-guard:setup
```

`/gpu-guard:setup` walks you through creating your Slack app (from the included manifest) and writes `~/.claude/channels/gpu-guard/config.env`. It also installs the `gpu-guard` command and can turn on autostart.

## Use

| Command | What it does |
| - | - |
| `gpu-guard start` | Start on this host, in tmux. Run it on the GPU node |
| `gpu-guard stop` | Stop it |
| `gpu-guard attach` | Watch the session (detach with `Ctrl-b d`) |
| `gpu-guard status` | Whether it runs, and on which host |
| `gpu-guard autostart on` | Start automatically whenever you open a shell on a GPU machine |

Start with `DRY_RUN=1` (the default from setup). Once the replies look right, run `/gpu-guard:setup set DRY_RUN=0` and restart.

## What the guard can and can't do

- The session has no shell and no file access. It can only check GPU status, stop **your** processes on **one** configured GPU, and reply in the Slack thread.
- Only listed Slack members reach it. In `TRIGGER=mention` mode it acts only when a message names you, @mentions you, or names the host.
- Only one guard runs per person. A second copy on the same host replaces the first, and a copy on another host stays offline while the first is alive.

## Requirements

- Claude Code logged in on the GPU node. On Team/Enterprise plans an admin must enable channels.
- `bun` and `tmux` on the GPU node, and outbound internet access to `slack.com` and Anthropic.
- Your own Slack app. Socket Mode splits events across connections, so apps can't be shared between people.

## Notes

- Channels are a Claude Code research preview. gpu-guard isn't on Anthropic's approved channel list, so it runs with `--dangerously-load-development-channels`. `gpu-guard start` confirms that prompt only when gpu-guard is the only channel listed.
- Each message from an allowed sender costs one Claude turn. Set `MODEL=haiku` to make that cheaper.
- To checkpoint on SIGTERM:
  ```python
  import signal, sys
  def on_term(*_):
      save_checkpoint(); sys.exit(0)
  signal.signal(signal.SIGTERM, on_term)
  ```
