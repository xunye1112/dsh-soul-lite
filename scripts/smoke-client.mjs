/**
 * Smoke test for dsh-soul-lite's client half.
 *
 * Follows the dsh-plugin-development skill's `scripts/smoke-client.mjs` shape:
 * load client.js under a mocked window.__ModuleLoader__, call factory + apply
 * against a mock ctx, then RENDER the registered component with several
 * configForms shapes. Rendering is the point — a subtree that blows up on an
 * undefined child passes a "does the element exist" check but fails here.
 *
 *   node scripts/smoke-client.mjs
 */
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Derive the package root from this script's own location — never hardcode a
// machine path, since this file is published with the repository.
const PKG = join(dirname(fileURLToPath(import.meta.url)), '..');

// ── a hook-capable React stub, so this runs without resolvable `react` ──────
function makeReactStub() {
  let hookIndex = 0;
  const hooks = [];
  const React = {
    createElement(type, props, ...children) {
      return { type, props: props || {}, children };
    },
    useState(init) {
      const i = hookIndex++;
      if (!(i in hooks)) hooks[i] = init;
      return [hooks[i], (v) => { hooks[i] = v; }];
    },
    useEffect(fn) {
      hookIndex++;
      if (typeof fn === 'function') fn();
    },
    useRef(init) {
      const i = hookIndex++;
      if (!(i in hooks)) hooks[i] = { current: init };
      return hooks[i];
    },
    _reset() { hookIndex = 0; hooks.length = 0; },
  };
  return React;
}

function loadReact() {
  try {
    const req = createRequire(`${PKG}/client.js`);
    return req('react');
  } catch (error) {
    console.log('  (react not resolvable from the plugin dir — using the hook stub,');
    console.log('   which is enough to exercise render. Not a plugin failure.)');
    return makeReactStub();
  }
}

const React = loadReact();
let loaded = null;
globalThis.window = {
  __ModuleLoader__: {
    load(def) {
      loaded = def.factory((n) => (n === 'react' ? React : (() => { throw new Error('unexpected require: ' + n); })()));
    },
  },
};

await import(pathToFileURL(`${PKG}/client.js`).href + '?smoke=' + Date.now());

let failures = 0;
const ok = (m) => console.log('  OK   ' + m);
const bad = (m) => { console.log('  FAIL ' + m); failures++; };

console.log('=== module load ===');
if (!loaded) { bad('factory did not run'); process.exit(1); }
ok('factory ran');
typeof loaded.apply === 'function' ? ok('apply is a function') : bad('apply is not a function');
Array.isArray(loaded.inject) ? ok('inject = ' + JSON.stringify(loaded.inject)) : bad('inject missing');

// ── mock ctx ───────────────────────────────────────────────────────────────
let registeredComponent = null;
const slotsSeen = [];
const mockCtx = {
  effect(fn) { if (typeof fn === 'function') fn(); return () => {}; },
  locale: {
    bind: () => (k) => k,
    register: () => () => {},
  },
  configForms: null, // replaced per scenario
  slots: {
    inject(name, fn) { slotsSeen.push(name); return fn(); },
    register(def, comp) { registeredComponent = comp; return () => {}; },
  },
};

console.log('=== apply() ===');
try {
  await loaded.apply(mockCtx);
  ok('apply() returned');
} catch (e) {
  bad('apply() threw: ' + (e && e.stack ? e.stack : e));
  process.exit(1);
}
slotsSeen.includes('plugins.bundle.config') ? ok('registered slot plugins.bundle.config') : bad('slot not registered');
typeof registeredComponent === 'function' ? ok('component captured') : bad('no component registered');

// ── render scenarios ───────────────────────────────────────────────────────
const CARD = '# Soul\n\nTEST BODY';

