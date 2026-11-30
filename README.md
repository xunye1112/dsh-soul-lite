# dsh-soul-lite

One persona card, injected into the system prompt of a [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) agent. Editable from the plugin settings page, and revisable by the agent itself.

No multi-persona switching. No long-term memory. No tool-name collisions.

---

## What it does

| | |
|---|---|
| Injects one persona card | Yes, unconditionally, at every prompt assembly |
| Injection position | Prompt section `soul:persona`, `order: 0` — after the deployment persona prefix (model-name introduction), before first-party tool guidance |
| Multi-persona | No. One card only |
| Per-session / per-workspace switching | No |
| Long-term memory | No. Use [`dsh-memory-pro`](https://github.com/QIANLING-0831/dsh-memory-pro) for that |
| Agent tools | `soul_read`, `soul_update` |
| Edit entry | Plugin Manager → dsh-soul-lite |
| Markdown mirror | `<DSH_HOME>/persona/<card>.md`, read-only export for Obsidian or git |

## Why this exists

`dsh-soul-md` is a full persona + long-term memory plugin. If you want **only** the persona card, it costs you more than it gives: it registers `memory_append`, `memory_read`, `memory_search`, `memory_rewrite` and `memory_digest`, and `dsh-tools` **rejects a duplicate tool registration in the same layer with a throw**. Those names collide head-on with a dedicated memory plugin.

dsh-soul-lite registers exactly two tools — `soul_read` and `soul_update` — and keeps the `memory_*` namespace free.

## Install

From GitHub:

```bash
dsh plugin --profile desktop add github:xunye1112/dsh-soul-lite
```

From a packed tarball (what you get from `pnpm pack`):

```bash
pnpm pack
dsh plugin --profile desktop add ./dsh-soul-lite-1.0.0.tgz
```

Then restart DeepSeek Harness.

> **Do not install this from a plain local directory.** `dsh plugin add <dir>`
> symlinks the checkout into the profile, and plugin code outside `$DSH_HOME`
> does not load — see [Things that will bite you](#things-that-will-bite-you).
> Use a tarball or the `github:` source above.

> **Do not enable this alongside `dsh-soul-md`.** Both register `soul_read` and `soul_update`, and the same duplicate rule applies — whichever activates second throws and its plugin fails to start.

## Usage

The factory default card is deliberately generic and contains no names or personal
detail. Replace it:

- **Settings panel** — Plugin Manager → dsh-soul-lite → card name + body → Save
- **From the agent** — ask it to revise its own card; it calls `soul_update`
- **In your editor** — see the Markdown mirror below

Card edits take effect from the **next message**; no restart needed.

### Markdown mirror

Every save also writes a read-only export to:

```
<DSH_HOME>/persona/<card name>.md
```

The mirror exists so you can read the card in Obsidian or track it in git.
**Editing the mirror does not change the prompt** — edit it on the settings page
or through `soul_update`. (It is an export, not a second source of truth.)

## Configuration

| Field | Default | Meaning |
|---|---|---|
| `cards` | `{}` | Card name → Markdown body |
| `active` | `''` | Card name to inject; empty injects nothing |
| `order` | `0` | Prompt ordering, ascending (smaller = earlier) |
| `soulMaxBytes` | `262144` | Byte ceiling for one card body |
| `exportDir` | `''` | Mirror directory; empty means `<DSH_HOME>/persona` |
| `skipSubagents` | `true` | Keep the card out of subagent prompts |

`order: 0` sits after the harness identity opener (−1000) and the deployment
persona prefix, and before first-party tool guidance. Negative values push the
card earlier. Changing `order` needs a plugin reload; card body edits do not.

## Tools

**`soul_read`** — returns the active card exactly as stored, plus its export path.

**`soul_update`** — replaces the active card with new Markdown. This is how the
persona grows: fold in stable traits as they show up, keep the card concise, and
update only when the change is real and stable.

## Things that will bite you

All three of these were found the hard way while building this plugin. They apply
to **any** DSH plugin, not just this one.

**1. `.volatile()` is required for editable config.**
`@deepseek-ai/dsh-settings` exposes only fields declared `.volatile()`. Ordinary
fields are stripped from the form projection and writes fail with
`Plugin entry "<id>" has no volatile fields`. Chain it after `.default()`:

```js
export const Config = z.object({
  cards:  z.dict(z.string(), z.string()).default({}).volatile(),
  active: z.string().default('').volatile(),
  order:  z.number().default(0),          // not editable at runtime → leave plain
});
```

**2. Volatile fields come back as LIVE REFERENCES, not values.**
A `.volatile()` field is read through an accessor. `cfg().cards['myCard']` returns
`undefined` and everything looks fine while the feature silently stops working.

```js
const unwrap = (v) => (v && typeof v.get === 'function' ? v.get() : v);
const cards = unwrap(cfg().cards);        // the actual dictionary
```

If you mark a numeric field volatile and hand it to `ctx.systemPrompt.section`,
you get `prompt section order must be a finite number` — because it arrives as a
reference object, not a number.

**3. A local-directory install becomes a `link:` and will not load.**
`dsh plugin add <dir>` symlinks the checkout into the profile. Plugin code outside
`$DSH_HOME` does not load — the row shows `enabled: true` but `fiberPhase: null`,
and no error is surfaced anywhere obvious. Pack a tarball and install that instead:

```bash
pnpm pack
dsh plugin --profile desktop add ./dsh-soul-lite-1.0.0.tgz
```

## Development

```bash
node --check index.js          # cheapest syntax gate
node scripts/smoke-client.mjs  # loads client.js, renders every failure mode
```

The smoke test renders the settings component against seven `configForms` shapes —
missing service, missing method, no scope, loading snapshot, happy path, throwing
getter, and a locale lookup that returns `undefined`. It exists because a DOM
assertion that only checks "is the element present" goes green while the subtree
has already blown up on an undefined child.

Keep the client half **plain ESM + `React.createElement`**. There is no build step
and JSX is not available in the browser module table.

## License

MIT
