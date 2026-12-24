import React, { useState, useRef, useEffect, useCallback } from "react";
import { api } from "../api.js";
import { preparePrint, toPdfBlobUrl } from "../data/booklet.js";
import BookletPreviewModal from "../components/BookletPreviewModal.jsx";

/** Printing for a couple's fillable forms, shared by every screen that has
 *  a Print button so they all behave the same way.
 *
 *  Prints the couple's copy exactly as saved in Drive. 4-page forms (and
 *  longer ones flagged as a booklet in Settings) open the 11x17 preview;
 *  anything else goes straight to the print dialog.
 *
 *  `item` is { type: "template" | "custom", id, title, booklet }.
 *  Render `printPreview` somewhere in the screen that calls this. */
export function usePrintForm(couple) {
  // null | { bookletBytes, originalBytes, incomplete, title }
  const [preview, setPreview] = useState(null);
  const frameRef = useRef(null);

  // The browser's own PDF viewer does the printing, in a hidden iframe.
  // The iframe stays until the next print: removing it on a timer could
  // cancel a print dialog that's still open while someone picks settings.
  const clearFrame = useCallback(() => {
    if (!frameRef.current) return;
    frameRef.current.iframe.remove();
    URL.revokeObjectURL(frameRef.current.url);
    frameRef.current = null;
  }, []);
  useEffect(() => clearFrame, [clearFrame]);

  const printBytes = useCallback((bytes) => {
    clearFrame();
    const url = toPdfBlobUrl(bytes);
    const iframe = document.createElement("iframe");
    Object.assign(iframe.style, { position: "fixed", right: "0", bottom: "0", width: "0", height: "0", border: "0" });
    iframe.onload = () => {
      iframe.contentWindow.focus();
      iframe.contentWindow.print();
    };
    iframe.src = url;
    frameRef.current = { iframe, url };
    document.body.appendChild(iframe);
  }, [clearFrame]);

  /** Fetches the saved form and starts printing it. Throws on failure. */
  const printForm = useCallback(async (item) => {
    const source = item.type === "template" ? api.couples.templateFile : api.couples.customFormFile;
    const originalBytes = await source.fetchBytes(couple.id, item.id);
    const booklet = await preparePrint(originalBytes, item.booklet);
    if (booklet) setPreview({ bookletBytes: booklet.bytes, incomplete: booklet.incomplete, originalBytes, title: item.title });
    else printBytes(originalBytes);
  }, [couple.id, printBytes]);

  const closePreview = useCallback(() => setPreview(null), []);

  const printPreview = preview && (
    <BookletPreviewModal
      title={preview.title}
      fileName={`${preview.title} - ${couple.groom} and ${couple.bride} - 11x17`}
      bookletBytes={preview.bookletBytes}
      incomplete={preview.incomplete}
      onPrintBooklet={() => printBytes(preview.bookletBytes)}
      onPrintNormal={() => printBytes(preview.originalBytes)}
      onClose={closePreview}
    />
  );

  return { printForm, printPreview };
}