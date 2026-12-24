import {
  PDFDocument, PDFDict, PDFName, PDFRef, PDFStream,
  PDFTextField, PDFCheckBox, PDFRadioGroup, PDFDropdown, PDFOptionList,
  TextAlignment, Duplex,
} from "pdf-lib";
import * as pdfjsLib from "pdfjs-dist";
import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

/* Turns a saved form into a PDF the parish printer can handle.
 *
 * Every page is drawn as a 300 dpi picture, answers included, and the
 * printed PDF holds only those pictures. That is deliberate: the Sharp
 * MX-6071 stops with "undefined / offending command" when a file or print
 * driver hands it a font whose name has a space in it (Lucida Grande-Bold,
 * for one). With no fonts in the file, there is nothing to trip on.
 *
 * Booklets: pages are placed two at a time on 11x17 landscape sheets in
 * folding order. The count is padded up to a multiple of 4 with blanks:
 *
 *   sheet 1 front : last | 1          sheet 1 back : 2 | second-to-last
 *   sheet 2 front : last-2 | 3        sheet 2 back : 4 | last-3
 *   ...
 *
 * Printed double-sided (short-edge flip), stacked in order, and folded
 * down the middle as one bundle, this reads 1, 2, 3, ... straight through.
 */

const SHEET_W = 17 * 72; // 1224pt — 11x17 landscape
const SHEET_H = 11 * 72; // 792pt
const PRINT_DPI = 300;

/** Which source page (1-based) goes in each half of each sheet side.
 *  0 means "leave this half blank". */
export function bookletPageOrder(pageCount) {
  const total = Math.ceil(pageCount / 4) * 4;
  const sides = [];
  for (let i = 0; i < total / 4; i++) {
    sides.push([total - 2 * i, 2 * i + 1]);     // front of sheet i
    sides.push([2 * i + 2, total - 2 * i - 1]); // back of sheet i
  }
  // Anything past the real page count is a blank half.
  return sides.map(([l, r]) => [l > pageCount ? 0 : l, r > pageCount ? 0 : r]);
}

/** True if the widget has an appearance stream for its current state,
 *  which is what flatten() draws onto the page. */
function hasDrawableAppearance(widget) {
  const { context } = widget.dict;
  const normal = context.lookup(widget.dict.lookup(PDFName.of("AP"), PDFDict)?.get(PDFName.of("N")));
  if (normal instanceof PDFStream) return true;
  if (!(normal instanceof PDFDict)) return false;
  const state = widget.getAppearanceState();
  return !!state && normal.get(state) instanceof PDFRef;
}

/** Removes a field and its widgets. (pdf-lib's own form.removeField()
 *  crashes on widgets that have no appearance yet — i.e. untouched fields.) */
function dropField(doc, form, field) {
  const widgetDicts = new Set(field.acroField.getWidgets().map((w) => w.dict));
  widgetDicts.add(field.acroField.dict);
  for (const page of doc.getPages()) {
    const annots = page.node.Annots();
    if (!annots) continue;
    for (let i = annots.size() - 1; i >= 0; i--) {
      if (widgetDicts.has(annots.lookup(i))) annots.remove(i);
    }
  }
  form.acroForm.removeField(field.acroField);
}

/** Takes the answers out of the form's fields so they can be drawn by us.
 *  Typed answers are returned as `answers`; checked boxes are stamped onto
 *  the page; empty fields are dropped so the form's own lines show through.
 *  `incomplete` is true if a filled field could not be carried over. */
