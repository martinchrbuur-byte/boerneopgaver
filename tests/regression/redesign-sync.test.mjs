import test from 'node:test';
import assert from 'node:assert/strict';
import { createStorageService } from '../../src/services/storageService.js';
import { createRedesignSyncService } from '../../src/services/redesignSyncService.js';
import { createChecklistService } from '../../src/services/checklistService.js';
import { createChoreService } from '../../src/services/choreService.js';

function memoryStorage() {
  const data = new Map();
  return { getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, String(value)), removeItem: key => data.delete(key) };
}

function cloud() {
  let row = null;
  let loseInsertResponse = false;
  let beforeUpdate = async () => {};
  const tables = [];
  const abortable = action => ({
    abortSignal() { return this; },
    maybeSingle: action,
    single: action
  });
  const reverseKeys = value => Array.isArray(value) ? value.map(reverseKeys)
    : value && typeof value === 'object'
      ? Object.fromEntries(Object.entries(value).reverse().map(([key, item]) => [key, reverseKeys(item)]))
      : value;
  return {
    tables,
    client: { from(table) {
      tables.push(table);
      return {
        select: () => ({ eq: () => abortable(async () => ({ data: structuredClone(row), error: null })) }),
        insert: value => ({ select: () => abortable(async () => {
          if (row) return { error: new Error('duplicate') };
          row = structuredClone(value);
          if (loseInsertResponse) {
            loseInsertResponse = false;
            return { error: new Error('response lost after commit') };
          }
          return { data: { version: row.version }, error: null };
        }) }),
        update: value => ({ eq: () => ({ eq: (_key, version) => ({ select: () => abortable(async () => {
          await beforeUpdate();
          if (!row || row.version !== version) return { data: null, error: null };
          row = { ...row, ...structuredClone(value) };
          return { data: { version: row.version }, error: null };
        }) }) }) })
      };
    } },
    getRow: () => structuredClone(row),
    reorderPayload: () => { row.payload = reverseKeys(row.payload); },
    loseNextInsertResponse: () => { loseInsertResponse = true; },
    setBeforeUpdate: fn => { beforeUpdate = fn; }
  };
}

function makeDevice(remote, disk = memoryStorage()) {
  const store = createStorageService({ storage: disk, storageKey: 'v2', cloudSync: false, allowLegacyPayload: false });
  const sync = createRedesignSyncService({ client: remote.client, userId: 'family', storage: disk, storageService: store, storageKey: 'v2' });
  return { store, sync, disk };
}

test('v2 sync isolates the table and preserves concurrent local edits as conflicts', async () => {
  const remote = cloud();
  const a = makeDevice(remote);
  const b = makeDevice(remote);
  await a.sync.sync();
  a.store.updateData(data => ({ ...data, settings: { periodLengthDays: 14 } }));
  a.sync.markDirty();
  await a.sync.sync();
  await b.sync.sync();
  assert.equal(b.store.loadData().settings.periodLengthDays, 14);
  a.store.updateData(data => ({ ...data, settings: { periodLengthDays: 21 } }));
  a.sync.markDirty();
  b.store.updateData(data => ({ ...data, settings: { periodLengthDays: 30 } }));
  b.sync.markDirty();
  await a.sync.sync();
  await b.sync.sync();
  assert.match(b.sync.getStatus(), /konflikt/i);
  assert.equal(b.store.loadData().settings.periodLengthDays, 30);
  assert.equal(remote.getRow().payload.settings.periodLengthDays, 21);
  b.sync.markDirty();
  assert.match(b.sync.getStatus(), /konflikt/i);
  assert.equal(b.store.loadData().settings.periodLengthDays, 30);
  assert.equal(remote.getRow().payload.settings.periodLengthDays, 21);
  assert.ok(remote.tables.every(table => table === 'opgavehelte_v2'));
});

