import { useState, useEffect } from "react";
import { api } from "../api.js";

/**
 * Couple photos, shared across screens. Each photo is fetched once per
 * visit and kept by its Drive file id, so the home screen and the
 * profile don't download the same photo twice. A replaced photo gets a
 * new file id, so a stale image is never shown.
 */
const cache = new Map(); // photoFileId -> Promise<objectUrl>

export function loadPhoto(photoFileId) {
  if (!photoFileId) return Promise.resolve(null);
  if (!cache.has(photoFileId)) {
    const p = api.couples.photo.fetchUrl(photoFileId).catch((e) => {
      cache.delete(photoFileId); // let a later attempt retry
      throw e;
    });
    cache.set(photoFileId, p);
  }
  return cache.get(photoFileId);
}

/** Returns an image URL for this photo id, or null while loading / if none.
 *  Pass `enabled: false` to hold off (e.g. until a card scrolls into view). */
export function useCouplePhoto(photoFileId, enabled = true) {
  const [src, setSrc] = useState(null);
  useEffect(() => {
    let cancelled = false;
    setSrc(null);
    if (photoFileId && enabled) {
      loadPhoto(photoFileId)
        .then((url) => { if (!cancelled) setSrc(url); })
        .catch(() => {});
    }
    return () => { cancelled = true; };
  }, [photoFileId, enabled]);
  return src;
}
