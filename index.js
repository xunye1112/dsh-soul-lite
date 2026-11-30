/**
 * dsh-soul-lite — one persona card, injected into the system prompt.
 *
 * Deliberately minimal against dsh-soul-md (which this replaces):
 *   - exactly one card; no multi-persona, no per-session / per-workspace switching
 *   - no long-term memory (that belongs to dsh-memory-pro), so it registers only
 *     soul_read / soul_update and never collides on memory_* names
 *
 * Where the card lives: the plugin `config.cards` dictionary is the source of
 * truth. Every change is also exported to <personaDir>/<card>.md so it can be
 * read in Obsidian or tracked in git. The export is a READ-ONLY mirror — editing
 * that file does not change the prompt; edit it here or through soul_update.
 *
 * Injection uses FUNCTION text, which dsh-system-prompt evaluates on every
 * assembly with the agent context, so card edits apply from the next message.
 * `order` however is read at registration time; changing it needs a reload.
 *
 * `interpolate` is deliberately false: a persona card is free-form Markdown and
 * an accidental `{{...}}` group would otherwise make prompt assembly throw.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import z from "@deepseek-ai/schemastery";
import { resolveDshHome } from "@deepseek-ai/dsh-home-paths";
import { defineTool } from "@deepseek-ai/dsh-tools";

/** Cordis plugin name. Must match the Loader row id in cordis.patch.yml. */
const name = "dsh-soul-lite";
/** Services this plugin needs injected from the host tree. */
const inject = ["systemPrompt", "tools"];
/** Settings namespace owned by this plugin (row id). */
const NS = "dsh-soul-lite";

/**
 * Prompt section name. Kept identical to dsh-soul-md's so the persona lands in
 * the same place in the prompt; it is deliberately distinct from the
 * registry-owned `deployment:persona`.
 */
const SECTION_PERSONA = "soul:persona";

/** Runtime schema for the dsh-soul-lite row. */
const Config = z.object({
  /**
   * Only the fields the settings panel actually edits are `.volatile()`.
   *
   * `@deepseek-ai/dsh-settings` exposes exactly the volatile fields and refuses
   * writes with "Plugin entry has no volatile fields" when there are none. But
   * `.volatile()` also changes how a value is read back, and marking `order`
   * volatile made `ctx.systemPrompt.section` reject it as a non-finite number.
   * So: volatile on what must be editable, ordinary on what must stay a plain
   * number read once at registration.
   */
  /** Card name -> Markdown body. Exactly one card is expected. */
  cards: z.dict(z.string(), z.string()).default({}).volatile(),
  /** Name of the card to inject. Empty means "inject nothing". */
  active: z.string().default('').volatile(),
  /**
   * Prompt ordering, ascending. `0` places the card after the deployment
   * persona prefix (model-name introduction) and before first-party guidance.
   * Negative values push it earlier; -1000 is the harness identity opener.
   * Read once at registration — changing it needs a plugin reload.
   */
  order: z.number().default(0),
  /** Byte ceiling for one card body. */
  soulMaxBytes: z.number().default(256 * 1024),
  /** Export directory for the Markdown mirror. Empty means <dsh-home>/persona. */
  exportDir: z.string().default(''),
  /** Keep the card out of subagent prompts (saves tokens on every delegation). */
  skipSubagents: z.boolean().default(true),
});

