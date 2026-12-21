import React, { useState, useEffect, useRef } from "react";
import { Camera, X, Trash2, RefreshCw } from "lucide-react";
import { ink, parchment, bronze, brick, FONT_SERIF, FONT_SANS } from "../theme.js";
import { api } from "../api.js";

/** Shrinks a photo in the browser before upload: longest side 1200px,
 *  JPEG. Phone photos are often 3–8 MB, and this brings them down to a
 *  few hundred KB, so uploads are quick and the Drive folder stays small.
 *  If the browser can't decode the file (e.g. HEIC on a non-Apple
 *  browser), the original file is sent as-is. */
async function shrinkImage(file, maxSide = 1200) {
  try {
    const url = URL.createObjectURL(file);
    const img = await new Promise((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = reject;
      i.src = url;
    });
    const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.round(img.naturalWidth * scale);
    const h = Math.round(img.naturalHeight * scale);
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    canvas.getContext("2d").drawImage(img, 0, 0, w, h);
    URL.revokeObjectURL(url);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.85));
    return blob ? { blob, filename: "photo.jpg" } : { blob: file, filename: file.name };
  } catch {
    return { blob: file, filename: file.name };
  }
}

function initials(couple) {
  const first = (name) => (name || "").trim().charAt(0).toUpperCase();
  return `${first(couple.groom)}${first(couple.bride)}`;
}

/**
 * The couple's photo, shown as a round thumbnail in the profile header.
 * - No photo yet: a camera button that opens the file picker.
 * - Has a photo: clicking it opens a larger view with "Change photo" and
 *   a small, understated "Remove".
 */
export default function CouplePhoto({ couple, onCoupleUpdated, size = 56 }) {
  const [src, setSrc] = useState(null);
  const [busy, setBusy] = useState(false);
  const [viewing, setViewing] = useState(false);
  const fileRef = useRef(null);

  // Fetch the image whenever the stored photo changes.
  useEffect(() => {
    let url = null;
    let cancelled = false;
    setSrc(null);
    if (couple.photoFileId) {
      api.couples.photo
        .fetchUrl(couple.id)
        .then((u) => {
          url = u;
          if (!cancelled) setSrc(u);
          else URL.revokeObjectURL(u);
        })
        .catch(() => {});
    }
    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [couple.id, couple.photoFileId]);

  const pickFile = () => fileRef.current?.click();

  const handleFile = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setBusy(true);
    try {
      const { blob, filename } = await shrinkImage(file);
      const updated = await api.couples.photo.upload(couple.id, blob, filename);
      onCoupleUpdated(updated);
      setViewing(false);
    } catch (err) {
      alert(`Couldn't upload the photo: ${err.message}`);
    } finally {
      setBusy(false);
    }
  };

  const handleRemove = async () => {
    if (!confirm("Remove this couple's photo? It will also be deleted from their Drive folder.")) return;
    setBusy(true);
    try {
      const updated = await api.couples.photo.remove(couple.id);
      onCoupleUpdated(updated);
      setViewing(false);
    } catch (err) {
      alert(`Couldn't remove the photo: ${err.message}`);
    } finally {
      setBusy(false);
    }
  };

  const hasPhoto = !!couple.photoFileId;

  return (
    <>
      <input ref={fileRef} type="file" accept="image/*" onChange={handleFile} className="hidden" />

      <button
        onClick={hasPhoto ? () => setViewing(true) : pickFile}
        disabled={busy}
        title={hasPhoto ? "View photo" : "Add a photo of the couple"}
        className="relative rounded-full overflow-hidden flex-shrink-0 flex items-center justify-center group"
        style={{
          width: size,
          height: size,
          background: hasPhoto ? "#E4DDD0" : "#F3EEE4",
          border: hasPhoto ? "none" : "1px dashed #CFC6B6",
        }}
      >
        {hasPhoto && src ? (
          <img src={src} alt={`${couple.groom} & ${couple.bride}`} className="w-full h-full object-cover" />
        ) : hasPhoto ? (
          <span className="text-[15px]" style={{ fontFamily: FONT_SERIF, color: "#8A8378" }}>{initials(couple)}</span>
        ) : (
          <Camera size={Math.round(size * 0.36)} color="#A89F8F" />
        )}
        {busy && (
          <span className="absolute inset-0 flex items-center justify-center text-[10px]" style={{ background: "rgba(255,255,255,0.75)", color: ink, fontFamily: FONT_SANS }}>
            Saving…
          </span>
        )}
      </button>

      {viewing && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          style={{ background: "rgba(43,58,66,0.55)" }}
          onClick={() => !busy && setViewing(false)}
        >
          <div className="w-full max-w-[560px] rounded-xl p-5" style={{ background: parchment }} onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-[18px]" style={{ fontFamily: FONT_SERIF, color: ink }}>
                {couple.groom} &amp; {couple.bride}
              </h3>
              <button onClick={() => setViewing(false)} className="p-2 rounded-full hover:bg-black/5"><X size={18} color={ink} /></button>
            </div>
            <div className="rounded-lg overflow-hidden mb-4 flex items-center justify-center" style={{ background: "#E4DDD0", minHeight: 200 }}>
              {src ? (
                <img src={src} alt={`${couple.groom} & ${couple.bride}`} className="w-full h-auto max-h-[60vh] object-contain" />
              ) : (
                <span className="text-[13px]" style={{ color: "#8A8378", fontFamily: FONT_SANS }}>Loading…</span>
              )}
            </div>
            <div className="flex items-center justify-between">
              <button
                onClick={handleRemove}
                disabled={busy}
                className="flex items-center gap-1 text-[11px] opacity-50 hover:opacity-100"
                style={{ color: brick, fontFamily: FONT_SANS }}
              >
                <Trash2 size={11} />
                Remove photo
              </button>
              <button
                onClick={pickFile}
                disabled={busy}
                className="flex items-center gap-2 px-4 py-2.5 rounded-lg text-white text-[14px]"
                style={{ background: bronze, fontFamily: FONT_SANS }}
              >
                <RefreshCw size={14} />
                {busy ? "Saving…" : "Change photo"}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
