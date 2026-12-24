import {
  PDFDocument,
  PDFDict,
  PDFName,
  PDFRef,
  PDFStream,
  PDFTextField,
  PDFCheckBox,
  PDFRadioGroup,
  StandardFonts,
  Duplex,
} from "pdf-lib";

/* Saddle-fold (half-fold) booklet imposition.
 *
 * Rearranges a document onto 11x17 landscape sheets, two source pages
 * side by side, in the order a folded booklet needs. Works for any page
 * count, not just 4: the count is padded up to the next multiple of 4
 * with blanks, then sheets are laid out as
 *
 *   sheet 1 front : last | 1          sheet 1 back : 2 | second-to-last
 *   sheet 2 front : last-2 | 3        sheet 2 back : 4 | last-3
 *   ...
 *
 * Printed double-sided (short-edge flip), stacked in order, and folded
 * down the middle as one bundle, this reads 1, 2, 3, ... straight
 * through. For counts above 4 the sheets nest inside each other, so keep
 * them in the order they come out of the printer before folding.
 *
 * Because the imposition is baked into the file, nobody has to find the
 * driver's "Booklet" checkbox — only 11x17 paper and 2-sided short-edge,
 * which can be saved as defaults on a dedicated Sharp queue.
 *
 * Filled-in answers: embedPages() copies only each page's own drawing,
 * not its form fields, so a filled form would come out blank. Before
 * imposing, the form is flattened — every filled field is drawn onto its
 * page as ordinary content — so the answers print in the booklet too.
 */

const SHEET_W = 17 * 72; // 1224pt — 11x17 landscape
const SHEET_H = 11 * 72; // 792pt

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

// Same sizing rule as Chrome's own PDF viewer: the biggest of these sizes
// that fits the box, so a booklet matches a normal printout.
const FONT_STEPS = [12, 11, 10, 9, 8, 7, 6, 5, 4];
const PADDING = 4; // pdf-lib's 1pt inset on each side plus a little room

/** Text width at font size 1. pdf-lib's own measurement subtracts kerning
 *  that it then doesn't draw, which let long lines run past the edge of
 *  their box — so add up the letters one at a time instead. */
function makeMeasure(font) {
  const widths = new Map();
  return (text) => {
    let total = 0;
    for (const ch of text) {
      if (!widths.has(ch)) widths.set(ch, font.widthOfTextAtSize(ch, 1));
      total += widths.get(ch);
    }
    return total;
  };
}

/** Splits `text` into lines no wider than `maxWidth` (at font size 1). */
function wrapText(text, measure, maxWidth) {
  const lines = [];
  const space = measure(" ");
  for (const paragraph of text.split(/\r\n|\r|\n/)) {
    let line = "";
    let used = 0;
    for (const word of paragraph.split(/\s+/).filter(Boolean)) {
      const w = measure(word);
      if (line && used + space + w <= maxWidth) {
        line += ` ${word}`;
        used += space + w;
        continue;
      }
      if (line) lines.push(line);
      line = word;
      used = w;
      if (used <= maxWidth) continue;
      // A single word wider than the box: break it wherever it runs out.
      line = "";
      used = 0;
      for (const ch of word) {
        const cw = measure(ch);
        if (line && used + cw > maxWidth) { lines.push(line); line = ""; used = 0; }
        line += ch;
        used += cw;
      }
    }
    lines.push(line);
  }
  return lines;
}

/** Largest size at which `text` fits a w x h box, with its line breaks
 *  already in place for multi-line boxes. */
function fitText(text, font, measure, w, h, multiline) {
  const width = Math.max(w - PADDING, 1);
  const height = Math.max(h - PADDING, 1);
  const smallest = FONT_STEPS[FONT_STEPS.length - 1];
  if (!multiline) {
    const oneLine = text.replace(/\s*[\r\n]+\s*/g, " ");
    const oneLineWidth = measure(oneLine);
    const size = FONT_STEPS.find((sz) => font.heightAtSize(sz) <= h - 2 && oneLineWidth * sz <= width) ?? smallest;
    return { text: oneLine, size };
  }
  const lineHeight = font.heightAtSize(1) * 1.2; // pdf-lib's line spacing
  let lines;
  for (const size of FONT_STEPS) {
    lines = wrapText(text, measure, width / size);
    if (lines.length * lineHeight * size <= height) return { text: lines.join("\n"), size };
  }
  return { text: lines.join("\n"), size: smallest };
}

/** The built-in PDF font covers English and Spanish but not every accent
 *  (Vietnamese, for one). An answer with a letter it lacks can't be drawn
 *  at all, so swap just that letter for its plain form: ễ -> e, đ -> d. */