const FILENAME_SAFE = /[\\/:*?"<>|\u0000-\u001f]/g;
const safeFileName = (cardName) => String(cardName).replace(FILENAME_SAFE, "_").trim() || "persona";

function apply(ctx, config) {
  /** Config may arrive as a live getter or a plain object depending on the host. */
  const cfg = () => (typeof config?.get === "function" ? config.get() : (config ?? {}));
  const byteLen = (text) => Buffer.byteLength(text, "utf8");

  /**
   * Volatile config fields arrive as LIVE REFERENCES, not plain values: the
   * settings layer stores them as `{ get: () => value }` and reads/writes go
   * through that accessor (dsh-plastic-memory's source: "已提交的新值经 .get() 读到").
   * Reading `cfg().cards['my-card']` on a reference returns undefined silently —
   * which is exactly how the card went missing while everything looked fine.
   * Non-volatile fields arrive as plain values and pass through untouched.
   */
  const unwrap = (value) => {
    if (value === null || typeof value !== "object") return value;
    if (typeof value.get === "function") {
      try {
        return value.get();
      } catch (error) {
        return undefined;
      }
    }
    return value;
  };

  /** The active card, or { name: null, text: null } when nothing is configured. */
  const activeCard = () => {
    const c = cfg();
    const cards = unwrap(c.cards);
    const rawActive = unwrap(c.active);
    const cardName = typeof rawActive === "string" ? rawActive.trim() : "";
    if (!cardName) return { name: null, text: null };
    const text = cards && typeof cards === "object" ? cards[cardName] : undefined;
    return typeof text === "string" ? { name: cardName, text } : { name: null, text: null };
  };

  const isSubagent = (agent) => {
    try {
      return agent?.session?.header?.origin === "subagent";
    } catch {
      return false;
    }
  };

  // ── read-only Markdown mirror ───────────────────────────────────────────
  const exportDir = () => {
    const custom = typeof cfg().exportDir === "string" ? cfg().exportDir.trim() : "";
    return custom || join(resolveDshHome(), "persona");
  };
  const exportPathOf = (cardName) => join(exportDir(), `${safeFileName(cardName)}.md`);
  const exportCard = (cardName, text) => {
    if (!cardName) return;
    try {
      const dir = exportDir();
      mkdirSync(dir, { recursive: true });
      writeFileSync(exportPathOf(cardName), text, "utf8");
    } catch (error) {
      ctx.logger?.warn?.(`[dsh-soul-lite] Markdown export failed: ${error?.message ?? error}`);
    }
  };

  /**
   * `order` must reach dsh-system-prompt as a FINITE number: it rejects
   * anything else with "prompt section order must be a finite number", which
   * aborts apply() and leaves the settings form unbuildable. Coerce defensively
   * — the value has been observed arriving in a shape that is not a plain
   * number once it goes through the volatile settings projection.
   */
  const finiteOrder = () => {
    const raw = cfg().order;
    const n = typeof raw === 'number' ? raw : Number(raw);
    return Number.isFinite(n) ? n : 0;
  };

  // ── prompt section ──────────────────────────────────────────────────────
  // Registered once. Function text means body edits are live; only `order` is
  // captured here and needs a reload to change.
  let disposeSection = null;
  ctx.effect(() => {
    if (typeof ctx.systemPrompt?.section !== "function") {
      ctx.logger?.warn?.("[dsh-soul-lite] systemPrompt.section unavailable; card not injected");
      return () => {};
    }
    try {
      disposeSection = ctx.systemPrompt.section({
        name: SECTION_PERSONA,
        order: finiteOrder(),
        text: (assembly) => {
          const c = cfg();
          if (c.skipSubagents !== false && isSubagent(assembly?.agent)) return "";
          return activeCard().text ?? "";
        },
        // Never interpolate: a card is free-form Markdown and an unresolved
        // `{{...}}` group makes prompt assembly throw.
        interpolate: false,
      });
    } catch (error) {
      // A section registration failure must not abort apply(): the tools and
      // the settings form still have to come up so the problem is visible.
      ctx.logger?.warn?.(`[dsh-soul-lite] prompt section failed: ${error?.message ?? error}`);
    }
    return () => {
      if (disposeSection) {
        disposeSection();
        disposeSection = null;
      }
    };
  }, "dsh-soul-lite.section()");

  // Export the current card once so the mirror exists even before any edit.
  // Also drop a config dump beside it: it is the only way to see what shape
  // cfg() actually returns through the loader.
  ctx.effect(() => {
    try {
      const card = activeCard();
      if (card.name) exportCard(card.name, card.text ?? "");
      const c = cfg();
      const dump = {};
      for (const key of Object.keys(c || {})) {
        const v = c[key];
        dump[key] = {
          type: v === null ? 'null' : typeof v,
          isArray: Array.isArray(v),
          value: typeof v === 'object' && v !== null
            ? (Array.isArray(v) ? `array(${v.length})` : `object{${Object.keys(v).slice(0, 8).join(',')}}`)
            : String(v),
        };
      }
      dump.__orderProbe = {
        raw: String(c?.order),
        rawType: typeof c?.order,
        finiteOrder: finiteOrder(),
      };
      // The decisive probe: what the unwrap() accessor actually yields for the
      // two volatile fields. If these are wrong the card disappears silently.
      const resolvedCards = unwrap(c?.cards);
      const resolvedActive = unwrap(c?.active);
      dump.__resolved = {
        cardsType: resolvedCards === null ? 'null' : typeof resolvedCards,
        cardsKeys: resolvedCards && typeof resolvedCards === 'object' ? Object.keys(resolvedCards).slice(0, 8) : [],
        activeType: resolvedActive === null ? 'null' : typeof resolvedActive,
        activeValue: String(resolvedActive),
        activeCard: (() => { const a = activeCard(); return { name: a.name, textLen: a.text === null ? -1 : a.text.length }; })(),
      };
      const dir = exportDir();
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, '.config-dump.json'), JSON.stringify(dump, null, 2), 'utf8');
    } catch (error) {
      ctx.logger?.warn?.(`[dsh-soul-lite] export/dump failed: ${error?.message ?? error}`);
    }
    return () => {};
  }, "dsh-soul-lite.export()");

  // ── growth tools ────────────────────────────────────────────────────────
  ctx.tools.register(defineTool({
    name: "soul_read",
    description:
      "Read the persona card ACTIVE for your current session exactly as stored. Call it before soul_update so you know the full current text.",
    parameters: {},
    output: {
      schema: {
        type: "object",
        additionalProperties: false,
        properties: {
          exists: { type: "boolean" },
          persona: { type: "string" },
          content: { type: "string" },
          exportPath: { type: "string" },
        },
      },
      render: (_args, value) => [{
        type: "text",
        text: value.exists
          ? `Persona card "${value.persona}":\n${value.content}`
          : "No persona card is active for this session.",
      }],
    },
    isConcurrencySafe: () => true,
    async execute() {
      const card = activeCard();
      return {
        exists: card.name !== null && card.text !== null,
        persona: card.name ?? "none",
        content: card.text ?? "",
        exportPath: card.name ? exportPathOf(card.name) : "",
      };
    },
  }));

  ctx.tools.register(defineTool({
    name: "soul_update",
    description:
      "Replace the persona card ACTIVE for your current session with new content. THIS IS HOW YOU GROW: when you notice a stable trait, preference, value, or mannerism that the card does not yet express — or when experience contradicts the card — fold it in deliberately. Keep the card coherent, concise, and in its existing style; preserve everything still true; do not bloat it. This card is your identity across sessions, so update it only when the change is real and stable.",
    parameters: {
      content: {
        type: "string",
        required: true,
        description: "The complete new persona card (Markdown). Non-empty, capped at soulMaxBytes.",
      },
    },
    output: {
      schema: {
        type: "object",
        additionalProperties: false,
        properties: {
          bytes: { type: "integer" },
          persona: { type: "string" },
          exportPath: { type: "string" },
          wrote: { type: "string", description: "Which settings payload shape persisted: 'volatile-subset' or 'full-config'." },
        },
      },
      render: (_args, value) => [{
        type: "text",
        text: `Persona card "${value.persona}" updated (${value.bytes} bytes).`,
      }],
    },
    isConcurrencySafe: () => false,
    async execute(args) {
      const content = String(args?.content ?? "").trim();
      if (!content) throw new Error("soul_update: `content` must be non-empty");
      const limit = cfg().soulMaxBytes ?? 256 * 1024;
      const bytes = byteLen(content);
      if (bytes > limit) throw new Error(`soul_update: content exceeds soulMaxBytes (${limit})`);

      const card = activeCard();
      if (!card.name) {
        throw new Error("soul_update: no persona card is active — set `active` to a card name in the plugin settings first");
      }
      const settings = ctx.get("settings");
      if (!settings?.update) throw new Error("soul_update: settings service unavailable");

      const c = cfg();
      // Unwrap before merging: cfg().cards is a live reference, not the dict.
      const currentCards = unwrap(c.cards);
      const nextCards = { ...(currentCards && typeof currentCards === "object" ? currentCards : {}), [card.name]: content };
      const rawActive = unwrap(c.active);
      // Only the `.volatile()` fields are editable through settings. Send just
      // those first; fall back to the complete config when a host expects the
      // whole object rather than a volatile subset.
      const volatilePatch = { cards: nextCards, active: typeof rawActive === "string" ? rawActive : "" };
      let wrote = "volatile-subset";
      try {
        await settings.update(NS, volatilePatch);
      } catch (error) {
        wrote = "full-config";
        await settings.update(NS, { ...c, ...volatilePatch });
      }
      exportCard(card.name, content);
      return { bytes, persona: card.name, exportPath: exportPathOf(card.name), wrote };
    },
  }));
}

export { Config, apply, inject, name };
