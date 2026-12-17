import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// 运行设置和首次引导实际共用的事件处理器，模拟原生 dialog 与本地保存接口。
const html = readFileSync(new URL('../xuyi/board.html', import.meta.url), 'utf8');
const render = new Function('setupState', 'bindState', 'esc', 'say', 'setupPost', 'refreshSetup', 'box', 'options',
  html.slice(html.indexOf('function personaBlock'), html.indexOf('function hourBlock'))
  + 'personaBlock(box, "test", options);');

function mount(wizard = true) {
  const ui = { posts: [], saved: 0, host: 'page' };
  function element(dataset = {}) {
    return { dataset, setAttribute(k, v) { this[k] = v; }, focus() { ui.focus = this; },
      getClientRects() { return this.hidden ? [] : [1]; } };
  }
  const presets = ['deepseek', 'aojiao', 'chenjing'].map((name, i) => ({
    name, label: ['大肥鱼', '嘴硬心软', '沉静倾听'][i], systemPrompt: name, directPrompt: name,
    groupPrompt: name + '\n\n保护隐私',
  }));
  const cards = presets.map(({ name }) => {
    const b = element({ name });
    b.parentElement = { classList: { toggle: (_key, on) => { b.on = on; } } };
    return b;
  });
  const details = presets.map((_, i) => element({ detail: String(i) }));
  const el = Object.fromEntries(['[data-group]', '[data-own]', '[data-save-detail]', '[data-close-detail]',
    '[data-dismiss-detail]', '[data-edit-detail]', '[data-preview]', '[data-editor-hint]', '[data-yes]',
    '[data-no]', '[data-question]', 'textarea', 'label', '.persona-body'].map(k => [k, element()]));
  el['[data-group]'].value = 'mention';
  const querySelector = key => el[key];
  const confirm = el['[data-confirm]'] = { hidden: true, offsetHeight: 52, querySelector };
  const slot = el['[data-confirm-slot]'] = { style: {}, after(node) { assert.equal(node, confirm); ui.host = 'page'; } };
  el['.persona-footer'] = { append(node) { assert.equal(node, confirm); ui.host = 'dialog'; } };
  el['[data-legacy]'] = { querySelector: () => ({}) };
  const editor = el['.persona-editor'] = {
    hidden: true, querySelector, showModal() { this.open = true; }, close() { this.open = false; },
    getBoundingClientRect: () => ({ left: 10, top: 10, right: 400, bottom: 400 }),
    scrollIntoView() { assert.fail('打开详情不能滚动背景卡片'); },
    querySelectorAll: () => [el['[data-dismiss-detail]'], el['[data-preview]'], el['[data-save-detail]']],
  };
  const box = { querySelector, querySelectorAll: key => ({ '[data-name]': cards, '[data-detail]': details })[key] ?? [] };
  const persona = wizard ? { configured: false } : { configured: true, name: 'deepseek', label: '大肥鱼' };
  render({ presets, persona, qq: { installed: true }, styles: { group: '保护隐私' } }, { phase: 'bound' },
    String, (_id, s) => { ui.status = s; }, async (path, body) => {
      ui.posts.push({ path, body });
      return ui.fail ? { ok: false, data: { error: '保存失败' } } : { ok: true, data: { applied: '测试' } };
    }, async () => {}, box, { wizard, onSaved() { ui.saved++; } });
  const key = (key, shiftKey = false) => {
    const event = { key, shiftKey, target: ui.focus,
      stopPropagation() { this.stopped = true; }, preventDefault() { this.prevented = true; } };
    editor.onkeydown(event);
    assert.ok(event.stopped, '弹窗按键不能冒泡至宿主或日记翻页逻辑');
    return event;
  };
  return Object.assign(ui, { cards, details, confirm, slot, editor, box, el, key,
    click: name => el['[data-' + name + ']'].onclick(), yes: el['[data-yes]'], save: el['[data-save-detail]'] });
}

