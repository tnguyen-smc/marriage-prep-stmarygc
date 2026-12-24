import React, { useState, useEffect, useRef, useCallback } from "react";
import { Calendar, ChevronLeft, Check, ChevronRight as ChevronRightIcon, Printer } from "lucide-react";
import * as pdfjsLib from "pdfjs-dist";
import { AnnotationLayer } from "pdfjs-dist";
import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import "pdfjs-dist/web/pdf_viewer.css";
import { ink, sage, bronze, brick, FONT_SERIF, FONT_SANS } from "../theme.js";
import { formatDate } from "../data/helpers.js";
import { api } from "../api.js";
import { imposeAsHalfFoldBooklet, toPdfBlobUrl } from "../data/booklet.js";
import BookletPreviewModal from "./BookletPreviewModal.jsx";

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

/**
 * Renders one page of the loaded document into a canvas, with a real,
 * interactive form layer (actual <input>/<select> elements, positioned
 * exactly over their fields) laid on top via PDF.js's own AnnotationLayer
 * — the same rendering PDF.js uses in its reference viewer, and closely
 * related to what Chrome/Firefox use for their built-in PDF viewers.
 * Typing into these fields writes directly into `pdfDoc.annotationStorage`,
 * which is what makes Save (pdfDoc.saveDocument()) able to pick up every
 * edit with no separate state-tracking of our own.
 */
function PdfPage({ pdfDoc, pageNumber, containerWidth }) {
  const canvasRef = useRef(null);
  const layerRef = useRef(null);
  const pageDivRef = useRef(null);
  const renderTaskRef = useRef(null);

  useEffect(() => {
    let cancelled = false;

    (async () => {
      const page = await pdfDoc.getPage(pageNumber);
      if (cancelled) return;

      const nativeViewport = page.getViewport({ scale: 1 });
      const scale = containerWidth ? containerWidth / nativeViewport.width : 1;
      const viewport = page.getViewport({ scale });

      const canvas = canvasRef.current;
      const layerDiv = layerRef.current;
      const pageDiv = pageDivRef.current;
      if (!canvas || !layerDiv || !pageDiv) return;

      // PDF.js's own CSS (pdf_viewer.css) only defines --scale-factor,
      // --total-scale-factor, and --scale-round-x/y on elements matching
      // the selector ".pdfViewer .page" — outside its full reference
      // viewer, nothing sets those, so every calc()/round() expression
      // that depends on them (which is most of the annotation layer's
      // sizing and positioning) resolves to nothing. Matching that exact
      // class structure and setting --scale-factor ourselves is what
      // makes the annotation layer position correctly at all.
      pageDiv.style.setProperty("--scale-factor", String(scale));

      canvas.width = viewport.width;
      canvas.height = viewport.height;
      canvas.style.width = `${viewport.width}px`;
      canvas.style.height = `${viewport.height}px`;

      if (renderTaskRef.current) renderTaskRef.current.cancel();
      const renderTask = page.render({
        canvasContext: canvas.getContext("2d"),
        viewport,
        // Without this, page.render() defaults to AnnotationMode.ENABLE,
        // which bakes every filled field's appearance directly into the
        // canvas. Since we ALSO draw a live interactive AnnotationLayer
        // on top for those same fields, re-opening an already-filled PDF
        // showed the same typed text twice, slightly offset — the
        // "ghosting" artifact. ENABLE_FORMS is what PDF.js's own
        // reference viewer uses specifically when an interactive
        // AnnotationLayer is also present: it renders everything else
        // normally but leaves form widgets to the interactive layer.
        annotationMode: pdfjsLib.AnnotationMode.ENABLE_FORMS,
      });
      renderTaskRef.current = renderTask;
      try {
        await renderTask.promise;
      } catch (e) {
        if (e?.name === "RenderingCancelledException") return;
        throw e;
      }
      if (cancelled) return;

      layerDiv.innerHTML = "";

      const annotations = await page.getAnnotations({ intent: "display" });
      if (cancelled) return;

      const annotationLayer = new AnnotationLayer({
        div: layerDiv,
        page,
        viewport: viewport.clone({ dontFlip: true }),
        annotationStorage: pdfDoc.annotationStorage,
      });
      await annotationLayer.render({ annotations, renderForms: true });
    })();

    return () => {
      cancelled = true;
      if (renderTaskRef.current) renderTaskRef.current.cancel();
    };
  }, [pdfDoc, pageNumber, containerWidth]);

  return (
    <div className="pdfViewer mx-auto" style={{ width: "fit-content" }}>
      <div ref={pageDivRef} className="page relative shadow-sm bg-white" style={{ width: "fit-content" }}>
        <canvas ref={canvasRef} className="block" />
        <div ref={layerRef} className="annotationLayer absolute top-0 left-0" />
      </div>
    </div>
  );
}

