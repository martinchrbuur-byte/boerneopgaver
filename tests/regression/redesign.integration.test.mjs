import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

test('redesigned family flows start empty without changing legacy data', async () => {
  const dom = new JSDOM('<!doctype html><main id="app"></main>', { url: 'http://localhost' });
  const originalSetTimeout = globalThis.setTimeout;
  let idleSchedules = 0;
  globalThis.setTimeout = (callback, delay, ...args) => {
    if (delay === 60_000) idleSchedules += 1;
    return originalSetTimeout(callback, delay, ...args);
  };
  const previous = {};
  const locks = { request: async (_name, _options, callback) => callback({}) };
  for (const [key, value] of Object.entries({ window: dom.window, document: dom.window.document, navigator: { locks, onLine: true }, localStorage: dom.window.localStorage, FormData: dom.window.FormData, confirm: () => true })) {
    previous[key] = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  try {
    const old = JSON.stringify({ chores: [{ name: 'Gammel opgave' }], records: [] });
    localStorage.setItem('kids_chore_tracker_v1', old);
    localStorage.setItem('kids_chore_sync_queue_v1', '[{"legacy":true}]');
    const app = await import('../../src/redesign.js');
    await app.init();
    const schedulesBeforeMovement = idleSchedules;
    document.dispatchEvent(new window.Event('pointermove', { bubbles: true }));
    assert.ok(idleSchedules > schedulesBeforeMovement);
    const click = selector => {
      const element = document.querySelector(selector);
      assert.ok(element, selector);
      element.click();
    };
    const submit = selector => document.querySelector(selector).dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
    assert.match(document.body.textContent, /ingen opgaver endnu/i);
    assert.doesNotMatch(document.querySelector('#redesign-content').textContent, /roulette|feedback|samarbejde/i);
    click('[data-role="parent"]');
    assert.ok(document.querySelector('[data-form="parent-pin"]'));
    assert.equal(document.querySelector('[data-form="chore"]'), null);
    document.querySelector('[name="pin"]').value = '0000';
    submit('[data-form="parent-pin"]');
    assert.match(document.querySelector('[role="alert"]').textContent, /forkert/i);
    assert.equal(document.querySelector('[data-form="chore"]'), null);
    for (const digit of ['2', '1', '0', '7']) click(`[data-action="pin-digit"][data-digit="${digit}"]`);
    submit('[data-form="parent-pin"]');
    const syncStatus = document.querySelector('#redesign-sync');
    assert.equal(syncStatus.getAttribute('role'), 'status');
    assert.ok(syncStatus.compareDocumentPosition(document.querySelector('.parent-panel')) & window.Node.DOCUMENT_POSITION_FOLLOWING);
    app.setRedesignSyncStatus(document.querySelector('#app'), 'Synkroniseringskonflikt: Lokale ændringer er bevaret.');
    assert.match(syncStatus.textContent, /konflikt/i);
    assert.equal(syncStatus.dataset.error, 'true');
    document.querySelector('[name="name"]').value = 'Dæk bord';
    document.querySelector('[name="value"]').value = '10';
    document.querySelector('[name="max"]').value = '0';
    submit('[data-form="chore"]');
    click('[data-action="edit"]');
    document.querySelector('[name="name"]').value = 'Forældet ændring';
    const snapshot = JSON.parse(localStorage.getItem('opgavehelte_v2_offline'));
    snapshot.chores[0].name = 'Dæk bord sammen';
    localStorage.setItem('opgavehelte_v2_offline', JSON.stringify(snapshot));
    submit('[data-form="chore"]');
    assert.match(document.querySelector('.redesign-message').textContent, /ændret på en anden enhed/i);
    assert.equal(JSON.parse(localStorage.getItem('opgavehelte_v2_offline')).chores[0].name, 'Dæk bord sammen');
    click('[data-tab="checklist"]');
    document.querySelector('[name="title"]').value = 'Pak taske';
    submit('[data-form="checklist"]');
    click('[data-role="Hans Jørgen"]');
    click('[data-action="complete"]');
    assert.match(document.querySelector('.kid-balance').textContent, /10 kr/);
    click('[data-action="undo"]');
    assert.match(document.querySelector('.kid-balance').textContent, /0 kr/);
    click('[data-role="Andrea"]');
    click('[data-action="complete"]');
    click('[data-role="Hans Jørgen"]');
    click('[data-action="complete"]');
    click('[data-role="Andrea"]');
    click('[data-action="undo"]');
    assert.match(document.querySelector('.kid-balance').textContent, /0 kr/);
    click('[data-role="Hans Jørgen"]');
    assert.match(document.querySelector('.kid-balance').textContent, /10 kr/);
    click('[data-tab="checklist"]');
    click('[data-action="toggle"]');
    assert.match(document.querySelector('.kid-balance').textContent, /1 \/ 1/);
    click('[data-role="parent"]');
    assert.ok(document.querySelector('[data-form="parent-pin"]'));
    assert.equal(document.querySelector('[data-form="chore"]'), null);
    assert.equal(localStorage.getItem('kids_chore_tracker_v1'), old);
    assert.equal(localStorage.getItem('kids_chore_sync_queue_v1'), '[{"legacy":true}]');
  } finally {
    dom.window.close();
    globalThis.setTimeout = originalSetTimeout;
    for (const [key, descriptor] of Object.entries(previous)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  }
});

test('a second tab cannot start or write while the family lock is held', async () => {
  const dom = new JSDOM('<!doctype html><main id="app"></main>', { url: 'http://localhost' });
  const previous = {};
  const locks = { request: async (_name, _options, callback) => callback(null) };
  for (const [key, value] of Object.entries({ window: dom.window, document: dom.window.document, navigator: { locks, onLine: true }, localStorage: dom.window.localStorage })) {
    previous[key] = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  try {
    const app = await import('../../src/redesign.js?blocked-tab');
    await app.init();
    assert.match(document.querySelector('[role="alert"]').textContent, /anden fane/);
    assert.equal(localStorage.getItem('opgavehelte_v2_offline'), null);
    assert.equal(document.querySelector('[data-role]'), null);
  } finally {
    dom.window.close();
    for (const [key, descriptor] of Object.entries(previous)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  }
});