test('persona dialog: viewing another preset preserves staged choice, reply mode, focus and scroll space', async () => {
  const h = mount();
  h.cards[1].onclick();
  h.el['[data-group]'].value = 'all';
  h.details[2].onclick();
  assert.match(h.box.innerHTML, /<dialog class="persona-editor".*aria-modal="true"/);
  assert.ok(h.editor.open);
  assert.equal(h.host, 'dialog');
  assert.equal(h.slot.style.height, '52px');
  assert.equal(h.el['[data-preview]'].textContent, 'chenjing');
  assert.equal(h.el.textarea.hidden, true);
  assert.match(h.el['[data-editor-hint]'].textContent, /已选「嘴硬心软」，待确认/);
  assert.equal(h.focus, h.el['[data-dismiss-detail]']);
  await h.yes.onclick(); // 已暂存的确认不能在弹窗内误提交。
  h.key('ArrowRight');
  assert.ok(h.key('Tab', true).prevented);
  assert.equal(h.focus, h.save);
  assert.ok(h.key('Tab').prevented);
  assert.equal(h.focus, h.el['[data-dismiss-detail]']);
  assert.ok(h.key('Escape').prevented);
  assert.equal(h.host, 'page');
  assert.equal(h.slot.style.height, '');
  assert.equal(h.focus, h.details[2]);
  assert.deepEqual(h.cards.map(c => c.on), [false, true, false]);
  assert.equal(h.yes.textContent, '确认使用「嘴硬心软」');
  assert.deepEqual(h.posts, []);
  await h.yes.onclick();
  assert.deepEqual(h.posts, [{ path: 'setup/persona', body: { name: 'aojiao', groupReply: 'all' } }]);
});

test('persona dialog: a backdrop click restores the pending preset; selecting inside only stages it', async () => {
  const h = mount(false);
  h.cards[1].onclick();
  h.details[2].onclick();
  assert.match(h.el['[data-editor-hint]'].textContent, /正在使用「大肥鱼」。已选「嘴硬心软」，待确认/);
  const backdrop = { target: h.editor, clientX: 2, clientY: 2 };
  h.editor.onpointerdown({ ...backdrop, target: h.el['[data-preview]'] });
  h.editor.onclick(backdrop);
  assert.ok(h.editor.open, '拖选文字后松开鼠标不应关闭弹窗');
  h.editor.onpointerdown(backdrop);
  h.editor.onclick(backdrop);
  assert.equal(h.editor.open, false);
  assert.equal(h.focus, h.details[2]);
  assert.equal(h.yes.textContent, '确认使用「嘴硬心软」');
  h.details[2].onclick();
  assert.equal(h.save.textContent, '选择此人设');
  h.save.onclick();
  assert.equal(h.editor.open, false);
  assert.deepEqual(h.cards.map(c => c.on), [false, false, true]);
  assert.equal(h.yes.textContent, '确认使用「沉静倾听」');
  assert.deepEqual(h.posts, []);
  h.click('no');
  assert.deepEqual(h.cards.map(c => c.on), [true, false, false]);
});

test('persona dialog: edited text needs confirmation, survives error, and appends privacy only to group', async () => {
  const h = mount();
  h.details[1].onclick();
  h.click('edit-detail');
  const text = h.el.textarea;
  assert.equal(h.focus, text);
  text.value = '留住这段草稿';
  text.oninput();
  h.key('Escape');
  assert.match(h.el['[data-question]'].textContent, /放弃/);
  h.click('no');
  assert.equal(text.value, '留住这段草稿');
  h.save.onclick();
  assert.equal(h.confirm.hidden, false);
  assert.equal(h.host, 'dialog');
  assert.deepEqual(h.posts, []);
  h.fail = true;
  await h.yes.onclick();
  assert.ok(h.editor.open);
  assert.equal(h.focus, h.save);
  assert.equal(h.status, '保存失败');
  assert.equal(text.value, '留住这段草稿');
  h.fail = false;
  h.save.onclick();
  await h.yes.onclick();
  assert.equal(h.saved, 1);
  assert.equal(h.editor.open, false);
  assert.deepEqual(h.posts.at(-1).body, { directPrompt: '留住这段草稿', groupPrompt: '留住这段草稿\n\n保护隐私', groupReply: 'mention' });
});