function toPrintableText(text, charset) {
  let out = "";
  for (const ch of text.normalize("NFC")) {
    if (/[\r\n\t]/.test(ch) || charset.has(ch.codePointAt(0))) { out += ch; continue; }
    const plain = { "đ": "d", "Đ": "D" }[ch] ?? ch.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
    out += [...plain].every((c) => charset.has(c.codePointAt(0))) ? plain : "?";
  }
  return out;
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

/** Draws every filled field onto its page and removes the interactive
 *  fields. Empty fields are dropped rather than drawn, so the printed
 *  form underneath (ruled lines, boxes) shows through untouched.
 *  Returns the names of filled text fields that couldn't be drawn. */
async function flattenFilledForm(doc) {
  const form = doc.getForm();
  const fields = form.getFields();
  const missing = [];
  if (fields.length === 0) return missing;
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const measure = makeMeasure(font);
  const charset = new Set(font.getCharacterSet());

  for (const field of fields) {
    let keep = false;
    try {
      if (field instanceof PDFTextField) {
        const typed = field.getText() ?? "";
        if (typed.trim() !== "") {
          // Fit the text to the smallest of this field's boxes.
          const rects = field.acroField.getWidgets().map((w) => w.getRectangle());
          const w = Math.min(...rects.map((r) => r.width));
          const h = Math.min(...rects.map((r) => r.height));
          const border = 2 * Math.max(0, ...field.acroField.getWidgets().map((wd) => wd.getBorderStyle()?.getWidth() ?? 0));
          const fitted = fitText(toPrintableText(typed, charset), font, measure, w - border, h - border, field.isMultiline());
          field.setMaxLength(undefined); // the added line breaks mustn't trip a length limit
          field.setText(fitted.text);
          field.setFontSize(fitted.size);
          field.updateAppearances(font);
          keep = true;
        }
      } else if (field instanceof PDFCheckBox || field instanceof PDFRadioGroup) {
        // Only checked boxes need drawing; the page already shows empty ones.
        const on = field instanceof PDFCheckBox ? field.isChecked() : !!field.getSelected();
        keep = on && field.acroField.getWidgets().every(hasDrawableAppearance);
        if (on && !keep) missing.push(field.getName());
      } else {
        // Signatures, dropdowns and the rest: keep only if already drawable.
        keep = field.acroField.getWidgets().every(hasDrawableAppearance);
      }
    } catch {
      keep = false;
      missing.push(field.getName());
    }
    if (!keep) dropField(doc, form, field);
  }

  form.flatten({ updateFieldAppearances: false });
  // pdf-lib only writes an embedded font into the file on save. The pages
  // are copied out without saving, so write it now; otherwise the booklet
  // points at a font that isn't there and other viewers garble the answers.
  await doc.flush();
  return missing;
}

/** Returns { bytes, incomplete }. `incomplete` is true when some answers
 *  could not be drawn, so the screen can say so before anyone prints. */
export async function imposeAsHalfFoldBooklet(bytes) {
  const src = await PDFDocument.load(bytes);
  const pageCount = src.getPageCount();

  // Bake the answers into the pages first. If a form is too unusual for
  // pdf-lib to flatten, start over from the original bytes and lay out the
  // form without answers, flagged as incomplete.
  let pages = src;
  let incomplete = false;
  try {
    incomplete = (await flattenFilledForm(src)).length > 0;
  } catch (e) {
    console.warn("Booklet: could not flatten form fields.", e);
    pages = await PDFDocument.load(bytes);
    incomplete = true;
  }

  const out = await PDFDocument.create();
  const embedded = await out.embedPages(src.getPages());
  const half = SHEET_W / 2;

  for (const [leftNum, rightNum] of bookletPageOrder(pageCount)) {
    const sheet = out.addPage([SHEET_W, SHEET_H]);
    for (const [slot, num] of [[0, leftNum], [1, rightNum]]) {
      if (!num) continue; // blank half
      const ep = embedded[num - 1];
      // Fit each source page into its half, preserving aspect ratio,
      // then center it there.
      const scale = Math.min(half / ep.width, SHEET_H / ep.height);
      const w = ep.width * scale;
      const h = ep.height * scale;
      sheet.drawPage(ep, {
        x: slot * half + (half - w) / 2,
        y: (SHEET_H - h) / 2,
        xScale: scale,
        yScale: scale,
      });
    }
  }

  // Ask for 2-sided, short-edge flip. PDF viewers that honor this preset
  // the print dialog; the rest ignore it.
  out.catalog.getOrCreateViewerPreferences().setDuplex(Duplex.DuplexFlipShortEdge);

  return { bytes: await out.save(), incomplete };
}

/** Decides how a form prints. Returns the 11x17 booklet for 4-page forms,
 *  and for longer or shorter ones flagged in Settings; returns null when
 *  the form should print as ordinary pages. */
export async function preparePrint(bytes, flagged = false) {
  let pageCount = 0;
  try {
    pageCount = (await PDFDocument.load(bytes)).getPageCount();
  } catch (e) {
    console.warn("Booklet: could not read this PDF; printing normal pages.", e);
    return null;
  }
  if (pageCount === 4 || (flagged && pageCount > 1)) return imposeAsHalfFoldBooklet(bytes);
  return null;
}

/** PDF bytes -> blob URL for printing or downloading. */
export function toPdfBlobUrl(bytes) {
  return URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
}