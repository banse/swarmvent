// A calendar callback can arrive before either host is ready to serve the file.
export function createArtworkStore(resolve, onChange) {
  const entries = new Map();
  function load(entry) {
    entry.controller?.abort();
    const controller = new AbortController();
    entry.controller = controller;
    entry.status = 'loading';
    entry.artwork = null;
    Promise.resolve().then(() => resolve(entry.door, {failedUrls:[...entry.failed], signal:controller.signal})).then(art => {
      if (controller.signal.aborted) return;
      if (!art?.image && !art?.video && !art?.externalLinks?.length) throw Error('No artwork in this delivery.');
      entry.artwork = art;
      entry.status = 'ready';
    }).catch(() => {
      if (!controller.signal.aborted) entry.status = 'error';
    }).finally(() => {
      if (!controller.signal.aborted) onChange();
    });
  }
  return {
    artworkFor(door) {
      if (door.status !== 'delivered') return null;
      const previous = entries.get(door.day);
      if (previous && previous.door.resultUri === door.resultUri && previous.door.requestId === door.requestId &&
          previous.door.resultHash === door.resultHash && previous.door.deliveredAt === door.deliveredAt && previous.door.orderingTx === door.orderingTx &&
          previous.door.ownerMedia?.image === door.ownerMedia?.image &&
          previous.door.ownerMedia?.animation === door.ownerMedia?.animation) return previous.artwork;
      previous?.controller?.abort();
      const entry = {door, failed:new Set(), artwork:null};
      entries.set(door.day,entry);
      load(entry);
      return null;
    },
    status(day) { return entries.get(day)?.status; },
    failed(day, url) {
      const entry = entries.get(day);
      if (!entry || !url || entry.failed.has(url) || ![entry.artwork?.image,entry.artwork?.thumbnail,entry.artwork?.video].includes(url)) return;
      entry.failed.add(url);
      load(entry);
      onChange();
    },
    retry(day) {
      const entry = entries.get(day);
      if (!entry) return;
      entry.failed.clear();
      load(entry);
      onChange();
    },
  };
}
