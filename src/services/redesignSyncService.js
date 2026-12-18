import { canonicalStringify, isRedesignStoragePayload } from './storageService.js';
import { carryForwardItemId, normalizeChecklist, REDESIGN_CHECKLIST_HISTORY_LIMIT } from '../shared/checklistModel.js';

// Chores, earnings, periods and settings must move together: a record can
// reference a deleted chore or a period already marked as paid.
const MERGE_GROUPS = [
  ['chores', 'records', 'periods', 'settings', 'pendingCollaborations'],
  ['checklists'],
  ['ui'],
  ['feedback'],
  ['roulette']
];

function checklistContent(checklist) {
  const { updatedAt, ...content } = checklist;
  return content;
}

function comparableData(data) {
  return canonicalStringify(MERGE_GROUPS.map(keys => keys.map(key => key === 'checklists'
    ? data[key].map(checklistContent) : data[key])));
}

function isAutomaticCarryForwardOnly(base, next) {
  const nextByDate = new Map(next.map(checklist => [checklist.dateIso, checklist]));
  const earliest = next.map(item => item.dateIso).sort()[0];
  if (base.some(checklist => {
    const retained = nextByDate.get(checklist.dateIso);
    if (!retained) return next.length !== REDESIGN_CHECKLIST_HISTORY_LIMIT || checklist.dateIso >= earliest;
    return canonicalStringify(checklistContent(checklist)) !== canonicalStringify(checklistContent(retained));
  })) return false;
  const known = [...base];
  const extra = next.filter(item => !base.some(previous => previous.dateIso === item.dateIso))
    .sort((a, b) => a.dateIso.localeCompare(b.dateIso));
  if (!extra.length) return false;
  for (const checklist of extra) {
    const previous = known.filter(item => item.dateIso < checklist.dateIso)
      .sort((a, b) => b.dateIso.localeCompare(a.dateIso))[0];
    if (!previous) return false;
    const expected = normalizeChecklist({
      dateIso: checklist.dateIso,
      items: previous.items.map(item => ({
        ...item,
        id: carryForwardItemId(checklist.dateIso, item.id),
        completedAt: null,
        completedBy: null
      })),
      meta: previous.meta
    });
    if (canonicalStringify(checklistContent(expected)) !== canonicalStringify(checklistContent(checklist))) return false;
    known.push(checklist);
  }
  return true;
}

function mergeDisjointChanges(base, local, remote) {
  const merged = { ...local };
  for (const keys of MERGE_GROUPS) {
    const snapshot = data => canonicalStringify(keys.map(key => key === 'checklists'
      ? data[key].map(checklistContent) : data[key]));
    const baseline = snapshot(base);
    const localValue = snapshot(local);
    const remoteValue = snapshot(remote);
    if (localValue !== baseline && remoteValue !== baseline && localValue !== remoteValue) {
      if (keys[0] !== 'checklists') return null;
      if (isAutomaticCarryForwardOnly(base.checklists, local.checklists)) {
        merged.checklists = remote.checklists;
        continue;
      }
      if (!isAutomaticCarryForwardOnly(base.checklists, remote.checklists)) return null;
    }
    if (localValue === baseline) {
      for (const key of keys) merged[key] = remote[key];
    }
  }
  return merged;
}