async function extractAnswers(bytes) {
  const doc = await PDFDocument.load(bytes);
  const form = doc.getForm();
  const answers = [];
  let incomplete = false;

  const pageOf = new Map(); // widget dict -> page index
  doc.getPages().forEach((page, index) => {
    const annots = page.node.Annots();
    for (let i = 0; i < (annots?.size() ?? 0); i++) pageOf.set(annots.lookup(i), index);
  });

  for (const field of form.getFields()) {
    let keep = false;
    try {
      const widgets = field.acroField.getWidgets();
      const isText = field instanceof PDFTextField;
      if (isText || field instanceof PDFDropdown || field instanceof PDFOptionList) {
        const text = isText ? field.getText() ?? "" : field.getSelected().join(", ");
        if (text.trim() !== "") {
          const multiline = isText && field.isMultiline();
          const align = isText ? field.getAlignment() : TextAlignment.Left;
          for (const widget of widgets) {
            const page = pageOf.get(widget.dict);
            if (page === undefined) incomplete = true;
            else answers.push({ page, rect: widget.getRectangle(), text, multiline, align });
          }
        }
      } else if (field instanceof PDFCheckBox || field instanceof PDFRadioGroup) {
        // Only checked boxes need drawing; the page already shows empty ones.
        const on = field instanceof PDFCheckBox ? field.isChecked() : !!field.getSelected();
        keep = on && widgets.every(hasDrawableAppearance);
        if (on && !keep) incomplete = true;
      } else {
        // Signatures and the rest: keep only if already drawable.
        keep = widgets.every(hasDrawableAppearance);
      }
    } catch {
      keep = false;
      incomplete = true;
    }
    if (!keep) dropField(doc, form, field);
  }

  form.flatten({ updateFieldAppearances: false });
  return { bytes: await doc.save({ updateFieldAppearances: false }), answers, incomplete };
}

// Same sizes Chrome's own PDF viewer uses: the biggest that fits the box.
const FONT_STEPS = [12, 11, 10, 9, 8, 7, 6, 5, 4];
const FONT_FAMILY = "Helvetica, Arial, 'Liberation Sans', sans-serif";
const LINE_HEIGHT = 1.15;
const INSET = 2; // points kept clear on each side of a box

/** Splits `text` into lines no wider than `maxWidth`. */
function wrapText(text, measure, maxWidth) {
  const lines = [];
  for (const paragraph of text.split(/\r\n|\r|\n/)) {
    let line = "";
    for (const word of paragraph.split(/\s+/).filter(Boolean)) {
      const joined = line ? `${line} ${word}` : word;
      if (measure(joined) <= maxWidth) { line = joined; continue; }
      if (line) lines.push(line);
      line = "";
      // Usually the word now fits on its own line. If it's wider than the
      // whole box, break it wherever it runs out of room.
      for (const ch of word) {
        if (line && measure(line + ch) > maxWidth) { lines.push(line); line = ""; }
        line += ch;
      }
    }
    lines.push(line);
  }
  return lines;
}

/** Draws one typed answer inside its box, shrinking it to fit. */
function drawAnswer(ctx, viewport, { rect, text, multiline, align }) {
  const [x1, y1] = viewport.convertToViewportPoint(rect.x, rect.y);
  const [x2, y2] = viewport.convertToViewportPoint(rect.x + rect.width, rect.y + rect.height);
  const { scale } = viewport;
  const left = Math.min(x1, x2) + INSET * scale;
  const top = Math.min(y1, y2);
  const width = Math.max(Math.abs(x2 - x1) - 2 * INSET * scale, 1);
  const height = Math.abs(y2 - y1);
  const measure = (s) => ctx.measureText(s).width;
  const oneLine = text.replace(/\s*[\r\n]+\s*/g, " ");

  ctx.save();
  ctx.fillStyle = "#000000";
  ctx.textBaseline = "alphabetic";
  let lines;
  let size;
  for (const step of FONT_STEPS) {
    size = step * scale;
    ctx.font = `${size}px ${FONT_FAMILY}`;
    lines = multiline ? wrapText(text, measure, width) : [oneLine];
    const fits = multiline
      ? lines.length * size * LINE_HEIGHT <= height - INSET * scale
      : size * 0.95 <= height && measure(oneLine) <= width;
    if (fits) break;
  }

  // Multi-line answers start at the top; single lines sit mid-height.
  let y = multiline ? top + INSET * scale / 2 + size * 0.9 : top + height / 2 + size * 0.35;
  for (const line of lines) {
    const spare = width - measure(line);
    const shift = align === TextAlignment.Center ? spare / 2 : align === TextAlignment.Right ? spare : 0;
    // maxWidth squeezes a line that is still too long at the smallest size.
    ctx.fillText(line, left + Math.max(shift, 0), y, width);
    y += size * LINE_HEIGHT;
  }
  ctx.restore();
}

