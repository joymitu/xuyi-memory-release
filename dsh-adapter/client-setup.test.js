import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const client = readFileSync(new URL('./client.js', import.meta.url), 'utf8');

// 通过浏览器插件真实入口跑；宿主、时钟和两个本地状态接口都用替身。
function start({ seen = false, panel = null, observable = true } = {}) {
  let spec, dispose, now = 0, seq = 0;
  const timers = new Map(), listeners = new Map(), subscribers = new Set();
  const selected = [], requests = [];
  const h = { modal: false, focused: true, done: false, fail: false, selected, requests,
    navigate(id) { panel = id; for (const fn of subscribers) fn(); },
    input(type, inside = false, key = '') {
      const target = { closest: () => inside && h.modal ? {} : null };
      for (const fn of listeners.get(type) ?? []) fn({ type, target, key });
    },
    async advance(ms) {
      const until = now + ms;
      for (;;) {
        const next = [...timers].sort((a, b) => a[1].when - b[1].when)[0];
        if (!next || next[1].when > until) break;
        timers.delete(next[0]);
        now = next[1].when;
        next[1].fn();
        await new Promise(resolve => setImmediate(resolve));
      }
      now = until;
    },
    dispose() { dispose(); },
    assertIdle() {
      assert.equal(timers.size, 0, '未释放等待定时器');
      assert.equal(subscribers.size, 0, '未释放页面订阅');
      for (const [type, fns] of listeners) if (type !== 'message') assert.equal(fns.size, 0, type);
    },
  };
  const window = {
    __ModuleLoader__: { load: s => { spec = s; } },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) { listeners.get(type)?.delete(fn); },
    sessionStorage: {
      getItem: key => key === 'xuyi-auto-opened' && seen ? '1' : null,
      setItem(key, value) { if (key === 'xuyi-auto-opened') h.saved = value; },
    },
    document: {
      querySelector: selector => h.modal && selector.includes('dialog[open]') && selector.includes('[aria-modal="true"]') ? {} : null,
      hasFocus: () => h.focused,
    },
    async fetch(path) {
      requests.push(path);
      if (h.pending) await h.pending;
      if (h.fail) throw new Error('backend unavailable');
      const value = path === '/qqbot/im-qqbot/bind' ? { phase: h.done ? 'bound' : 'waiting' }
        : { qq: { installed: true }, persona: { configured: true }, health: { ok: true } };
      return { ok: true, json: async () => value };
    },
  };
  runInNewContext(client, { window, console,
    setTimeout(fn, ms) { timers.set(++seq, { when: now + ms, fn }); return seq; },
    clearTimeout(id) { timers.delete(id); },
  });
  const slots = { inject: (_, fn) => fn(), register: () => () => {} };
  const layout = { selectPanel(id) { selected.push(id); h.navigate(id); } };
  if (observable) layout.panelInfo = {
    getSnapshot: () => ({ activePanelId: panel }),
    subscribe(fn) { subscribers.add(fn); return () => subscribers.delete(fn); },
  };
  spec.factory(() => ({})).apply({ slots, inject(_, fn) { dispose = fn({ slots, layout }); } });
  assert.equal(typeof dispose, 'function');
  return h;
}

test('first run: login may take longer than six retries; wait locally, then open once on return', async () => {
  const h = start();
  h.modal = true;
  h.input('pointerdown', true);
  h.input('click', true);
  h.focused = false;
  await h.advance(40_000);
  assert.deepEqual(h.requests, []);
  h.modal = false;
  await h.advance(5000);
  assert.deepEqual(h.selected, []);
  h.focused = true;
  await h.advance(5000);
  assert.deepEqual(h.selected, ['xuyi-diary']);
  assert.deepEqual(h.requests, ['/xuyi/setup/state', '/qqbot/im-qqbot/bind']);
  assert.equal(h.saved, '1');
  h.assertIdle();
});

test('first run: regular opening, completed setup, already seen or already open', async () => {
  for (const opts of [{}, { done: true }, { seen: true }, { panel: 'xuyi-diary' }, { observable: false }]) {
    const h = start(opts);
    h.done = !!opts.done;
    await h.advance(1500);
    assert.deepEqual(h.selected, opts.done || opts.seen || opts.panel ? [] : ['xuyi-diary']);
    h.assertIdle();
  }
});

test('first run: release on manual dismissal, navigation, page exit, timeout or unload', async () => {
  for (const cancel of [
    h => h.input('keydown', true, 'Escape'), h => h.input('click', true),
    h => h.input('pointerdown'), h => h.input('pagehide'), h => h.dispose(),
    h => { h.navigate('plugins'); h.navigate(null); }, h => h.advance(120_000),
  ]) {
    const h = start();
    h.modal = true;
    await h.advance(30_000);
    await cancel(h);
    h.modal = false;
    await h.advance(10_000);
    assert.deepEqual(h.selected, [], String(cancel));
    assert.deepEqual(h.requests, [], String(cancel));
    h.assertIdle();
  }
});

test('first run: a legacy layout without navigation signals never makes a delayed jump', async () => {
  const h = start({ observable: false });
  h.modal = true;
  await h.advance(2000);
  h.modal = false;
  await h.advance(5000);
  assert.deepEqual(h.selected, []);
  h.assertIdle();
});

test('first run: recheck a dialog appearing mid-request and reread setup after login', async () => {
  const h = start();
  let resolve;
  h.pending = new Promise(r => { resolve = r; });
  await h.advance(1500);
  h.modal = true;
  resolve();
  await new Promise(r => setImmediate(r));
  await h.advance(35_000);
  assert.equal(h.requests.length, 2);
  h.modal = false;
  h.done = true;
  await h.advance(5000);
  assert.deepEqual(h.selected, []);
  assert.equal(h.requests.length, 4);
  h.assertIdle();
});

test('first run: navigation or disposal while fetching never reopens or restarts retries', async () => {
  for (const stop of [h => h.navigate('plugins'), h => h.dispose(), h => h.input('keydown')]) {
    const h = start();
    let resolve;
    h.pending = new Promise(r => { resolve = r; });
    await h.advance(1500);
    stop(h);
    resolve();
    await new Promise(r => setImmediate(r));
    assert.deepEqual(h.selected, []);
    h.assertIdle();
  }
});

test('first run: even after a long login, genuine failures are capped at six attempts', async () => {
  const h = start();
  h.modal = h.fail = true;
  await h.advance(40_000);
  assert.deepEqual(h.requests, []);
  h.modal = false;
  await h.advance(35_000);
  assert.equal(h.requests.filter(p => p === '/xuyi/setup/state').length, 6);
  assert.deepEqual(h.selected, []);
  h.assertIdle();
});