test('a stalled cloud request is aborted so local startup can continue', async () => {
  const disk = memoryStorage();
  const store = createStorageService({ storage: disk, storageKey: 'v2', cloudSync: false });
  let aborted = false;
  const client = { from: () => ({ select: () => ({ eq: () => ({
    abortSignal(signal) {
      return { maybeSingle: () => new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => { aborted = true; reject(new Error('aborted')); }, { once: true });
      }) };
    }
  }) }) }) };
  const sync = createRedesignSyncService({ client, userId: 'family', storage: disk, storageService: store, storageKey: 'v2', requestTimeoutMs: 10 });
  await sync.sync();
  assert.equal(aborted, true);
  assert.match(sync.getStatus(), /Kunne ikke synkronisere/);
  assert.deepEqual(store.loadData().chores, []);
});

test('a lost first-insert response is reconciled when cloud and local data match', async () => {
  const remote = cloud();
  const device = makeDevice(remote);
  device.store.updateData(data => ({ ...data, settings: { periodLengthDays: 14 } }));
  device.sync.markDirty();
  remote.loseNextInsertResponse();
  await device.sync.sync();
  assert.match(device.sync.getStatus(), /Kunne ikke synkronisere/);
  remote.reorderPayload();
  await device.sync.sync();
  assert.equal(device.sync.getStatus(), 'Synkroniseret.');
  assert.equal(remote.getRow().payload.settings.periodLengthDays, 14);
  assert.equal(remote.getRow().version, 1);
});

test('v2 sync merges independent checklist and pocket-money changes from a shared baseline', async () => {
  const remote = cloud();
  const a = makeDevice(remote);
  const b = makeDevice(remote);
  a.store.updateData(data => ({ ...data, settings: { periodLengthDays: 14 } }));
  a.sync.markDirty();
  await a.sync.sync();
  remote.reorderPayload();
  await b.sync.sync();
  a.store.updateData(data => ({ ...data, settings: { periodLengthDays: 21 } }));
  a.sync.markDirty();
  const checklist = createChecklistService({ storageService: b.store });
  checklist.createChecklist('2026-12-18', [{ title: 'Pak taske' }], {}, { actorRole: 'parent' });
  b.sync.markDirty();
  await a.sync.sync();
  await b.sync.sync();
  assert.equal(b.sync.getStatus(), 'Synkroniseret.');
  assert.equal(b.store.loadData().settings.periodLengthDays, 21);
  assert.equal(remote.getRow().payload.checklists[0].items[0].title, 'Pak taske');
  assert.equal(remote.getRow().payload.settings.periodLengthDays, 21);
});

test('independent daily carry-forwards with different timestamps do not conflict', async () => {
  const remote = cloud();
  const a = makeDevice(remote);
  const b = makeDevice(remote);
  const aChecklist = createChecklistService({ storageService: a.store, nowProvider: () => '2026-12-19T07:00:00.000Z' });
  const bChecklist = createChecklistService({ storageService: b.store, nowProvider: () => '2026-12-19T07:05:00.000Z' });
  aChecklist.createChecklist('2026-12-18', [{ title: 'Pak taske' }], {}, { actorRole: 'parent' });
  a.sync.markDirty();
  await a.sync.sync();
  await b.sync.sync();
  aChecklist.carryForwardChecklist('2026-12-19');
  bChecklist.carryForwardChecklist('2026-12-19');
  a.sync.markDirty();
  b.sync.markDirty();
  await a.sync.sync();
  await b.sync.sync();
  assert.equal(b.sync.getStatus(), 'Synkroniseret.');
  assert.equal(remote.getRow().payload.checklists.find(item => item.dateIso === '2026-12-19').items[0].title, 'Pak taske');
});

