import React, { useState, useEffect, useRef } from "react";
import { Download, Printer, X } from "lucide-react";
import * as pdfjsLib from "pdfjs-dist";
import { ink, bronze, brick, FONT_SERIF, FONT_SANS } from "../theme.js";
import { toPdfBlobUrl } from "../data/booklet.js";

/** One side of an 11x17 sheet, drawn from the exact PDF that will print. */
function SheetSide({ doc, sideNumber }) {
  const canvasRef = useRef(null);
  useEffect(() => {
    let task = null;
    let cancelled = false;
    (async () => {
      const page = await doc.getPage(sideNumber);
      if (cancelled || !canvasRef.current) return;
      const viewport = page.getViewport({ scale: 1.5 });
      const canvas = canvasRef.current;
      canvas.width = viewport.width;
      canvas.height = viewport.height;
      task = page.render({ canvasContext: canvas.getContext("2d"), viewport });
      await task.promise;
    })().catch((e) => {
      if (e?.name !== "RenderingCancelledException") console.error(e);
    });
    return () => {
      cancelled = true;
      task?.cancel();
    };
  }, [doc, sideNumber]);

  const sheet = Math.ceil(sideNumber / 2);
  const face = sideNumber % 2 ? "front" : "back";
  return (
    <figure className="m-0">
      <figcaption className="text-[13px] mb-1.5" style={{ color: "#6E675C", fontFamily: FONT_SANS }}>
        {doc.numPages > 2 ? `Sheet ${sheet}, ${face}` : face === "front" ? "Front" : "Back"}
      </figcaption>
      <div className="relative" style={{ aspectRatio: "17 / 11", background: "#FFFFFF", border: "1px solid #E4DDD0" }}>
        <canvas ref={canvasRef} className="block w-full h-full" />
        {/* Fold line: on screen only, never in the printed file. */}
        <div className="absolute top-0 bottom-0 left-1/2" style={{ borderLeft: "1px dashed #B7AF9F" }} />
      </div>
    </figure>
  );
}

export default function BookletPreviewModal({ title, fileName, bookletBytes, incomplete, onPrintBooklet, onPrintNormal, onClose }) {
  const [doc, setDoc] = useState(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    // pdf.js takes ownership of the bytes it's given, so hand it a copy.
    const task = pdfjsLib.getDocument({ data: bookletBytes.slice() });
    let cancelled = false;
    task.promise.then((d) => !cancelled && setDoc(d), () => !cancelled && setError(true));
    return () => {
      cancelled = true;
      task.destroy();
    };
  }, [bookletBytes]);

  useEffect(() => {
    const onKey = (e) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const handleDownload = () => {
    const url = toPdfBlobUrl(bookletBytes);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${fileName.replace(/[\\/:*?"<>|]+/g, " ").trim()}.pdf`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6" style={{ background: "rgba(35,31,26,0.35)" }}>
      <div role="dialog" aria-modal="true" aria-label="Print preview" className="w-full max-w-[860px] max-h-full rounded-xl flex flex-col" style={{ background: "#FAF7F0" }}>
        <div className="flex items-start gap-4 px-5 sm:px-6 pt-5 pb-3 flex-shrink-0">
          <div className="flex-1 min-w-0">
            <h3 className="text-[19px]" style={{ fontFamily: FONT_SERIF, color: ink }}>{title}</h3>
            <p className="text-[13.5px] mt-1 leading-snug" style={{ color: "#6E675C", fontFamily: FONT_SANS }}>
              In the print window, choose 11x17 paper, landscape, 2-sided, flip on short edge. Then fold down the middle.
            </p>
            {incomplete && (
              <p className="text-[13.5px] mt-1.5 leading-snug" style={{ color: brick, fontFamily: FONT_SANS }}>
                Some answers couldn't be placed on this layout. Check it below, or print normal pages instead.
              </p>
            )}
          </div>
          <button onClick={onClose} aria-label="Close" className="p-2 rounded-full hover:bg-black/5 flex-shrink-0"><X size={18} color={ink} /></button>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto px-5 sm:px-6 pb-4 flex flex-col gap-4">
          {error && <p className="text-[14px]" style={{ color: brick, fontFamily: FONT_SANS }}>Couldn't show the preview. You can still print or download.</p>}
          {doc && Array.from({ length: doc.numPages }, (_, i) => <SheetSide key={i} doc={doc} sideNumber={i + 1} />)}
        </div>

        <div className="flex flex-wrap items-center gap-2 px-5 sm:px-6 py-4 border-t flex-shrink-0" style={{ borderColor: "#E4DDD0" }}>
          <button onClick={onPrintNormal} className="py-2 text-[13px] hover:underline mr-auto" style={{ color: "#6E675C", fontFamily: FONT_SANS }}>
            Print normal pages instead
          </button>
          <button onClick={handleDownload} className="flex items-center gap-2 px-4 py-2.5 rounded-lg text-[14px]" style={{ border: "1px solid #E4DDD0", background: "#FFFFFF", color: ink, fontFamily: FONT_SANS }}>
            <Download size={15} /> Download PDF
          </button>
          <button onClick={onPrintBooklet} className="flex items-center gap-2 px-5 py-2.5 rounded-lg text-white text-[14px]" style={{ background: bronze, fontFamily: FONT_SANS }}>
            <Printer size={15} /> Print 11x17
          </button>
        </div>
      </div>
    </div>
  );
}