function PageNav({ pageNumber, numPages, onPrev, onNext }) {
  if (numPages <= 1) return null;
  return (
    <div className="flex items-center justify-center gap-3 py-2">
      <button onClick={onPrev} disabled={pageNumber <= 1} className="p-2 rounded-lg hover:bg-black/5 disabled:opacity-30">
        <ChevronLeft size={16} color={ink} />
      </button>
      <span className="text-[13px] whitespace-nowrap" style={{ color: "#8A8378", fontFamily: FONT_SANS }}>Page {pageNumber} of {numPages}</span>
      <button onClick={onNext} disabled={pageNumber >= numPages} className="p-2 rounded-lg hover:bg-black/5 disabled:opacity-30">
        <ChevronRightIcon size={16} color={ink} />
      </button>
    </div>
  );
}

export default function FormFillingScreen({ couple, templates, onBack }) {
  // Two kinds of fillable items for a couple: templates assigned from
  // Settings, and forms imported directly from a couple's own pre-existing
  // Drive folder (see Settings → "Import an existing couple"). Both show
  // up in the same sidebar and work the same way once selected — the
  // only difference is which API endpoint fetches/saves their bytes.
  const items = [
    ...templates.filter((t) => couple.templateIds.includes(t.id)).map((t) => ({ type: "template", id: t.id, title: t.title, booklet: !!t.booklet })),
    // Imported forms have no Settings row of their own, so they print
    // normally unless someone adds the same flag to them server-side.
    ...couple.customForms.map((f) => ({ type: "custom", id: f.id, title: f.title, booklet: !!f.booklet })),
  ];

  const [activeKey, setActiveKey] = useState(items[0] ? `${items[0].type}:${items[0].id}` : null);
  const [pdfDoc, setPdfDoc] = useState(null);
  const [pageNumber, setPageNumber] = useState(1);
  const [loadStatus, setLoadStatus] = useState("idle"); // idle | loading | ready | error
  const [saveStatus, setSaveStatus] = useState("idle"); // idle | saving | saved | error
  const [printStatus, setPrintStatus] = useState("idle"); // idle | preparing | error
  const [errorMessage, setErrorMessage] = useState(null);
  // The 11x17 layout waiting to be printed:
  // null | { bookletBytes, originalBytes, incomplete, title }
  const [bookletPreview, setBookletPreview] = useState(null);
  const printFrameRef = useRef(null);
  // Keys ("type:id") of every form with unsaved edits — not just the one
  // on screen. Forms stay loaded in docCacheRef when you switch away, so
  // their edits are still sitting in memory unsaved; tracking a single
  // boolean for the active form only would let Back walk off and drop
  // them silently.
  const [dirtyKeys, setDirtyKeys] = useState(() => new Set());
  // Shown when Back is pressed with unsaved edits: null | "prompt" | "saving"
  const [exitPrompt, setExitPrompt] = useState(null);
  const [containerWidth, setContainerWidth] = useState(0);
  const containerRef = useRef(null);
  // Caches the loaded PDFDocumentProxy per (coupleId, item) for this
  // screen's lifetime, so switching between forms and back doesn't
  // re-download and re-parse a file we already have.
  const docCacheRef = useRef(new Map());

  const activeItem = items.find((it) => `${it.type}:${it.id}` === activeKey) || null;
  const dirty = activeKey ? dirtyKeys.has(activeKey) : false;

  const markDirty = useCallback((key) => {
    setDirtyKeys((prev) => (prev.has(key) ? prev : new Set(prev).add(key)));
  }, []);
  const markClean = useCallback((key) => {
    setDirtyKeys((prev) => {
      if (!prev.has(key)) return prev;
      const next = new Set(prev);
      next.delete(key);
      return next;
    });
  }, []);

  const cacheKeyFor = useCallback((item) => `${couple.id}:${item.type}:${item.id}`, [couple.id]);

  // PDF.js writes every field edit into the document's annotationStorage,
  // and calls onSetModified the first time that storage goes from clean
  // to dirty. Hooking it is what lets us know there are unsaved changes
  // without tracking each field ourselves — the same storage handleSave
  // already reads from. The hook is left in place when you switch forms
  // (no teardown) so a cached document keeps reporting its own edits.
  useEffect(() => {
    if (!pdfDoc || !activeKey) return;
    const key = activeKey;
    pdfDoc.annotationStorage.onSetModified = () => markDirty(key);
  }, [pdfDoc, activeKey, markDirty]);

  useEffect(() => {
    if (activeKey && !items.some((it) => `${it.type}:${it.id}` === activeKey)) {
      setActiveKey(items[0] ? `${items[0].type}:${items[0].id}` : null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [couple.templateIds.join(","), couple.customForms.map((f) => f.id).join(",")]);

  // Measure available width so pages render at a sensible size and stay
  // responsive across iPad/desktop.
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width;
      if (width) setContainerWidth(Math.min(width - 32, 900));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    setPageNumber(1);
    // Deliberately does NOT clear dirty state: switching forms doesn't
    // save anything, so the form you're leaving still has unsaved edits.
    setSaveStatus("idle");
    setErrorMessage(null);
    if (!activeItem) {
      setPdfDoc(null);
      setLoadStatus("idle");
      return;
    }

    const cacheKey = `${couple.id}:${activeItem.type}:${activeItem.id}`;
    const cached = docCacheRef.current.get(cacheKey);
    if (cached) {
      setPdfDoc(cached);
      setLoadStatus("ready");
      return;
    }

    let cancelled = false;
    setPdfDoc(null);
    setLoadStatus("loading");
    (async () => {
      try {
        // Always the couple's own copy (in their Drive subfolder) — never
        // a shared template master. For a "custom" item there's no
        // master at all; it's the couple's own imported file directly.
        const fetchBytes = activeItem.type === "template" ? api.couples.templateFile.fetchBytes : api.couples.customFormFile.fetchBytes;
        const buf = await fetchBytes(couple.id, activeItem.id);
        if (cancelled) return;
        const doc = await pdfjsLib.getDocument({ data: new Uint8Array(buf) }).promise;
        if (cancelled) return;
        docCacheRef.current.set(cacheKey, doc);
        setPdfDoc(doc);
        setLoadStatus("ready");
      } catch (e) {
        if (!cancelled) {
          setErrorMessage(e.message);
          setLoadStatus("error");
        }
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [couple.id, activeKey]);

  // Writes one form's in-memory edits to Drive. Works for any loaded
  // form, not just the visible one, so Back can flush several at once.
  // Returns true only if the write actually succeeded.
  const saveItem = useCallback(async (item) => {
    const key = `${item.type}:${item.id}`;
    const doc = docCacheRef.current.get(cacheKeyFor(item));
    if (!doc) return true; // never loaded — nothing to lose
    const bytes = await doc.saveDocument();
    const save = item.type === "template" ? api.couples.templateFile.save : api.couples.customFormFile.save;
    await save(couple.id, item.id, bytes);
    markClean(key);
    // saveDocument() resets the storage's own modified flag, so re-arm
    // the hook for the next round of edits on this document.
    doc.annotationStorage.onSetModified = () => markDirty(key);
    return true;
  }, [couple.id, cacheKeyFor, markClean, markDirty]);

  // The header's Save button — the visible form only.
  const handleSave = useCallback(async () => {
    if (!pdfDoc || !activeItem) return false;
    setSaveStatus("saving");
    setErrorMessage(null);
    try {
      await saveItem(activeItem);
      setSaveStatus("saved");
      return true;
    } catch (e) {
      setErrorMessage(e.message);
      setSaveStatus("error");
      return false;
    }
  }, [pdfDoc, activeItem, saveItem]);

  // Every form with unsaved edits, visible or not.
  const dirtyItems = items.filter((it) => dirtyKeys.has(`${it.type}:${it.id}`));

  // Back: leave immediately if nothing anywhere is unsaved, otherwise ask.
  const handleBack = useCallback(() => {
    if (dirtyItems.length > 0) setExitPrompt("prompt");
    else onBack();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dirtyItems.length, onBack]);

  const handleExitSave = useCallback(async () => {
    setExitPrompt("saving");
    setErrorMessage(null);
    try {
      // Sequential rather than parallel: each write goes to the same
      // couple's Drive folder, and a clear "this one failed" beats a
      // partial batch nobody can reason about.
      for (const item of dirtyItems) await saveItem(item);
      setSaveStatus("saved");
      // Brief beat so the confirmation is actually seen before the
      // screen changes.
      setTimeout(onBack, 700);
    } catch (e) {
      setErrorMessage(e.message);
      setSaveStatus("error");
      setExitPrompt("prompt"); // error shows in the dialog; nothing is lost
    }
  }, [dirtyItems, saveItem, onBack]);

  // Hands a PDF to the browser's own native PDF viewer (via a hidden
  // iframe), which has real print support built in. The iframe stays
  // until the next print: removing it on a timer could cancel a print
  // dialog that's still open while someone picks paper settings.
  const clearPrintFrame = useCallback(() => {
    if (!printFrameRef.current) return;
    printFrameRef.current.iframe.remove();
    URL.revokeObjectURL(printFrameRef.current.url);
    printFrameRef.current = null;
  }, []);
  useEffect(() => clearPrintFrame, [clearPrintFrame]);

  const printBytes = useCallback((bytes) => {
    clearPrintFrame();
    const url = toPdfBlobUrl(bytes);
    const iframe = document.createElement("iframe");
    Object.assign(iframe.style, { position: "fixed", right: "0", bottom: "0", width: "0", height: "0", border: "0" });
    iframe.onload = () => {
      iframe.contentWindow.focus();
      iframe.contentWindow.print();
    };
    iframe.src = url;
    printFrameRef.current = { iframe, url };
    document.body.appendChild(iframe);
  }, [clearPrintFrame]);

  // Prints exactly what's saved in Drive right now — not whatever's
  // sitting unsaved in the in-page editor — by fetching the couple's
  // copy fresh. 4-page forms (and any form flagged as a booklet in
  // Settings) open an 11x17 preview first; the rest go straight to the
  // print dialog. This deliberately bypasses our own canvas+AnnotationLayer renderer, so
  // there's no risk of the same ghosting/overlap issue showing up on a
  // printed page.
  const handlePrint = useCallback(async () => {
    if (!activeItem) return;
    setPrintStatus("preparing");
    setErrorMessage(null);
    try {
      // Print always reflects what's in Drive, so save first when there
      // are unsaved edits — otherwise the printout would silently be the
      // older copy. A failed save aborts the print rather than handing
      // over a stale file.
      if (dirty) {
        const ok = await handleSave();
        if (!ok) {
          setPrintStatus("idle");
          return;
        }
      }
      const fetchBytes = activeItem.type === "template" ? api.couples.templateFile.fetchBytes : api.couples.customFormFile.fetchBytes;
      const buf = await fetchBytes(couple.id, activeItem.id);
      if (pdfDoc?.numPages === 4 || (activeItem.booklet && pdfDoc?.numPages > 1)) {
        const { bytes, incomplete } = await imposeAsHalfFoldBooklet(buf);
        setBookletPreview({ bookletBytes: bytes, originalBytes: buf, incomplete, title: activeItem.title });
      } else {
        printBytes(buf);
      }
      setPrintStatus("idle");
    } catch (e) {
      setErrorMessage(e.message);
      setPrintStatus("error");
    }
  }, [couple.id, activeItem, pdfDoc, dirty, handleSave, printBytes]);

  const numPages = pdfDoc?.numPages || 0;
  const goPrev = () => setPageNumber((p) => Math.max(1, p - 1));
  const goNext = () => setPageNumber((p) => Math.min(numPages, p + 1));

  return (
    <div className="h-screen flex flex-col" style={{ background: "#FAF7F0" }}>
      {bookletPreview && (
        <BookletPreviewModal
          {...bookletPreview}
          fileName={`${bookletPreview.title} - ${couple.groom} and ${couple.bride} - 11x17`}
          onPrintBooklet={() => printBytes(bookletPreview.bookletBytes)}
          onPrintNormal={() => printBytes(bookletPreview.originalBytes)}
          onClose={() => setBookletPreview(null)}
        />
      )}
      {exitPrompt && (
        <div className="fixed inset-0 z-50 flex items-center justify-center px-5" style={{ background: "rgba(35,31,26,0.35)" }}>
          <div className="w-full max-w-[400px] rounded-xl p-6" style={{ background: "#FFFFFF" }}>
            <h3 className="text-[19px]" style={{ fontFamily: FONT_SERIF, color: ink }}>Unsaved changes</h3>
            <p className="text-[13.5px] mt-2 leading-snug" style={{ color: "#6E675C", fontFamily: FONT_SANS }}>
              {dirtyItems.length === 1
                ? `"${dirtyItems[0].title}" has edits that haven't been saved to Drive yet.`
                : `${dirtyItems.length} forms have edits that haven't been saved to Drive yet:`}
            </p>
            {dirtyItems.length > 1 && (
              <ul className="mt-1.5 ml-4 list-disc text-[13px]" style={{ color: "#6E675C", fontFamily: FONT_SANS }}>
                {dirtyItems.map((it) => <li key={`${it.type}:${it.id}`}>{it.title}</li>)}
              </ul>
            )}
            {saveStatus === "error" && (
              <p className="text-[13px] mt-2" style={{ color: brick, fontFamily: FONT_SANS }}>{errorMessage}</p>
            )}
            <div className="flex items-center gap-2 mt-5">
              <button
                onClick={handleExitSave}
                disabled={exitPrompt === "saving"}
                className="flex-1 px-4 py-2.5 rounded-lg text-white text-[14px]"
                style={{ background: bronze, fontFamily: FONT_SANS }}
              >
                {exitPrompt === "saving"
                  ? (saveStatus === "saved" ? "Saved to Drive" : "Saving…")
                  : dirtyItems.length > 1 ? "Save all changes" : "Save changes"}
              </button>
              <button
                onClick={onBack}
                disabled={exitPrompt === "saving"}
                className="flex-1 px-4 py-2.5 rounded-lg text-[14px]"
                style={{ border: "1px solid #E4DDD0", color: ink, fontFamily: FONT_SANS }}
              >
                Discard
              </button>
            </div>
            <button
              onClick={() => setExitPrompt(null)}
              disabled={exitPrompt === "saving"}
              className="w-full mt-2 py-2 text-[13px]"
              style={{ color: "#8A8378", fontFamily: FONT_SANS }}
            >
              Keep editing
            </button>
          </div>
        </div>
      )}
      <div className="flex items-center gap-4 px-4 sm:px-6 py-4 border-b flex-shrink-0" style={{ borderColor: "#E4DDD0", background: "#FFFFFF" }}>
        <button onClick={handleBack} className="p-2 rounded-full hover:bg-black/5 flex-shrink-0"><ChevronLeft size={20} color={ink} /></button>
        <div className="min-w-0 flex-1">
          <div className="text-[19px] leading-tight truncate" style={{ fontFamily: FONT_SERIF, color: ink }}>{couple.groom} &amp; {couple.bride}</div>
          <div className="text-[13px] mt-0.5 flex items-center gap-1.5" style={{ color: "#8A8378", fontFamily: FONT_SANS }}>
            <Calendar size={13} /> {formatDate(couple.weddingDate)}
          </div>
        </div>
        {loadStatus === "ready" && (
          <div className="flex items-center gap-3 flex-shrink-0">
            {saveStatus === "saved" && (
              <span className="hidden sm:flex items-center gap-1.5 text-[13px]" style={{ color: sage, fontFamily: FONT_SANS }}>
                <Check size={14} /> Saved to Drive
              </span>
            )}
            {printStatus === "error" && (
              <span className="text-[13px]" style={{ color: brick, fontFamily: FONT_SANS }}>Couldn't prepare the printout: {errorMessage}</span>
            )}
            {saveStatus === "error" && (
              <span className="hidden sm:inline text-[13px]" style={{ color: brick, fontFamily: FONT_SANS }}>{errorMessage}</span>
            )}
            <button
              onClick={handlePrint}
              disabled={printStatus === "preparing"}
              className="flex items-center gap-2 px-4 py-2.5 rounded-lg text-[14px] flex-shrink-0"
              style={{ border: "1px solid #E4DDD0", color: ink, fontFamily: FONT_SANS }}
            >
              <Printer size={15} />
              {printStatus === "preparing" ? "Preparing…" : "Print"}
            </button>
            <button
              onClick={handleSave}
              disabled={saveStatus === "saving"}
              className="px-5 py-2.5 rounded-lg text-white text-[14px] flex-shrink-0"
              style={{ background: bronze, fontFamily: FONT_SANS }}
            >
              {saveStatus === "saving" ? "Saving…" : "Save to Drive"}
            </button>
          </div>
        )}
      </div>

      <div className="flex flex-1 min-h-0 flex-col md:flex-row">
        <div className="flex md:flex-col flex-shrink-0 border-b md:border-b-0 md:border-r overflow-x-auto md:overflow-y-auto md:w-[260px]" style={{ borderColor: "#E4DDD0" }}>
          <div className="hidden md:block px-5 pt-5 pb-2 text-[11px] tracking-wide" style={{ color: "#8A8378", fontFamily: FONT_SANS }}>ASSIGNED FORMS</div>
          {items.length === 0 && (
            <div className="px-5 py-4 text-[13px]" style={{ color: "#8A8378", fontFamily: FONT_SANS }}>
              No forms assigned yet. Assign one from this couple's profile.
            </div>
          )}
          {items.map((it) => {
            const key = `${it.type}:${it.id}`;
            return (
              <button
                key={key}
                onClick={() => setActiveKey(key)}
                className="w-full text-left px-5 py-3.5 border-l-2 flex-shrink-0"
                style={{ borderColor: activeKey === key ? bronze : "transparent", background: activeKey === key ? "#FFFFFF" : "transparent" }}
              >
                <span className="flex items-center gap-2">
                  <span className="text-[14.5px]" style={{ fontFamily: FONT_SANS, color: activeKey === key ? ink : "#6E675C" }}>{it.title}</span>
                  {dirtyKeys.has(key) && (
                    // Unsaved-edits marker, so a form you've switched
                    // away from doesn't quietly look finished.
                    <span title="Unsaved changes" className="w-1.5 h-1.5 rounded-full flex-shrink-0" style={{ background: bronze }} />
                  )}
                </span>
              </button>
            );
          })}
        </div>

        <div ref={containerRef} className="flex-1 flex flex-col min-h-0 overflow-y-auto">
          {activeItem && (
            <div className="px-5 sm:px-8 pt-6 pb-1 flex-shrink-0">
              <h2 className="text-[22px]" style={{ fontFamily: FONT_SERIF, color: ink }}>{activeItem.title}</h2>
              <p className="text-[13px] mt-1.5" style={{ color: "#8A8378", fontFamily: FONT_SANS }}>
                Tap into any field below to fill it out, then hit Save to Drive when done — no download needed.
              </p>
              <PageNav pageNumber={pageNumber} numPages={numPages} onPrev={goPrev} onNext={goNext} />
            </div>
          )}

          <div className="flex-1 px-4 sm:px-8 pb-4">
            {loadStatus === "loading" && (
              <div className="text-[14px] py-6" style={{ color: "#8A8378", fontFamily: FONT_SANS }}>Loading this couple's copy…</div>
            )}
            {loadStatus === "error" && (
              <div className="text-[14px] py-6" style={{ color: brick, fontFamily: FONT_SANS }}>{errorMessage || "Couldn't load this couple's copy."}</div>
            )}
            {loadStatus === "idle" && !activeItem && (
              <div className="text-[14px] py-6" style={{ color: "#8A8378", fontFamily: FONT_SANS }}>Choose a form on the left to get started.</div>
            )}
            {loadStatus === "ready" && pdfDoc && containerWidth > 0 && (
              <PdfPage pdfDoc={pdfDoc} pageNumber={pageNumber} containerWidth={containerWidth} />
            )}
          </div>

          {loadStatus === "ready" && (
            <div className="flex-shrink-0 pb-6">
              <PageNav pageNumber={pageNumber} numPages={numPages} onPrev={goPrev} onNext={goNext} />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}