test('automatic carry-forward does not conflict with a completed item on another device', async () => {
  const remote = cloud();
  const a = makeDevice(remote);
  const b = makeDevice(remote);
  const aChecklist = createChecklistService({ storageService: a.store, nowProvider: () => '2026-12-19T07:00:00.000Z' });
  const bChecklist = createChecklistService({ storageService: b.store, nowProvider: () => '2026-12-19T07:05:00.000Z' });
  aChecklist.createChecklist('2026-12-18', [{ title: 'Pak taske', assignedTo: ['Andrea'] }], {}, { actorRole: 'parent' });
  a.sync.markDirty();
  await a.sync.sync();
  await b.sync.sync();
  const today = aChecklist.carryForwardChecklist('2026-12-19').state.checklist;
  bChecklist.carryForwardChecklist('2026-12-19');
  aChecklist.toggleComplete('2026-12-19', today.items[0].id, 'Andrea');
  a.sync.markDirty();
  b.sync.markDirty();
  await a.sync.sync();
  await b.sync.sync();
  assert.equal(b.sync.getStatus(), 'Synkroniseret.');
  assert.ok(b.store.loadData().checklists.find(item => item.dateIso === '2026-12-19').items[0].completedAt);
});

test('automatic carry-forward at the history limit preserves another device’s completion', async () => {
  const remote = cloud();
  const a = makeDevice(remote);
  const b = makeDevice(remote);
  const aChecklist = createChecklistService({ storageService: a.store, historyLimit: 14 });
  const bChecklist = createChecklistService({ storageService: b.store, historyLimit: 14 });
  aChecklist.createChecklist('2026-12-01', [{ title: 'Pak taske', assignedTo: ['Andrea'] }], {}, { actorRole: 'parent' });
  for (let day = 2; day <= 14; day += 1) aChecklist.carryForwardChecklist(`2026-12-${String(day).padStart(2, '0')}`);
  a.sync.markDirty();
  await a.sync.sync();
  await b.sync.sync();
  const today = aChecklist.carryForwardChecklist('2026-12-15').state.checklist;
  bChecklist.carryForwardChecklist('2026-12-15');
  aChecklist.toggleComplete('2026-12-15', today.items[0].id, 'Andrea');
  a.sync.markDirty();
  b.sync.markDirty();
  await a.sync.sync();
  await b.sync.sync();
  assert.equal(b.sync.getStatus(), 'Synkroniseret.');
  assert.equal(b.store.loadData().checklists.length, 14);
  assert.ok(b.store.loadData().checklists.find(item => item.dateIso === '2026-12-15').items[0].completedAt);
});

test('different manual checklist edits remain a conflict and preserve both copies', async () => {
  const remote = cloud();
  const a = makeDevice(remote);
  const b = makeDevice(remote);
  const aChecklist = createChecklistService({ storageService: a.store });
  const bChecklist = createChecklistService({ storageService: b.store });
  aChecklist.createChecklist('2026-12-18', [], {}, { actorRole: 'parent' });
  a.sync.markDirty();
  await a.sync.sync();
  await b.sync.sync();
  aChecklist.addItem('2026-12-18', { title: 'Børst tænder' }, { actorRole: 'parent' });
  bChecklist.addItem('2026-12-18', { title: 'Pak taske' }, { actorRole: 'parent' });
  a.sync.markDirty();
  b.sync.markDirty();
  await a.sync.sync();
  await b.sync.sync();
  assert.match(b.sync.getStatus(), /konflikt/i);
  assert.equal(b.store.loadData().checklists[0].items[0].title, 'Pak taske');
  assert.equal(remote.getRow().payload.checklists[0].items[0].title, 'Børst tænder');
});

test('a stale tab does not overwrite another tab’s unsynced local edits', async () => {
  const remote = cloud();
  const disk = memoryStorage();
  const staleTab = makeDevice(remote, disk);
  const editingTab = makeDevice(remote, disk);
  staleTab.store.updateData(data => ({ ...data, settings: { periodLengthDays: 14 } }));
  staleTab.sync.markDirty();
  await staleTab.sync.sync();
  const otherDevice = makeDevice(remote);
  await otherDevice.sync.sync();
  otherDevice.store.updateData(data => ({ ...data, settings: { periodLengthDays: 21 } }));
  otherDevice.sync.markDirty();
  await otherDevice.sync.sync();
  editingTab.store.updateData(data => ({ ...data, settings: { periodLengthDays: 30 } }));
  editingTab.sync.markDirty();
  await staleTab.sync.sync();
  assert.match(staleTab.sync.getStatus(), /konflikt/i);
  assert.equal(staleTab.store.loadData().settings.periodLengthDays, 30);
  assert.equal(remote.getRow().payload.settings.periodLengthDays, 21);
});