// The v2 snapshot lives in its own table and never accesses legacy rows or queues.
export function createRedesignSyncService({ client, userId, storage, storageService, storageKey, onChange = () => {}, requestTimeoutMs = 5000 }) {
  const metaKey = `${storageKey}__sync`;
  let meta = JSON.parse(storage.getItem(metaKey) || '{"version":null,"revision":0,"syncedRevision":0}');
  let running = null;
  let status = '';
  let conflict = false;

  function refreshMeta() {
    const stored = storage.getItem(metaKey);
    if (stored) meta = JSON.parse(stored);
  }

  function persistMeta() {
    storage.setItem(metaKey, JSON.stringify(meta));
  }

  function setStatus(message) {
    status = message;
    onChange(message);
  }

  function markDirty() {
    refreshMeta();
    meta.revision += 1;
    persistMeta();
    if (!conflict) setStatus('Ændringer er gemt på denne enhed og afventer synkronisering.');
  }

  async function sync() {
    if (running) return running;
    running = (async () => {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), requestTimeoutMs);
      try {
        const { data: remote, error } = await client.from('opgavehelte_v2').select('payload, version').eq('user_id', userId).abortSignal(controller.signal).maybeSingle();
        if (error) throw error;
        if (remote && (!Number.isSafeInteger(remote.version) || remote.version < 1 || !isRedesignStoragePayload(remote.payload))) {
          throw new Error('Invalid redesign cloud snapshot.');
        }
        refreshMeta();
        const localData = storageService.loadData();
        const recoveryStatus = storageService.getRecoveryStatus?.();
        if (recoveryStatus === 'damaged-journal') {
          conflict = true;
          setStatus('Synkroniseringskonflikt: En beskadiget lokal journal er bevaret til gennemgang. Synkronisering er stoppet.');
          return;
        }
        if (remote && recoveryStatus) {
          if (!isRedesignStoragePayload(meta.basePayload) || comparableData(localData) !== comparableData(meta.basePayload)) {
            conflict = true;
            setStatus('Synkroniseringskonflikt: En gendannet lokal sikkerhedskopi afviger fra den sidst synkroniserede version. Begge kopier er bevaret.');
            return;
          }
          storageService.clearRecoveryStatus();
        }
        const dirty = meta.revision !== meta.syncedRevision;
        if (dirty) {
          if (remote && comparableData(localData) === comparableData(remote.payload)) {
            meta.version = remote.version;
            meta.basePayload = remote.payload;
            meta.syncedRevision = meta.revision;
            persistMeta();
            conflict = false;
            setStatus('Synkroniseret.');
            return;
          }
          if ((remote?.version ?? null) !== meta.version) {
            const merged = remote && isRedesignStoragePayload(meta.basePayload)
              ? mergeDisjointChanges(meta.basePayload, storageService.loadData(), remote.payload)
              : null;
            if (!merged) {
              conflict = true;
              setStatus('Synkroniseringskonflikt: Data på denne enhed og i skyen er forskellige. Lokale ændringer er bevaret.');
              return;
            }
            storageService.saveDataWithOptions(merged, { source: 'remote', skipCloudSync: true });
            meta.version = remote.version;
            meta.basePayload = remote.payload;
            persistMeta();
            conflict = false;
            setStatus('Data opdateret fra skyen.');
          }
          const revision = meta.revision;
          const baseVersion = meta.version;
          const payload = storageService.loadData();
          let result;
          if (remote) {
            result = await client.from('opgavehelte_v2').update({ payload, version: remote.version + 1 })
              .eq('user_id', userId).eq('version', remote.version).select('version').abortSignal(controller.signal).maybeSingle();
            if (!result.error && !result.data) {
              conflict = true;
              setStatus('Synkroniseringskonflikt: Data blev ændret på en anden enhed. Lokale ændringer er bevaret.');
              return;
            }
          } else {
            result = await client.from('opgavehelte_v2').insert({ user_id: userId, payload, version: 1 }).select('version').abortSignal(controller.signal).single();
          }
          if (result.error) throw result.error;
          refreshMeta();
          if (meta.version !== baseVersion) {
            setStatus('Ændringer er gemt på denne enhed og afventer synkronisering.');
            return;
          }
          meta.version = result.data.version;
          meta.basePayload = payload;
          meta.syncedRevision = revision;
          persistMeta();
          conflict = false;
          setStatus(meta.revision === revision ? 'Synkroniseret.' : 'Ændringer afventer synkronisering.');
        } else if (remote && remote.version !== meta.version) {
          storageService.saveDataWithOptions(remote.payload, { source: 'remote', skipCloudSync: true });
          meta.version = remote.version;
          meta.basePayload = remote.payload;
          persistMeta();
          conflict = false;
          setStatus('Data opdateret fra skyen.');
        } else if (!remote && meta.version !== null) {
          setStatus('Cloud-data mangler. Data på denne enhed er bevaret.');
        } else {
          if (remote && !isRedesignStoragePayload(meta.basePayload)) {
            meta.basePayload = remote.payload;
            persistMeta();
          }
          conflict = false;
          setStatus('Synkroniseret.');
        }
      } catch (error) {
        console.warn('Redesign sync failed:', error);
        setStatus(conflict
          ? 'Synkroniseringskonflikt: Kunne ikke forbinde til skyen. Lokale ændringer er bevaret.'
          : 'Kunne ikke synkronisere. Data er gemt på denne enhed.');
      } finally {
        clearTimeout(timeout);
      }
    })().finally(() => { running = null; });
    return running;
  }

  return { markDirty, sync, whenIdle: () => running || Promise.resolve(), getStatus: () => status };
}
