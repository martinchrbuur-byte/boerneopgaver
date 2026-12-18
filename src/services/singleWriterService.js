// Hold the browser's origin-scoped lock until the app has stopped all writes.
export async function acquireSingleWriter(storageKey, locks = globalThis.navigator?.locks) {
  if (!locks || typeof locks.request !== 'function') {
    return { acquired: false, reason: 'unsupported' };
  }

  let releaseHold;
  const hold = new Promise(resolve => { releaseHold = resolve; });
  let resolveReady;
  let rejectReady;
  const ready = new Promise((resolve, reject) => {
    resolveReady = resolve;
    rejectReady = reject;
  });
  const completion = Promise.resolve().then(() => locks.request(
    `opgavehelte-single-writer:${storageKey}`,
    { mode: 'exclusive', ifAvailable: true },
    lock => {
      resolveReady(Boolean(lock));
      return lock ? hold : undefined;
    }
  ));
  completion.catch(rejectReady);
  if (!await ready) {
    await completion;
    return { acquired: false, reason: 'occupied' };
  }

  return {
    acquired: true,
    async release() {
      releaseHold();
      await completion;
    }
  };
}
