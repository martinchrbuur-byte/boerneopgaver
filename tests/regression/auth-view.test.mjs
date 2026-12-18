import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { createAuthView, createMainView } from '../../src/ui/mainView.js';

function setupDom() {
  const dom = new JSDOM('<!doctype html><html><body><main id="app"></main></body></html>');
  const { window } = dom;
  const previousWindow = globalThis.window;
  const previousDocument = globalThis.document;

  globalThis.window = window;
  globalThis.document = window.document;

  return {
    dom,
    root: window.document.querySelector('#app'),
    restore() {
      dom.window.close();
      globalThis.window = previousWindow;
      globalThis.document = previousDocument;
    }
  };
}

test('auth view renders welcome landing with signup and login actions', () => {
  const env = setupDom();

  try {
    const refs = createAuthView(env.root, { page: 'welcome' });

    const heading = env.root.querySelector('.section-title');
    assert.ok(heading);
    assert.match(heading.textContent, /Velkommen/i);

    const signupBtn = env.root.querySelector('button[data-auth-nav="signup"]');
    const loginBtn = env.root.querySelector('button[data-auth-nav="login"]');
    assert.ok(signupBtn);
    assert.ok(loginBtn);
    assert.equal(refs.page, 'welcome');
  } finally {
    env.restore();
  }
});

test('auth view renders reset password form', () => {
  const env = setupDom();

  try {
    const refs = createAuthView(env.root, { page: 'reset-password', message: 'Test' });

    assert.ok(refs.resetForm);
    assert.equal(refs.loginForm, null);
    assert.equal(refs.signupForm, null);

    const passwordInput = env.root.querySelector('#reset-password');
    const confirmInput = env.root.querySelector('#reset-password-confirm');
    assert.ok(passwordInput);
    assert.ok(confirmInput);

    const feedback = env.root.querySelector('#auth-feedback');
    assert.match(feedback.textContent, /Test/);
  } finally {
    env.restore();
  }
});

test('main view renders hidden account controls for authenticated mode', () => {
  const env = setupDom();

  try {
    const refs = createMainView(env.root);

    assert.ok(refs.kidDashboard);
    assert.equal(refs.kidDashboard.hidden, true);
    assert.ok(refs.kidProgressTrack);
    assert.ok(refs.kidParentExit);
    assert.ok(refs.accountSection);
    assert.equal(refs.accountSection.hidden, true);
    assert.ok(refs.accountEmail);
    assert.ok(refs.switchAccountButton);
    assert.match(refs.switchAccountButton.textContent, /Skift konto/i);
    assert.ok(refs.logoutButton);
    assert.match(refs.logoutButton.textContent, /Log ud/i);
    assert.ok(refs.pwaInstallSection);
    assert.equal(refs.pwaInstallSection.hidden, true);
    assert.ok(refs.pwaInstallStatus);
    assert.ok(refs.pwaInstallHint);
    assert.ok(refs.pwaInstallButton);
    assert.equal(refs.pwaInstallButton.hidden, true);
  } finally {
    env.restore();
  }
});

test('main view renders the illustrated screensaver scenes and pixel canvases', () => {
  const env = setupDom();

  try {
    const refs = createMainView(env.root);
    const sceneNames = [
      'scene-cave-quest',
      'scene-wizard-dragon',
      'scene-slime-forest',
      'scene-monster-friend',
      'scene-dragon-boat',
      'scene-space-rescue'
    ];

    assert.equal(refs.screensaverOverlay.querySelectorAll('.scene-art').length, 10);
    assert.match(refs.screensaverOverlay.querySelector('.scene-store-legetoejsdag').textContent, /Store Legetøjsdag!!!/);
    sceneNames.forEach(sceneName => {
      assert.ok(refs.screensaverOverlay.querySelector(`.${sceneName}`));
    });
    assert.ok(refs.screensaverOverlay.querySelector('.scene-kid-heroes-comic'));
    assert.ok(refs.screensaverOverlay.querySelector('#kid-heroes-comic-canvas'));
    assert.ok(refs.screensaverOverlay.querySelector('.scene-eight-bit-hero-quest'));
    assert.ok(refs.screensaverOverlay.querySelector('#eight-bit-hero-quest-canvas'));
    assert.ok(refs.screensaverOverlay.querySelector('.scene-tiny-heroes-adventure'));
    assert.ok(refs.screensaverOverlay.querySelector('#tiny-heroes-adventure-canvas'));
    assert.equal(refs.screensaverOverlay.querySelectorAll('.screensaver-pixel-message > span').length, 6);
  } finally {
    env.restore();
  }
});

test('main view stacks recent completions below chores and marks period tab as parent-only', () => {
  const env = setupDom();

  try {
    createMainView(env.root);

    const choreGrid = env.root.querySelector('.chore-content-grid');
    const choreList = env.root.querySelector('#chore-list');
    const kidPagination = env.root.querySelector('#kid-chore-pagination');
    const kidPrevButton = env.root.querySelector('#kid-chore-prev-btn');
    const kidNextButton = env.root.querySelector('#kid-chore-next-btn');
    const kidPageLabel = env.root.querySelector('#kid-chore-page-label');
    const recentCompletions = env.root.querySelector('#recent-completions');
    const periodTab = env.root.querySelector('button[data-tab="periode"]');

    assert.ok(choreGrid);
    assert.ok(choreList);
    assert.ok(kidPagination);
    assert.ok(kidPrevButton);
    assert.ok(kidNextButton);
    assert.ok(kidPageLabel);
    assert.equal(kidPagination.hidden, true);
    assert.ok(recentCompletions);
    assert.ok(periodTab);
    assert.ok(periodTab.classList.contains('tab-parent-only'));
    assert.equal(choreGrid.children.length, 3);
    assert.equal(choreGrid.children[1]?.querySelector('#chore-list'), choreList);
    assert.equal(choreGrid.children[2]?.querySelector('#recent-completions'), recentCompletions);
  } finally {
    env.restore();
  }
});

test('main view renders parent feedback tab, form, and history area', () => {
  const env = setupDom();

  try {
    const refs = createMainView(env.root);

    const feedbackTab = env.root.querySelector('button[data-tab="feedback"]');
    assert.ok(feedbackTab);
    assert.ok(feedbackTab.classList.contains('tab-parent-only'));
    assert.ok(refs.feedbackForm);
    assert.ok(refs.feedbackTitleInput);
    assert.ok(refs.feedbackCategoryInput);
    assert.ok(refs.feedbackMessageInput);
    assert.ok(refs.feedbackHistory);
  } finally {
    env.restore();
  }
});
