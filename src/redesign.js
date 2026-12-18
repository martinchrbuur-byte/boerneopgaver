import { isSupabaseConfigured } from './config/supabaseConfig.js';
import { startAuthFlow, resolveInitialAuthPage, authErrorMessage } from './modules/authFlow.js';
import { createStorageService, KIDS } from './services/storageService.js';
import { createChoreService } from './services/choreService.js';
import { createChecklistService } from './services/checklistService.js';
import { createPeriodService } from './services/periodService.js';
import { createRedesignSyncService } from './services/redesignSyncService.js';
import { acquireSingleWriter } from './services/singleWriterService.js';
import { createParentAccessService } from './services/parentAccessService.js';
import { createScreensaverService } from './services/screensaverService.js';
import { createScreensaverView } from './ui/screensaverView.js';
import { createMainView } from './ui/mainView.js';
import { escapeHtml as esc } from './shared/htmlSanitizer.js';
import { canKidToggleItem, REDESIGN_CHECKLIST_HISTORY_LIMIT } from './shared/checklistModel.js';
import { getCurrentSession, getSupabaseClient, onAuthStateChange, sendPasswordResetEmail, signInWithEmail, signOutCurrentUser, signUpWithEmail, updateCurrentUserPassword } from './services/supabaseService.js';
import { registerServiceWorker } from './pwa/registerServiceWorker.js';

const root = document.querySelector('#app');
let dispose = () => {};
let disposal = Promise.resolve();
let generation = 0;
let transitioning = false;
const dateString = (date = new Date()) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
const money = value => `${Number(value || 0).toLocaleString('da-DK', { maximumFractionDigits: 2 })} kr.`;

export function setRedesignSyncStatus(rootElement, message) {
  const target = rootElement.querySelector('#redesign-sync');
  if (!target) return;
  target.textContent = message || 'Data gemmes på denne enhed.';
  target.dataset.error = /konflikt|kunne ikke|mangler|beskadiget/i.test(target.textContent) ? 'true' : 'false';
}

async function showAuth(message = '', page = 'login') {
  if (transitioning) return;
  transitioning = true;
  generation += 1;
  await disposeCurrent();
  await startAuthFlow({ root, initialPage: page, message, init, signUpWithEmail, signInWithEmail, sendPasswordResetEmail, updateCurrentUserPassword });
  transitioning = false;
}

function disposeCurrent() {
  const previous = dispose;
  dispose = () => {};
  disposal = disposal.then(previous);
  return disposal;
}

function showWriterError(message) {
  root.innerHTML = `<section class="redesign redesign-parent"><div class="parent-panel"><h1>Opgavehelte kan ikke åbnes</h1><p role="alert">${esc(message)}</p><button type="button" id="writer-retry">Prøv igen</button></div></section>`;
  root.querySelector('#writer-retry').addEventListener('click', init);
}