test('v2 sync preserves edits when no shared baseline exists', async () => {
  const remote = cloud();
  const a = makeDevice(remote);
  const b = makeDevice(remote);
  a.store.updateData(data => ({ ...data, settings: { periodLengthDays: 14 } }));
  a.sync.markDirty();
  await a.sync.sync();
  b.store.updateData(data => ({ ...data, settings: { periodLengthDays: 30 } }));
  b.sync.markDirty();
  await b.sync.sync();
  assert.match(b.sync.getStatus(), /konflikt/i);
  assert.equal(b.store.loadData().settings.periodLengthDays, 30);
  assert.equal(remote.getRow().payload.settings.periodLengthDays, 14);
});

test('a recovered older backup cannot silently replace newer cloud data', async () => {
  const remote = cloud();
  const device = makeDevice(remote);
  device.store.updateData(data => ({ ...data, settings: { periodLengthDays: 14 } }));
  device.sync.markDirty();
  await device.sync.sync();
  device.store.updateData(data => ({ ...data, settings: { periodLengthDays: 21 } }));
  device.sync.markDirty();
  await device.sync.sync();
  device.disk.setItem('v2', '{broken');
  await device.sync.sync();
  assert.match(device.sync.getStatus(), /gendannet lokal sikkerhedskopi/i);
  assert.equal(device.store.loadData().settings.periodLengthDays, 14);
  assert.equal(device.disk.getItem('v2__damaged'), '{broken');
  const reloaded = makeDevice(remote, device.disk);
  await reloaded.sync.sync();
  assert.match(reloaded.sync.getStatus(), /gendannet lokal sikkerhedskopi/i);
  device.store.updateData(data => ({ ...data, settings: { periodLengthDays: 30 } }));
  device.sync.markDirty();
  await device.sync.sync();
  assert.match(device.sync.getStatus(), /konflikt/i);
  assert.equal(remote.getRow().payload.settings.periodLengthDays, 21);
  assert.equal(device.store.loadData().settings.periodLengthDays, 30);
});

test('a structurally damaged v2 snapshot is preserved and cannot overwrite cloud data', async () => {
  const remote = cloud();
  const device = makeDevice(remote);
  createChoreService({ storageService: device.store }).addChore('Dæk bord', { actorRole: 'parent' });
  device.sync.markDirty();
  await device.sync.sync();
  const damaged = JSON.parse(device.disk.getItem('v2'));
  delete damaged.chores[0].id;
  device.disk.setItem('v2', JSON.stringify(damaged));
  device.disk.removeItem('v2__backup_latest');
  device.disk.removeItem('v2__backup_previous');
  await device.sync.sync();
  assert.match(device.sync.getStatus(), /Kunne ikke synkronisere/);
  assert.throws(() => device.store.loadData(), /Unable to recover/);
  assert.deepEqual(JSON.parse(device.disk.getItem('v2')), damaged);
  assert.equal(remote.getRow().payload.chores[0].name, 'Dæk bord');
});

test('a damaged journal blocks cloud sync even if the primary snapshot is intact', async () => {
  const remote = cloud();
  const device = makeDevice(remote);
  device.store.updateData(data => ({ ...data, settings: { periodLengthDays: 14 } }));
  device.sync.markDirty();
  await device.sync.sync();
  device.disk.setItem('v2__journal', '{damaged-journal');
  await device.sync.sync();
  assert.match(device.sync.getStatus(), /beskadiget lokal journal/i);
  assert.equal(device.disk.getItem('v2__damaged_journal'), '{damaged-journal');
  assert.equal(remote.getRow().payload.settings.periodLengthDays, 14);
  device.disk.setItem('v2__journal', device.disk.getItem('v2'));
  await device.sync.sync();
  assert.match(device.sync.getStatus(), /beskadiget lokal journal/i);
});

