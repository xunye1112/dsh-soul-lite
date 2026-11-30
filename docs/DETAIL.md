# Soul lite persona card

Injects **one** persona card into the system prompt, and gives you a small editor
on the plugin's settings page.

## What it does

| | |
|---|---|
| Injects the card | Yes, unconditionally on every prompt assembly |
| Injection position | Prompt section `soul:persona`, `order: 0` — after the deployment persona prefix (model-name introduction), before first-party tool guidance |
| Multi-persona | No. One card only |
| Per-session / per-workspace switching | No |
| Long-term memory | No. Use `dsh-memory-pro` for that |
| Agent tools | `soul_read`, `soul_update` |
| Edit entry | Plugin Manager / Settings → Soul lite persona card |

## Where the card lives

The plugin's own config (`cards` dictionary) is the **source of truth**.

Every save also writes a **read-only mirror** to:

```
<DSH_HOME>/persona/<card name>.md
```

On Windows with the default layout, `DSH_HOME` is `.dsh` under your home directory,
so the mirror lands at `\.dsh\persona\<card name>.md`.

The mirror exists so you can read the card in Obsidian or track it in git.
**Editing the mirror does not change the prompt** — edit it on the settings page
or ask the agent to run `soul_update`.

## Injection details

- The section text is a **function**, evaluated by `dsh-system-prompt` at every
  assembly. Editing the card takes effect from the **next message**; no restart.
- `order` is read once at registration. Changing it needs a plugin reload.
- `interpolate` is forced **off**. A persona card is free-form Markdown, and an
  unresolved `{{...}}` group would make prompt assembly throw.
- `skipSubagents` (default `true`) keeps the card out of subagent prompts so
  delegations do not pay for the persona on every child agent.

## Configuration

| Field | Default | Meaning |
|---|---|---|
| `cards` | `{}` | Card name → Markdown body |
| `active` | `''` | Card name to inject; empty injects nothing |
| `order` | `0` | Prompt ordering, ascending (smaller = earlier) |
| `soulMaxBytes` | `262144` | Byte ceiling for one card body |
| `exportDir` | `''` | Mirror directory; empty means `<DSH_HOME>/persona` |
| `skipSubagents` | `true` | Keep the card out of subagent prompts |

## Tools

**`soul_read`** — returns the active card exactly as stored, plus its export path.

**`soul_update`** — replaces the active card with new Markdown. This is how the
persona grows: fold in stable traits when they show up, and keep the card
concise. The write goes through the plugin settings service and refreshes the
mirror.

## Relationship to dsh-soul-md

This plugin replaces `dsh-soul-md` for the persona-card role. It deliberately
registers **no** `memory_*` tools, which is what frees `memory_search` and
`memory_read` for `dsh-memory-pro` — `dsh-soul-md` registers those names and
`dsh-tools` rejects a duplicate registration in the same layer with a throw.

**Do not enable both** `dsh-soul-md` and `dsh-soul-lite`: both register `soul_read`
and `soul_update`, and the same duplicate rule applies.

## Not verified

The editor panel's rendered appearance has not been checked in a live browser;
only the source and the slot contract were reviewed.