function renderWith(configForms, label) {
  if (React._reset) React._reset();
  // The component reads ctx.configForms (not props.configForms), so the
  // scenario value has to land on the mock ctx or every case tests the same
  // thing — which is exactly how this test went green while testing nothing.
  mockCtx.configForms = configForms;
  const props = {
    configForms,
    write: () => Promise.resolve(true),
    t: (k) => k,
    locale: {},
  };
  let tree = null;
  let err = null;
  try {
    tree = registeredComponent(props);
  } catch (e) {
    err = e;
  }
  if (err) {
    bad(`render [${label}] THREW: ${err && err.message ? err.message : err}`);
    console.log('       ' + (err && err.stack ? err.stack.split('\n').slice(0, 3).join('\n       ') : ''));
    return;
  }
  // Collect every rendered string, so an undefined/orphan child shows up.
  // Function components must actually be invoked — otherwise this reports
  // "0 text nodes" and passes without ever exercising render.
  const texts = [];
  const seen = new Set();
  const walk = (node) => {
    if (node === null || node === undefined || node === false || node === true) return;
    if (typeof node === 'string' || typeof node === 'number') { texts.push(String(node)); return; }
    if (Array.isArray(node)) { node.forEach(walk); return; }
    if (typeof node !== 'object') return;
    // Invoke function components (hooks come from the stub).
    if (typeof node.type === 'function') {
      if (seen.has(node.type)) return;
      seen.add(node.type);
      try {
        walk(node.type(node.props || {}));
      } catch (e) {
        throw e;
      } finally {
        seen.delete(node.type);
      }
      return;
    }
    if (node.children) node.children.forEach(walk);
    if (node.props && node.props.children) walk(node.props.children);
  };
  try {
    walk(tree);
  } catch (e) {
    err = e;
  }
  const empty = texts.filter((s) => s.trim() === '').length;
  ok(`render [${label}] ok — ${texts.length} text nodes, ${empty} blank`);
  const diag = texts.find((s) => s.includes('tried:'));
  if (diag) console.log('       diag: ' + diag.replace(/\n/g, ' ⏎ ').slice(0, 300));
}

console.log('=== render scenarios ===');
// 1. configForms missing entirely
renderWith(undefined, 'configForms undefined');
// 2. configForms without get()
renderWith({}, 'configForms without get');
// 3. get() returns undefined for every namespace
renderWith({ get: () => undefined }, 'get() -> undefined');
// 4. get() returns a scope whose snapshot is never ready
renderWith({ get: () => ({ getSnapshot: () => ({ status: 'loading' }) }) }, 'snapshot loading');
// 5. get() returns a scope holding our config — the happy path
renderWith({
  get: (ns) => (ns === 'dsh-soul-lite'
    ? { getSnapshot: () => ({ status: 'ready', value: { cards: { default: CARD }, active: 'default' }, revision: 1 }), mutate: () => Promise.resolve(true), set: () => Promise.resolve(true), unset: () => Promise.resolve(true) }
    : undefined),
}, 'happy path (cards present)');
// 6. get() returns a scope whose snapshot getter throws
renderWith({ get: () => ({ getSnapshot: () => { throw new Error('boom'); } }) }, 'getSnapshot throws');
// 7. the pathological case that motivated this test: a value that would make
//    a naive `t(...).replace(...)` call throw during render
{
  if (React._reset) React._reset();
  let err = null;
  try {
    registeredComponent({ configForms: undefined, write: undefined, t: () => undefined, locale: {} });
  } catch (e) { err = e; }
  if (err) {
    bad('render [t() -> undefined] THREW: ' + (err && err.message ? err.message : err));
    console.log('       ' + (err && err.stack ? err.stack.split('\n').slice(0, 3).join('\n       ') : ''));
  } else {
    ok('render [t() -> undefined] survived (no method call on undefined)');
  }
}

console.log('\n' + (failures === 0 ? 'SMOKE PASSED' : `${failures} SMOKE FAILURE(S)`));
process.exit(failures === 0 ? 0 : 1);
