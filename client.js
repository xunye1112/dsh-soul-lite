/**
 * dsh-soul-lite client — one small editor in the plugin's own config page.
 *
 * Registers into the `plugins.bundle.config` slot. Renders with
 * React.createElement only (no JSX, no build step).
 *
 * Two hard rules from the dsh-plugin-development skill, both learned the hard
 * way by others:
 *   1. Never call a method on a possibly-undefined render value — an object or
 *      undefined child blows up the whole subtree ("React error #31") while the
 *      panel chrome stays visible. Every string here goes through tr().
 *   2. "DOM assertions green" does not mean "the UI works". The panel therefore
 *      prints a diagnostics block so a blank form reports WHY instead of
 *      silently showing nothing.
 */
window.__ModuleLoader__.load({
  id: 'dsh-soul-lite',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const useState = React.useState;
    const useEffect = React.useEffect;
    const useRef = React.useRef;

    /** Locale namespace (dictionaries only). NOT a settings namespace. */
    const NS = 'dshSoulLite';
    /** Settings namespace = the Loader row id (matches index.js and cordis.patch.yml). */
    const SETTINGS_NS = 'dsh-soul-lite';
    /** Alternate identifier shapes probed when the primary namespace yields nothing. */
    const SETTINGS_NS_CANDIDATES = [SETTINGS_NS, 'include:dsh-soul-lite', 'dshSoulLite', 'koko_soul'];

    const zh = {
      panelTitle: '人设卡',
      activeLabel: '卡名',
      activeHint: '留空表示不注入。改这里只是切换注入哪一张卡，不会新建卡。',
      bodyLabel: '卡片正文（Markdown）',
      bodyHint: '每次组装 system prompt 时注入，改完从下一条消息生效。',
      save: '保存',
      saved: '已保存',
      notApplied: '写入没有生效',
      exportTitle: 'Markdown 导出',
      exportHint: '每次保存会同步导出只读镜像：<DSH_HOME>/persona/<卡名>.md。',
      copyPath: '复制路径模板',
      copied: '已复制',
      empty: '（当前没有取到卡片内容）',
      byteCount: '字节数',
      diagTitle: '诊断',
      noScope: '拿不到配置作用域，编辑器无法读写配置。',
    };
    const en = {
      panelTitle: 'Persona card',
      activeLabel: 'Card name',
      activeHint: 'Leave empty to inject nothing.',
      bodyLabel: 'Card body (Markdown)',
      bodyHint: 'Injected at every prompt assembly. Edits apply from the next message.',
      save: 'Save',
      saved: 'Saved',
      notApplied: 'The write did not take effect',
      exportTitle: 'Markdown export',
      exportHint: 'Every save also writes a read-only mirror at <DSH_HOME>/persona/<card>.md.',
      copyPath: 'Copy path template',
      copied: 'Copied',
      empty: '(no card content loaded)',
      byteCount: 'bytes',
      diagTitle: 'Diagnostics',
      noScope: 'No settings scope available; the editor cannot read or write config.',
    };

    /** Locale lookup that can never return undefined or throw into render. */
    function tr(t, key) {
      try {
        const v = t(key);
        if (typeof v === 'string' && v) return v;
      } catch (error) { /* fall through */ }
      return Object.prototype.hasOwnProperty.call(zh, key) ? zh[key] : key;
    }

    function byteLen(text) {
      try {
        return new TextEncoder().encode(String(text)).length;
      } catch (error) {
        return String(text).length;
      }
    }

    /** Safe describe: never lets an inspection call throw into render. */
    function describe(value, depth) {
      try {
        if (value === null) return 'null';
        if (value === undefined) return 'undefined';
        const ty = typeof value;
        if (ty !== 'object') return ty + ':' + String(value).slice(0, 60);
        if (Array.isArray(value)) return 'array(' + value.length + ')';
        const keys = Object.keys(value);
        return 'object{ ' + keys.slice(0, 12).join(', ') + (keys.length > 12 ? ', …' : '') + ' }';
      } catch (error) {
        return 'describe-threw';
      }
    }

    /** Try each candidate namespace; return the first that yields a usable scope. */
    function resolveScope(configForms) {
      const tried = [];
      if (!configForms) return { scope: null, ns: null, tried: ['configForms=undefined'], reason: 'noConfigForms' };
      if (typeof configForms.get !== 'function') {
        return { scope: null, ns: null, tried: ['configForms.get=' + describe(configForms.get)], reason: 'noConfigForms' };
      }
      let fallback = null;
      for (let i = 0; i < SETTINGS_NS_CANDIDATES.length; i++) {
        const ns = SETTINGS_NS_CANDIDATES[i];
        try {
          const s = configForms.get(ns);
          if (!s) { tried.push(ns + '=undefined'); continue; }
          if (typeof s.getSnapshot !== 'function') { tried.push(ns + '=' + describe(s)); continue; }
          let snap = null;
          try { snap = s.getSnapshot(); } catch (e) { tried.push(ns + '=snapshot-threw'); continue; }
          const state = snap ? (snap.status || 'no-status') : 'no-snapshot';
          const valueState = snap && snap.value !== undefined ? ('value=' + describe(snap.value)) : 'value=none';
          tried.push(ns + '=[' + state + ', ' + valueState + ']');
          if (snap && snap.value !== undefined) return { scope: s, ns, tried, snapshot: snap };
          if (!fallback) fallback = { scope: s, ns, tried, snapshot: snap };
        } catch (error) {
          tried.push(ns + '=threw:' + (error && error.message ? error.message : String(error)));
        }
      }
      if (fallback) return fallback;
      return { scope: null, ns: null, tried, reason: 'scopeNone' };
    }

    function CardEditor(props) {
      const t = props.t;
      const configForms = props.configForms;

      const [draft, setDraft] = useState('');
      const [activeName, setActiveName] = useState('');
      const [busy, setBusy] = useState(false);
      const [status, setStatus] = useState(null);
      const [, setTick] = useState(0);
      const seeded = useRef(false);

      const resolved = resolveScope(configForms);
      const scope = resolved.scope;
      let snapshot = null;
      try {
        snapshot = resolved.snapshot || (scope && typeof scope.getSnapshot === 'function' ? scope.getSnapshot() : null);
      } catch (error) { snapshot = null; }

      // The scope may publish its value after first paint; without a
      // subscription the form would keep showing "unavailable" forever.
      useEffect(() => {
        try {
          if (!scope || typeof scope.subscribe !== 'function') return;
          return scope.subscribe(function () { setTick(function (n) { return n + 1; }); });
        } catch (error) {
          return undefined;
        }
      }, [scope && resolved.ns]);

      const ready = !!snapshot && snapshot.status === 'ready' && snapshot.value !== undefined;
      const settings = (ready && snapshot.value) || {};
      const cards = (settings && typeof settings.cards === 'object' && settings.cards) || {};

      useEffect(() => {
        try {
          if (!ready || seeded.current) return;
          seeded.current = true;
          const name = typeof settings.active === 'string' ? settings.active : '';
          setActiveName(name);
          const key = name.trim();
          const body = key ? cards[key] : '';
          setDraft(typeof body === 'string' ? body : '');
        } catch (error) { /* never throw out of an effect */ }
      }, [ready]);

      const onSave = () => {
        try {
          if (busy || !scope) return;
          setBusy(true);
          setStatus(null);
          const key = activeName.trim();
          const nextCards = Object.assign({}, cards);
          if (key) nextCards[key] = draft;
          const ops = [
            { op: 'set', path: ['cards'], value: nextCards },
            { op: 'set', path: ['active'], value: key },
          ];
          const run = typeof props.write === 'function' ? props.write(ops) : Promise.resolve(false);
          Promise.resolve(run)
            .then(function (ok) { setBusy(false); setStatus(ok ? 'saved' : 'notApplied'); })
            .catch(function () { setBusy(false); setStatus('notApplied'); });
        } catch (error) {
          setBusy(false);
          setStatus('notApplied');
        }
      };

      const onCopyPath = () => {
        try {
          const key = (activeName.trim() || 'persona').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_');
          const template = '<DSH_HOME>/persona/' + key + '.md';
          if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(template).then(
              function () { setStatus('copied'); },
              function () { setStatus('notApplied'); },
            );
          }
        } catch (error) { setStatus('notApplied'); }
      };

      const fieldStyle = {
        width: '100%', boxSizing: 'border-box', padding: '9px 12px',
        borderRadius: '8px', border: '1px solid var(--dsw-border, #d4d4d4)',
        background: 'var(--dsw-surface, transparent)', color: 'inherit', font: 'inherit',
      };

      const bytesLabel = tr(t, 'byteCount') + ': ' + String(byteLen(draft));

      // Cross-namespace probe: if another plugin's namespace reports "ready",
      // the API and identifier convention are right and the problem is specific
      // to this row. If every namespace says "unavailable", get() is the wrong
      // seam entirely.
      const probeNs = function (ns) {
        try {
          const s = configForms && typeof configForms.get === 'function' ? configForms.get(ns) : null;
          if (!s) return ns + '=no-scope';
          if (typeof s.getSnapshot !== 'function') return ns + '=not-a-scope';
          const sn = s.getSnapshot();
          if (!sn) return ns + '=no-snapshot';
          return ns + '=' + (sn.status || '?') + (sn.value === undefined ? '/novalue' : '/value:' + describe(sn.value));
        } catch (error) {
          return ns + '=threw:' + (error && error.message ? error.message : String(error));
        }
      };

      const diagLines = [
        'configForms.name  : ' + describe(configForms && configForms.name),
        'configForms.forms : ' + describe(configForms && configForms.forms),
        'configForms.schema: ' + describe(configForms && configForms.schema),
        'configForms.owner : ' + describe(configForms && configForms.owner),
        'configForms.mirror: ' + describe(configForms && configForms.mirror),
        'scope methods     : ' + describe(scope),
        'resolved ns      : ' + (resolved.ns || '(none)'),
        'snapshot          : ' + describe(snapshot),
        '  status          : ' + (snapshot && snapshot.status),
        '  writable        : ' + (snapshot && snapshot.writable),
        '  revision        : ' + (snapshot && snapshot.revision),
        '  base            : ' + describe(snapshot && snapshot.base),
        '  user            : ' + describe(snapshot && snapshot.user),
        'settings          : ' + describe(settings),
        'cards             : ' + describe(cards),
        'probes:',
        '  ' + probeNs('dsh-soul-lite'),
        '  ' + probeNs('design-board'),
        '  ' + probeNs('ui-ux-pro-max'),
        '  ' + probeNs('dsh-plastic-memory'),
        '  ' + probeNs('soul-md'),
        '  ' + probeNs('ui-theme'),
        'tried: ' + (resolved.tried.length ? resolved.tried.join(' | ') : '-'),
      ];

      return h('section', { style: { display: 'grid', gap: '12px' } },
        h('h3', { style: { margin: '0 0 4px', fontSize: '15px', fontWeight: '650' } }, tr(t, 'panelTitle')),

        scope ? null : h('p', { style: { color: '#c0392b', fontSize: '13px' } }, tr(t, 'noScope')),

        h('label', { style: { display: 'grid', gap: '4px', fontSize: '13px' } },
          h('span', null, tr(t, 'activeLabel')),
          h('input', {
            type: 'text', value: activeName, style: fieldStyle,
            onChange: function (e) { setActiveName(e.target.value); },
          }),
          h('span', { style: { opacity: '0.7', fontSize: '12px' } }, tr(t, 'activeHint')),
        ),

        h('label', { style: { display: 'grid', gap: '4px', fontSize: '13px' } },
          h('span', null, tr(t, 'bodyLabel')),
          h('textarea', {
            value: draft, rows: 18,
            style: Object.assign({}, fieldStyle, { resize: 'vertical', fontFamily: 'ui-monospace, Consolas, monospace', fontSize: '12.5px', lineHeight: '1.6' }),
            onChange: function (e) { setDraft(e.target.value); },
            placeholder: ready ? '' : tr(t, 'empty'),
          }),
          h('span', { style: { opacity: '0.7', fontSize: '12px' } }, tr(t, 'bodyHint')),
        ),

        h('div', { style: { display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' } },
          h('button', {
            type: 'button', onClick: onSave, disabled: busy || !scope,
            style: {
              padding: '8px 16px', borderRadius: '8px', border: '1px solid transparent',
              background: 'var(--dsw-primary, #247bbf)', color: '#fff', font: 'inherit', cursor: 'pointer',
            },
          }, tr(t, 'save')),
          h('span', { style: { fontSize: '12px', opacity: '0.7' } }, bytesLabel),
          status ? h('span', {
            style: { fontSize: '12px', color: status === 'notApplied' ? '#c0392b' : 'var(--dsw-primary, #247bbf)' },
          }, tr(t, status)) : null,
        ),

        h('div', { style: { display: 'grid', gap: '4px', fontSize: '12px', opacity: '0.8' } },
          h('span', { style: { fontWeight: '600' } }, tr(t, 'exportTitle')),
          h('span', null, tr(t, 'exportHint')),
          h('button', {
            type: 'button', onClick: onCopyPath,
            style: {
              justifySelf: 'start', padding: '5px 12px', borderRadius: '8px',
              border: '1px solid var(--dsw-border, #d4d4d4)', background: 'transparent',
              color: 'inherit', font: 'inherit', cursor: 'pointer',
            },
          }, tr(t, 'copyPath')),
        ),

        h('div', { style: { display: 'grid', gap: '4px', fontSize: '11px', opacity: '0.65', borderTop: '1px solid var(--dsw-border, #e2e2e2)', paddingTop: '10px' } },
          h('span', { style: { fontWeight: '600' } }, tr(t, 'diagTitle')),
          h('pre', {
            style: { margin: '0', whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontFamily: 'ui-monospace, Consolas, monospace' },
          }, diagLines.join('\n')),
        ),
      );
    }

    return {
      inject: ['slots', 'locale', 'configForms'],
      apply(ctx) {
        const locale = ctx && ctx.locale;
        let t = function (k) { return k; };
        try {
          if (locale && typeof locale.bind === 'function') t = locale.bind(NS);
          if (locale && typeof locale.register === 'function') {
            ctx.effect(function () {
              return locale.register(NS, { zh: zh, en: en });
            }, 'dsh-soul-lite: dictionaries');
          }
        } catch (error) { /* locale is cosmetic; never block the panel on it */ }

        // Serialise writes through one queue so a slow write cannot interleave.
        let tail = null;
        const write = function (ops) {
          const run = function () {
            try {
              if (!ops || ops.length === 0) return Promise.resolve(true);
              const resolved = resolveScope(ctx && ctx.configForms);
              const scope = resolved.scope;
              if (!scope) return Promise.resolve(false);
              if (typeof scope.mutate === 'function') {
                let revision;
                try { revision = scope.getSnapshot().revision; } catch (e) { revision = undefined; }
                return Promise.resolve(scope.mutate(ops, revision));
              }
              return ops.reduce(function (chain, op) {
                return chain.then(function () {
                  return op.op === 'unset' ? scope.unset(op.path[0]) : scope.set(op.path[0], op.value);
                });
              }, Promise.resolve()).then(function () { return true; });
            } catch (error) {
              return Promise.reject(error);
            }
          };
          const pending = tail ? tail.then(run, run) : run();
          const current = pending.then(function () {}, function () {});
          tail = current;
          current.then(function () { if (tail === current) tail = null; });
          return pending;
        };

        if (!ctx || !ctx.slots || typeof ctx.slots.inject !== 'function') return;

        ctx.slots.inject('plugins.bundle.config', function () {
          return ctx.slots.register({
            name: 'plugins.bundle.config',
            key: 'dsh-soul-lite',
            locale: NS,
          }, function (props) {
            return h(CardEditor, Object.assign({}, props, {
              configForms: ctx && ctx.configForms,
              write: write,
              t: t,
            }));
          });
        });
      },
    };
  },
});