export async function init() {
  const currentGeneration = ++generation;
  await disposeCurrent();
  if (currentGeneration !== generation) return;
  let session = null;
  if (isSupabaseConfigured()) {
    try {
      session = await getCurrentSession();
      if (currentGeneration !== generation) return;
      if (!session?.user?.id) {
        await showAuth('', resolveInitialAuthPage());
        return;
      }
    } catch (error) {
      await showAuth(authErrorMessage(error, 'Kunne ikke hente login-status.'), 'welcome');
      return;
    }
  }

  const storageKey = `opgavehelte_v2_${session?.user?.id || 'offline'}`;
  let writer;
  try {
    writer = await acquireSingleWriter(storageKey);
  } catch (error) {
    console.error('Could not acquire the single-writer lock:', error);
    if (currentGeneration === generation) showWriterError('Kunne ikke sikre lokal datalagring. Prøv igen.');
    return;
  }
  if (currentGeneration !== generation) {
    if (writer.acquired) await writer.release();
    return;
  }
  if (!writer.acquired) {
    showWriterError(writer.reason === 'occupied'
      ? 'Opgavehelte er allerede åben i en anden fane eller et andet vindue. Luk det først, og prøv igen.'
      : 'Denne browser understøtter ikke sikker enkelt-skriver-lagring. Brug en opdateret Chromium-browser over HTTPS eller localhost.');
    return;
  }
  let disposed = false;
  let cleanup = () => {};
  let sync = null;
  dispose = async () => {
    disposed = true;
    try {
      cleanup();
      await sync?.whenIdle();
    } finally {
      await writer.release();
    }
  };
  try {
  const rawStorage = createStorageService({
    storageKey, cloudSync: false, allowLegacyPayload: false,
    beforeLocalWrite: () => sync?.markDirty()
  });
  let remoteUpdatePending = false;
  const storage = rawStorage;
  if (session) {
    sync = createRedesignSyncService({
      client: getSupabaseClient(), userId: session.user.id, storage: localStorage,
      storageService: rawStorage, storageKey, onChange: status => {
        if (status === 'Data opdateret fra skyen.') remoteUpdatePending = true;
        renderSyncStatus();
      }
    });
    await sync.sync();
    if (disposed || currentGeneration !== generation) return;
  }
  const chores = createChoreService({ storageService: storage });
  const checklists = createChecklistService({ storageService: storage, historyLimit: REDESIGN_CHECKLIST_HISTORY_LIMIT });
  const periods = createPeriodService({ storageService: storage });
  const parentAccess = createParentAccessService();
  let role = KIDS[0];
  let parentPrompt = false;
  let pinDraft = '';
  let tab = 'chores';
  let page = 0;
  let editing = null;
  let editingBase = null;
  let message = '';

  // Reuse the complete existing scene markup and renderers.
  const sceneHolder = document.implementation.createHTMLDocument('').createElement('div');
  const legacyView = createMainView(sceneHolder);
  const overlay = legacyView.screensaverOverlay;
  root.innerHTML = '<div id="redesign-content"></div>';
  root.append(overlay);
  const content = root.querySelector('#redesign-content');
  const saverView = createScreensaverView(overlay);
  const saver = createScreensaverService({ onActivate: scene => saverView.show(scene), onDismiss: () => saverView.hide() });

  function renderSyncStatus() {
    const recoveryStatus = rawStorage.getRecoveryStatus();
    const message = recoveryStatus === 'damaged-journal'
      ? 'En beskadiget lokal journal er bevaret til gennemgang. Synkronisering er stoppet.'
      : sync?.getStatus();
    setRedesignSyncStatus(root, message);
  }
  function assignedInputs(selected = KIDS) {
    return KIDS.map(kid => `<label><input type="checkbox" name="assignedTo" value="${esc(kid)}" ${selected.includes(kid) ? 'checked' : ''}> ${esc(kid)}</label>`).join('');
  }
  function checklistToday() {
    const date = dateString();
    if (!checklists.getChecklist(date).state.checklist) checklists.carryForwardChecklist(date, { actorRole: 'parent' });
    return checklists.getChecklist(date).state.checklist;
  }
  function render() {
    if (disposed) return;
    remoteUpdatePending = false;
    const parent = role === 'parent';
    const period = periods.getActivePeriod() || periods.ensureActivePeriod();
    const earnings = periods.getPeriodEarnings(period.id);
    const state = chores.getState({ activePeriodId: period.id });
    const checklist = checklistToday();
    const items = checklist?.items || [];
    saver.setEnabled(!parent);
    const navigation = parent
      ? [['chores', 'Opgaver'], ['checklist', 'Morgenliste'], ['money', 'Lommepenge']]
      : [['chores', '🪙 Lommepenge'], ['checklist', '☀️ Klar til dagen']];
    content.innerHTML = `
      <div class="redesign ${parent ? 'redesign-parent' : 'redesign-kid'}">
        <header class="redesign-header">
          <div class="redesign-brand"><img src="./favicon.svg" alt="" width="48" height="48"><div><strong>Opgavehelte</strong><small>${parent ? 'Forældreområdet' : 'Hej, ' + esc(role) + '!'}</small></div></div>
          <div class="redesign-people">${parent
            ? `<button type="button" data-role="${esc(KIDS[0])}">← Til børnene</button>`
            : `${KIDS.map(kid => `<button type="button" data-role="${esc(kid)}" aria-pressed="${role === kid}">${esc(kid)}</button>`).join('')}<button type="button" data-role="parent">Forældre</button>`}</div>
        </header>
        <nav class="redesign-nav" aria-label="Vælg område">${navigation.map(([id, label]) => `<button type="button" data-tab="${id}" aria-pressed="${tab === id}">${label}</button>`).join('')}</nav>
        ${parent ? '<p id="redesign-sync" class="redesign-sync" role="status" aria-live="polite"></p>' : ''}
        <div class="redesign-body">${parent ? renderParent(state, items, period, earnings) : renderKid(state, items, earnings, period)}</div>
        <p class="redesign-message" role="status">${parentPrompt ? '' : esc(message)}</p>
        ${parent && session ? '<footer><button type="button" data-action="sync">Synkroniser</button><button type="button" data-action="logout">Log ud</button></footer>' : ''}
        ${parentPrompt ? `<div class="parent-pin-overlay"><section class="parent-pin-dialog" role="dialog" aria-modal="true" aria-labelledby="parent-pin-title"><h1 id="parent-pin-title">Forældreområdet</h1><form data-form="parent-pin"><label>PIN-kode <input name="pin" type="password" inputmode="numeric" autocomplete="off" maxlength="4" value="${esc(pinDraft)}"></label>${message ? `<p role="alert">${esc(message)}</p>` : ''}<div class="parent-pin-pad">${['1','2','3','4','5','6','7','8','9','clear','0','back'].map(digit => `<button type="button" data-action="pin-digit" data-digit="${digit}" aria-label="${digit === 'clear' ? 'Ryd PIN' : digit === 'back' ? 'Slet sidste ciffer' : digit}">${digit === 'clear' ? 'Ryd' : digit === 'back' ? '⌫' : digit}</button>`).join('')}</div><div class="parent-pin-actions"><button type="button" data-action="cancel-parent">Annuller</button><button type="submit">Åbn</button></div></form></section></div>` : ''}
      </div>`;
    renderSyncStatus();
  }

  function renderKid(state, items, earnings, period) {
    const list = tab === 'chores'
      ? state.chores.filter(chore => chore.assignedTo.includes(role))
      : items.filter(item => canKidToggleItem(item, role, role));
    const pageCount = Math.max(1, Math.ceil(list.length / 4));
    page = Math.min(page, pageCount - 1);
    const visible = list.slice(page * 4, page * 4 + 4);
    const cards = visible.map(item => {
      if (tab === 'checklist') return `<button type="button" class="hero-card ${item.completedAt ? 'done' : ''}" data-action="toggle" data-id="${esc(item.id)}"><span class="hero-icon">${item.completedAt ? '✓' : '☀️'}</span><strong>${esc(item.title)}</strong><small>${item.completedAt ? 'Færdig!' : 'Tryk når du er klar'}</small></button>`;
      const canUndo = state.records.some(record => record.choreId === item.id && record.periodId === period.id && !record.undoneAt && record.completedBy === role);
      return `<div class="hero-card ${item.isFullyDone ? 'done' : ''}"><span class="hero-icon">⭐</span><strong>${esc(item.name)}</strong><small>${money(item.value)} · ${item.periodCompletionCount}${item.maxPerPeriod ? ` / ${item.maxPerPeriod}` : ''} klaret</small><div class="hero-actions"><button type="button" data-action="complete" data-id="${esc(item.id)}" ${item.isFullyDone ? 'disabled' : ''}>${item.isFullyDone ? 'Klaret!' : 'Jeg har klaret den'}</button>${canUndo ? `<button type="button" data-action="undo" data-id="${esc(item.id)}">Fortryd</button>` : ''}</div></div>`;
    }).join('');
    return `<section class="kid-heading"><div><p>${tab === 'chores' ? 'DIN SKATTEKISTE' : 'GOD MORGEN'}</p><h1>${tab === 'chores' ? 'Små opgaver, store sejre!' : 'Klar til at komme afsted?'}</h1></div><div class="kid-balance">${tab === 'chores' ? money(earnings[role]) : `${list.filter(item => item.completedAt).length} / ${list.length}`}</div></section>
      <div class="hero-grid">${cards || `<p class="redesign-empty">${tab === 'chores' ? 'Der er ingen opgaver endnu. En voksen kan tilføje dem.' : 'Morgenlisten er tom. En voksen kan tilføje punkter.'}</p>`}</div>
      <div class="redesign-pages"><button type="button" data-action="prev" ${page === 0 ? 'disabled' : ''}>← Forrige</button><span>Side ${page + 1} af ${pageCount}</span><button type="button" data-action="next" ${page >= pageCount - 1 ? 'disabled' : ''}>Næste →</button></div>`;
  }

  function renderParent(state, items, period, earnings) {
    if (tab === 'checklist') return `<section class="parent-panel"><h1>Morgenlisten</h1><p>Punkterne bliver klar igen hver dag. Tildel dem til de børn, der skal kunne markere dem.</p>
      <form data-form="checklist"><label>Nyt punkt <input name="title" maxlength="120" required placeholder="F.eks. pak skoletasken"></label><div class="redesign-assignees">${assignedInputs()}</div><button type="submit">Tilføj punkt</button></form>
      <ul class="parent-list">${items.map(item => `<li><div><strong>${esc(item.title)}</strong><small>${esc(item.assignedTo.length ? item.assignedTo.join(', ') : 'Begge børn')}</small></div><button data-action="delete-item" data-id="${esc(item.id)}">Slet</button></li>`).join('') || '<li>Ingen punkter endnu.</li>'}</ul></section>`;
    if (tab === 'money') return `<section class="parent-panel"><h1>Lommepenge</h1><p>Aktuel periode: ${esc(period.startDate)} – ${esc(period.endDate)}</p><div class="money-cards">${KIDS.map(kid => `<div><span>${esc(kid)}</span><strong>${money(earnings[kid])}</strong></div>`).join('')}</div><form data-form="period"><label>Periodelængde i dage <input name="days" type="number" min="1" max="365" value="${periods.getSettings().periodLengthDays}" required></label><button>Gem</button></form><button type="button" data-action="close-period">Afslut perioden og marker som betalt</button></section>`;
    const draft = state.chores.find(chore => chore.id === editing);
    return `<section class="parent-panel"><h1>${draft ? 'Rediger opgave' : 'Opgaver til lommepenge'}</h1><form data-form="chore"><div class="parent-fields"><label>Opgave <input name="name" required maxlength="80" value="${esc(draft?.name || '')}" placeholder="F.eks. dæk bord"></label><label>Beløb i kr. <input name="value" type="number" min="0" step="0.5" required value="${draft?.value ?? 0}"></label><label>Maks pr. periode <input name="max" type="number" min="0" step="1" required value="${draft?.maxPerPeriod ?? 1}"></label><label>Dagligt mål ved ubegrænset <input name="cap" type="number" min="1" step="1" required value="${draft?.unlimitedDailyCap ?? 1}"></label></div><p>0 betyder ubegrænset antal i perioden.</p><div class="redesign-assignees">${assignedInputs(draft?.assignedTo)}</div><button type="submit">${draft ? 'Gem ændringer' : 'Tilføj opgave'}</button>${draft ? '<button type="button" data-action="cancel-edit">Annuller</button>' : ''}</form>
      <ul class="parent-list">${state.chores.map(chore => `<li><div><strong>${esc(chore.name)}</strong><small>${money(chore.value)} · ${esc(chore.assignedTo.join(', '))}</small></div><div><button data-action="edit" data-id="${esc(chore.id)}">Rediger</button><button data-action="delete-chore" data-id="${esc(chore.id)}">Slet</button></div></li>`).join('') || '<li>Ingen opgaver endnu.</li>'}</ul></section>`;
  }

  function finish(result) { message = result?.message || ''; render(); if (sync) sync.sync(); }
  content.addEventListener('click', async event => {
    if (disposed) return;
    const button = event.target.closest('button');
    if (!button) return;
    if (parentPrompt) {
      if (button.dataset.action === 'cancel-parent') { parentPrompt = false; pinDraft = ''; message = ''; render(); }
      if (button.dataset.action === 'pin-digit') {
        const digit = button.dataset.digit;
        pinDraft = digit === 'clear' ? '' : digit === 'back' ? pinDraft.slice(0, -1) : (pinDraft + digit).slice(0, 4);
        message = '';
        render();
      }
      return;
    }
    if (button.dataset.role) {
      if (button.dataset.role === 'parent' && !parentAccess.isUnlocked()) { parentPrompt = true; pinDraft = ''; message = ''; render(); return; }
      if (button.dataset.role !== 'parent') parentAccess.lock();
      role = button.dataset.role; tab = 'chores'; page = 0; editing = null; editingBase = null; message = ''; render(); return;
    }
    if (button.dataset.tab) { tab = button.dataset.tab; page = 0; message = ''; render(); return; }
    const { action, id } = button.dataset;
    const period = periods.getActivePeriod();
    if (action === 'prev' || action === 'next') { page += action === 'prev' ? -1 : 1; render(); }
    if (action === 'edit' && role === 'parent') {
      editing = id;
      editingBase = JSON.stringify(storage.loadData().chores.find(chore => chore.id === id) || null);
      render();
    }
    if (action === 'cancel-edit') { editing = null; editingBase = null; render(); }
    if (action === 'complete' && role !== 'parent') finish(chores.completeChore(id, { actorRole: role, periodId: period.id }));
    if (action === 'undo' && role !== 'parent') finish(chores.undoChore(id, { actorRole: role, periodId: period.id }));
    if (action === 'toggle' && role !== 'parent') finish(checklists.toggleComplete(dateString(), id, role));
    if (action === 'delete-item' && role === 'parent' && confirm('Slet punktet fra morgenlisten?')) finish(checklists.removeItem(dateString(), id, { actorRole: role }));
    if (action === 'delete-chore' && role === 'parent' && confirm('Slet opgaven og dens registrerede optjening?')) finish(chores.deleteChore(id, { actorRole: role }));
    if (action === 'close-period' && role === 'parent' && confirm('Er lommepengene udbetalt? En ny periode starter.')) finish(periods.closePeriod(role));
    if (action === 'sync' && sync) { await sync.sync(); render(); }
    if (action === 'logout' && session) { try { await signOutCurrentUser(); await showAuth('Du er logget ud.'); } catch (error) { message = authErrorMessage(error, 'Kunne ikke logge ud.'); render(); } }
  });
  content.addEventListener('submit', event => {
    if (disposed) return;
    event.preventDefault();
    if (event.target.dataset.form === 'parent-pin' && parentPrompt) {
      if (parentAccess.verifyPin(String(new FormData(event.target).get('pin') || ''))) {
        role = 'parent'; parentPrompt = false; pinDraft = ''; tab = 'chores'; page = 0; message = '';
      } else {
        pinDraft = ''; message = 'PIN-koden er forkert.';
      }
      render();
      return;
    }
    if (role !== 'parent') return;
    const form = event.target;
    const data = new FormData(form);
    if (form.dataset.form === 'period') { finish(periods.setPeriodLength(data.get('days'), role)); return; }
    const assignedTo = data.getAll('assignedTo');
    if (!assignedTo.length) { message = 'Vælg mindst ét barn.'; render(); return; }
    if (form.dataset.form === 'chore') {
      if (editing && editingBase !== JSON.stringify(storage.loadData().chores.find(chore => chore.id === editing) || null)) {
        editing = null;
        editingBase = null;
        message = 'Opgaven blev ændret på en anden enhed. Gennemgå den igen, før du gemmer.';
        render();
        return;
      }
      const options = { actorRole: role, name: data.get('name'), value: data.get('value'), maxPerPeriod: data.get('max'), unlimitedDailyCap: data.get('cap'), assignedTo };
      const result = editing ? chores.updateChore(editing, options) : chores.addChore(options.name, options);
      if (result.ok) { editing = null; editingBase = null; }
      finish(result);
    }
    if (form.dataset.form === 'checklist') {
      const date = dateString();
      if (!checklists.getChecklist(date).state.checklist) checklists.createChecklist(date, [], {}, { actorRole: role });
      finish(checklists.addItem(date, { title: data.get('title'), assignedTo }, { actorRole: role }));
    }
  });
  content.addEventListener('input', event => {
    if (parentPrompt && event.target.name === 'pin') pinDraft = event.target.value.replace(/\D/g, '').slice(0, 4);
  });
  const activity = event => {
    if (saver.isActive()) { event.preventDefault(); event.stopPropagation(); }
    saver.reset();
  };
  const events = ['pointerdown', 'keydown', 'touchstart', 'input'];
  events.forEach(name => document.addEventListener(name, activity, true));
  const pointerMove = () => { if (!saver.isActive()) saver.reset(); };
  document.addEventListener('pointermove', pointerMove, true);
  const timer = setInterval(() => {
    if (disposed) return;
    if (sync && navigator.onLine && !document.hidden) sync.sync().then(() => {
      if (disposed) return;
      const editingForm = content.contains(document.activeElement) && document.activeElement.matches('input, textarea, select');
      if (remoteUpdatePending && !saver.isActive() && !editingForm) render();
      else renderSyncStatus();
    });
    if (dateString() !== lastDate) { lastDate = dateString(); render(); }
  }, 15000);
  timer?.unref?.();
  let lastDate = dateString();
  const auth = session ? onAuthStateChange((event, next) => { if (event === 'SIGNED_OUT' || !next?.user?.id) showAuth('Session udløbet. Log ind igen.'); }) : null;
  cleanup = () => {
    clearInterval(timer);
    events.forEach(name => document.removeEventListener(name, activity, true));
    document.removeEventListener('pointermove', pointerMove, true);
    saver.dispose();
    auth?.data?.subscription?.unsubscribe();
  };
  render();
  if (sync) sync.sync();
  } catch (error) {
    console.error('Could not start Opgavehelte:', error);
    if (currentGeneration === generation) {
      await disposeCurrent();
      showWriterError('Kunne ikke starte appen. Lokale data er bevaret. Prøv igen.');
    }
  }
}

registerServiceWorker();
document.addEventListener('DOMContentLoaded', init);