test('a remaining journal marks even an identical primary as recovered before cloud sync', async () => {
  const remote = cloud();
  const a = makeDevice(remote);
  const b = makeDevice(remote);
  a.store.updateData(data => ({ ...data, settings: { periodLengthDays: 14 } }));
  a.sync.markDirty();
  await a.sync.sync();
  await b.sync.sync();
  b.store.updateData(data => ({ ...data, settings: { periodLengthDays: 21 } }));
  b.sync.markDirty();
  await b.sync.sync();
  a.store.updateData(data => ({ ...data, settings: { periodLengthDays: 30 } }));
  a.disk.setItem('v2__journal', a.disk.getItem('v2'));
  await a.sync.sync();
  assert.match(a.sync.getStatus(), /konflikt/i);
  assert.equal(a.store.loadData().settings.periodLengthDays, 30);
  assert.equal(remote.getRow().payload.settings.periodLengthDays, 21);
});

test('pocket-money sections are kept together when changes could affect earnings', async () => {
  const remote = cloud();
  const a = makeDevice(remote);
  const b = makeDevice(remote);
  a.store.updateData(data => ({ ...data, settings: { periodLengthDays: 14 } }));
  a.sync.markDirty();
  await a.sync.sync();
  await b.sync.sync();
  a.store.updateData(data => ({ ...data, settings: { periodLengthDays: 21 } }));
  a.sync.markDirty();
  createChoreService({ storageService: b.store }).addChore('Dæk bord', { actorRole: 'parent' });
  b.sync.markDirty();
  await a.sync.sync();
  await b.sync.sync();
  assert.match(b.sync.getStatus(), /konflikt/i);
  assert.equal(b.store.loadData().chores[0].name, 'Dæk bord');
  assert.equal(remote.getRow().payload.settings.periodLengthDays, 21);
  assert.equal(remote.getRow().payload.chores.length, 0);
});

test('edits made during an upload remain pending and are synced afterwards', async () => {
  const remote = cloud();
  const device = makeDevice(remote);
  device.store.updateData(data => ({ ...data, settings: { periodLengthDays: 14 } }));
  device.sync.markDirty();
  await device.sync.sync();
  let release;
  let started;
  const updating = new Promise(resolve => { started = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  remote.setBeforeUpdate(async () => { started(); await gate; });
  device.store.updateData(data => ({ ...data, settings: { periodLengthDays: 21 } }));
  device.sync.markDirty();
  const first = device.sync.sync();
  await updating;
  device.store.updateData(data => ({ ...data, settings: { periodLengthDays: 30 } }));
  device.sync.markDirty();
  release();
  await first;
  assert.match(device.sync.getStatus(), /afventer/);
  remote.setBeforeUpdate(async () => {});
  await device.sync.sync();
  assert.equal(remote.getRow().payload.settings.periodLengthDays, 30);
});

test('another tab’s edit during an upload remains pending', async () => {
  const remote = cloud();
  const device = makeDevice(remote);
  const otherTab = makeDevice(remote, device.disk);
  device.store.updateData(data => ({ ...data, settings: { periodLengthDays: 14 } }));
  device.sync.markDirty();
  await device.sync.sync();
  let release;
  let started;
  const updating = new Promise(resolve => { started = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  remote.setBeforeUpdate(async () => { started(); await gate; });
  device.store.updateData(data => ({ ...data, settings: { periodLengthDays: 21 } }));
  device.sync.markDirty();
  const upload = device.sync.sync();
  await updating;
  otherTab.store.updateData(data => ({ ...data, settings: { periodLengthDays: 30 } }));
  otherTab.sync.markDirty();
  release();
  await upload;
  assert.match(device.sync.getStatus(), /afventer/);
  remote.setBeforeUpdate(async () => {});
  await device.sync.sync();
  assert.equal(remote.getRow().payload.settings.periodLengthDays, 30);
});
