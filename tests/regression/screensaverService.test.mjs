import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createScreensaverService,
  isFirstMonday,
  TOY_DAY_SCENE,
  SCREENSAVER_SCENES,
  SCREENSAVER_ROTATION_MS,
  SCREENSAVER_TIMEOUT_MS
} from '../../src/services/screensaverService.js';

function createFakeScheduler() {
  let nextId = 1;
  const pending = new Map();
  const delays = [];

  return {
    clearTimeout(id) {
      pending.delete(id);
    },
    delays,
    fireNext() {
      const [id, callback] = pending.entries().next().value ?? [];
      if (!id) return false;
      pending.delete(id);
      callback();
      return true;
    },
    pendingCount() {
      return pending.size;
    },
    setTimeout(callback, delay) {
      const id = nextId++;
      pending.set(id, callback);
      delays.push(delay);
      return id;
    }
  };
}

test('screensaver registry starts with the sixty-second quest and contains all adventure scenes', () => {
  assert.deepEqual(SCREENSAVER_SCENES, [
    'eight-bit-hero-quest',
    'tiny-heroes-adventure',
    'kid-heroes-comic',
    'cave-quest',
    'wizard-dragon',
    'slime-forest',
    'monster-friend',
    'dragon-boat',
    'space-rescue'
  ]);
});

test('screensaver waits exactly one minute before activating', () => {
  const scheduler = createFakeScheduler();
  const activations = [];
  const service = createScreensaverService({
    onActivate: scene => activations.push(scene),
    nowProvider: () => new Date(2026, 11, 18),
    setTimeoutFn: scheduler.setTimeout,
    clearTimeoutFn: scheduler.clearTimeout
  });

  service.setEnabled(true);
  assert.equal(scheduler.delays.at(-1), SCREENSAVER_TIMEOUT_MS);
  assert.equal(scheduler.pendingCount(), 1);
  assert.deepEqual(activations, []);

  scheduler.fireNext();
  assert.equal(activations.length, 1);
  assert.equal(activations[0], 'eight-bit-hero-quest');
  assert.equal(service.isActive(), true);
});

test('active screensaver rotates scenes in registry order every 90 seconds', () => {
  const scheduler = createFakeScheduler();
  const activations = [];
  const scenes = ['hero-patrol', 'treasure-hunt'];
  const service = createScreensaverService({
    scenes,
    nowProvider: () => new Date(2026, 11, 18),
    onActivate: scene => activations.push(scene),
    setTimeoutFn: scheduler.setTimeout,
    clearTimeoutFn: scheduler.clearTimeout
  });

  service.setEnabled(true);
  scheduler.fireNext();
  assert.deepEqual(activations, ['hero-patrol']);
  assert.equal(scheduler.delays.at(-1), SCREENSAVER_ROTATION_MS);

  scheduler.fireNext();
  assert.deepEqual(activations, ['hero-patrol', 'treasure-hunt']);
  assert.equal(scheduler.delays.at(-1), SCREENSAVER_ROTATION_MS);

  scheduler.fireNext();
  assert.deepEqual(activations, ['hero-patrol', 'treasure-hunt', 'hero-patrol']);
});

test('activity resets the timer and dismisses an active screensaver', () => {
  const scheduler = createFakeScheduler();
  const events = [];
  const service = createScreensaverService({
    onActivate: scene => events.push(`activate:${scene}`),
    onDismiss: () => events.push('dismiss'),
    nowProvider: () => new Date(2026, 11, 18),
    pickScene: () => 'hero-patrol',
    setTimeoutFn: scheduler.setTimeout,
    clearTimeoutFn: scheduler.clearTimeout
  });

  service.setEnabled(true);
  scheduler.fireNext();
  service.reset();
  assert.deepEqual(events, ['activate:hero-patrol', 'dismiss']);
  assert.equal(service.isActive(), false);
  assert.equal(scheduler.pendingCount(), 1);
  service.reset();
  assert.equal(scheduler.pendingCount(), 1);
});

test('first Monday uses the local calendar and only replaces an idle rotation', () => {
    assert.equal(isFirstMonday(new Date(2026, 5, 1, 23, 59)), true);
    assert.equal(isFirstMonday(new Date(2026, 5, 8)), false);
    assert.equal(isFirstMonday(new Date(2026, 6, 6)), true);
    assert.equal(isFirstMonday(new Date(2026, 6, 7)), false);
    const scheduler = createFakeScheduler();
    const scenes = [];
    let date = new Date(2026, 5, 1);
    const service = createScreensaverService({
      nowProvider: () => date,
      onActivate: scene => scenes.push(scene),
      setTimeoutFn: scheduler.setTimeout,
      clearTimeoutFn: scheduler.clearTimeout
    });
    service.setEnabled(true);
    service.reset();
    assert.deepEqual(scenes, []);
    scheduler.fireNext();
    scheduler.fireNext();
    assert.deepEqual(scenes, [TOY_DAY_SCENE, TOY_DAY_SCENE]);
    date = new Date(2026, 5, 2);
    scheduler.fireNext();
    assert.equal(scenes.at(-1), SCREENSAVER_SCENES[0]);
    service.reset();
    assert.equal(service.isActive(), false);
    service.dispose();
});

test('disabling or disposing clears timers and hides the screensaver', () => {
  const scheduler = createFakeScheduler();
  let dismissCount = 0;
  const service = createScreensaverService({
    onDismiss: () => dismissCount++,
    pickScene: () => 'treasure-hunt',
    setTimeoutFn: scheduler.setTimeout,
    clearTimeoutFn: scheduler.clearTimeout
  });

  service.setEnabled(true);
  scheduler.fireNext();
  service.setEnabled(false);

  assert.equal(service.isEnabled(), false);
  assert.equal(service.isActive(), false);
  assert.equal(scheduler.pendingCount(), 0);
  assert.equal(dismissCount, 1);

  service.setEnabled(true);
  assert.equal(scheduler.pendingCount(), 1);
  service.dispose();
  assert.equal(scheduler.pendingCount(), 0);
  assert.equal(service.isEnabled(), false);
  assert.equal(service.isActive(), false);
});