/** Draws each page, answers included, as a JPEG. Returns
 *  { pages: [{ jpeg, width, height }], incomplete }, sizes in points. */
async function renderPages(savedBytes) {
  let form;
  try {
    form = await extractAnswers(savedBytes);
  } catch (e) {
    // Too unusual to take apart: let pdf.js draw it as best it can, and
    // flag it so the preview asks someone to check.
    console.warn("Print: could not read the form fields.", e);
    form = { bytes: savedBytes, answers: [], incomplete: true };
  }

  // pdf.js takes ownership of the bytes it's given, so hand it a copy.
  const task = pdfjsLib.getDocument({ data: new Uint8Array(form.bytes).slice() });
  try {
    const doc = await task.promise;
    const pages = [];
    // One at a time: a letter page at 300 dpi is about 34 MB while drawing.
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const { width, height } = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: PRINT_DPI / 72 });
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(viewport.width);
      canvas.height = Math.round(viewport.height);
      const ctx = canvas.getContext("2d");
      await page.render({
        canvasContext: ctx,
        viewport,
        intent: "print",
        background: "#FFFFFF",
        annotationMode: pdfjsLib.AnnotationMode.ENABLE,
      }).promise;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      for (const answer of form.answers) {
        if (answer.page === n - 1) drawAnswer(ctx, viewport, answer);
      }
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.92));
      // Frees the memory right away; Safari otherwise holds on to it.
      canvas.width = 0;
      canvas.height = 0;
      if (!blob) throw new Error(`Page ${n} could not be drawn.`);
      pages.push({ jpeg: new Uint8Array(await blob.arrayBuffer()), width, height });
    }
    return { pages, incomplete: form.incomplete };
  } finally {
    task.destroy();
  }
}

/** One picture per page, original page sizes and order. */
async function buildNormalPdf(pages) {
  const out = await PDFDocument.create();
  for (const { jpeg, width, height } of pages) {
    out.addPage([width, height]).drawImage(await out.embedJpg(jpeg), { x: 0, y: 0, width, height });
  }
  return out.save();
}

/** Two pages per 11x17 side, in folding order. */
async function buildBookletPdf(pages) {
  const out = await PDFDocument.create();
  const half = SHEET_W / 2;
  for (const sides of bookletPageOrder(pages.length)) {
    const sheet = out.addPage([SHEET_W, SHEET_H]);
    for (const [slot, num] of sides.entries()) {
      if (!num) continue; // blank half
      const { jpeg, width, height } = pages[num - 1];
      // Fit the page into its half, keeping its shape, and center it.
      const scale = Math.min(half / width, SHEET_H / height);
      sheet.drawImage(await out.embedJpg(jpeg), {
        x: slot * half + (half - width * scale) / 2,
        y: (SHEET_H - height * scale) / 2,
        width: width * scale,
        height: height * scale,
      });
    }
  }
  // Ask for 2-sided, short-edge flip. PDF viewers that honor this preset
  // the print dialog; the rest ignore it.
  out.catalog.getOrCreateViewerPreferences().setDuplex(Duplex.DuplexFlipShortEdge);
  return out.save();
}

/** Saved form -> { normalBytes, bookletBytes, incomplete }. `bookletBytes`
 *  is null unless the form is 4 pages, or is flagged as a booklet in
 *  Settings. `incomplete` means some answers may be missing. */
export async function preparePrint(bytes, flagged = false) {
  const { pages, incomplete } = await renderPages(bytes);
  const isBooklet = pages.length === 4 || (flagged && pages.length > 1);
  return {
    incomplete,
    normalBytes: await buildNormalPdf(pages),
    bookletBytes: isBooklet ? await buildBookletPdf(pages) : null,
  };
}

/** PDF bytes -> blob URL for printing or downloading. */
export function toPdfBlobUrl(bytes) {
  return URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
}