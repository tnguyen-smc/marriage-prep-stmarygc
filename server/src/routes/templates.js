import { Router } from "express";
import multer from "multer";
import { v4 as uuid } from "uuid";
import { requireAuth } from "../middleware/requireAuth.js";
import { requireAdmin } from "../middleware/requireAdmin.js";
import { readRows, appendRow, updateRow, getSheetIdByTitle, deleteRow } from "../sheets.js";
import { uploadPdf, downloadFileStream, deleteFile, renameFile, getFileName } from "../drive.js";
import { getConfigValue } from "../config.js";

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024 } });
const router = Router();
const TAB = "Templates";
// `updatedAt` is set when a new version of the PDF is uploaded over an
// existing template (see PUT /:id/file). The sheet's header row picks the
// column up automatically via ensureHeader.
const HEADER = ["id", "title", "driveFileId", "createdAt", "booklet", "updatedAt"];

// The Sheet stores everything as text, so the booklet flag lives as
// "TRUE"/"" and is converted at the edges. Anything that isn't exactly
// "TRUE" — including the empty cell every template row had before this
// column existed — reads as false, which is the right default.
const toBooklet = (v) => String(v).toUpperCase() === "TRUE";
const fromBooklet = (v) => (v ? "TRUE" : "");

// List every uploaded PDF template (title + id), so the Settings screen
// and the intake checklist can both show them.
router.get("/", requireAuth, async (req, res) => {
  try {
    const { rows } = await readRows(req.oauth2Client, TAB, HEADER);
    res.json(rows.map(({ _row, ...r }) => ({ ...r, booklet: toBooklet(r.booklet) })));
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: e.message });
  }
});

// Upload a new fillable PDF with a title. Admin only — this is what
// makes a form available for every priest to assign at intake.
router.post("/", requireAuth, requireAdmin, upload.single("file"), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: "No file uploaded" });
    if (!req.body.title) return res.status(400).json({ error: "Title is required" });
    const legacyFallback = await getConfigValue(req.oauth2Client, "driveFolderId", process.env.GOOGLE_DRIVE_FOLDER_ID || "");
    const folderId = await getConfigValue(req.oauth2Client, "templatesFolderId", legacyFallback);
    const { id: driveFileId } = await uploadPdf(req.oauth2Client, req.file.originalname, req.file.buffer, folderId);
    const row = { id: uuid(), title: req.body.title, driveFileId, createdAt: new Date().toISOString(), booklet: "", updatedAt: "" };
    await appendRow(req.oauth2Client, TAB, HEADER, row);
    res.json({ ...row, booklet: false });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: e.message });
  }
});

// Stream a template's raw PDF bytes back to the frontend, which then
// fills it live with pdf-lib. Kept behind auth so random people can't
// pull files out of your Drive folder by guessing IDs.
router.get("/:id/file", requireAuth, async (req, res) => {
  try {
    const { rows } = await readRows(req.oauth2Client, TAB, HEADER);
    const match = rows.find((r) => r.id === req.params.id);
    if (!match) return res.status(404).json({ error: "Template not found" });
    await downloadFileStream(req.oauth2Client, match.driveFileId, res);
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: e.message });
  }
});

// Rename a template — updates only the display title shown at intake and
// in Settings; the underlying Drive file and its id are untouched, so
// every couple's existing copy (which was made from this file, not this
// title) is completely unaffected. Admin only.
router.put("/:id", requireAuth, requireAdmin, async (req, res) => {
  try {
    const { rows } = await readRows(req.oauth2Client, TAB, HEADER);
    const match = rows.find((r) => r.id === req.params.id);
    if (!match) return res.status(404).json({ error: "Template not found" });
    if (!req.body.title || !req.body.title.trim()) return res.status(400).json({ error: "Title is required" });

    // `booklet` is optional here: callers that only rename (the older
    // rename-only path) leave the saved value alone rather than having
    // it silently cleared by its absence from the body.
    const booklet = typeof req.body.booklet === "boolean" ? req.body.booklet : toBooklet(match.booklet);

    const rowObj = {
      id: match.id,
      title: req.body.title.trim(),
      driveFileId: match.driveFileId,
      createdAt: match.createdAt,
      booklet: fromBooklet(booklet),
      updatedAt: match.updatedAt || "",
    };
    await updateRow(req.oauth2Client, TAB, match._row, HEADER, rowObj);
    res.json({ ...rowObj, booklet });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: e.message });
  }
});

// Upload a new version of a template's PDF. This only swaps which Drive
// file is the template's master. Couples who already opened this form
// have their OWN copy in their folder (see ensureCoupleCopy in
// couples.js), and that copy and its answers are left alone. Only
// couples who open the form for the first time from now on get a copy of
// the new version. The previous master stays in Drive, renamed
// "(replaced <date>)", rather than being deleted. Admin only.
router.put("/:id/file", requireAuth, requireAdmin, upload.single("file"), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: "No file uploaded" });
    const { rows } = await readRows(req.oauth2Client, TAB, HEADER);
    const match = rows.find((r) => r.id === req.params.id);
    if (!match) return res.status(404).json({ error: "Template not found" });

    const legacyFallback = await getConfigValue(req.oauth2Client, "driveFolderId", process.env.GOOGLE_DRIVE_FOLDER_ID || "");
    const folderId = await getConfigValue(req.oauth2Client, "templatesFolderId", legacyFallback);
    const { id: newFileId } = await uploadPdf(req.oauth2Client, req.file.originalname, req.file.buffer, folderId);

    const now = new Date().toISOString();
    const rowObj = {
      id: match.id,
      title: match.title,
      driveFileId: newFileId,
      createdAt: match.createdAt,
      booklet: match.booklet,
      updatedAt: now,
    };
    await updateRow(req.oauth2Client, TAB, match._row, HEADER, rowObj);

    // Label the old master so it's easy to tell apart in Drive. Not
    // essential, so a failure here doesn't fail the upload.
    try {
      const oldName = await getFileName(req.oauth2Client, match.driveFileId);
      const base = oldName.replace(/\.pdf$/i, "");
      await renameFile(req.oauth2Client, match.driveFileId, `${base} (replaced ${now.slice(0, 10)}).pdf`);
    } catch (err) {
      console.warn("Could not rename old template file:", err.message);
    }

    res.json({ ...rowObj, booklet: toBooklet(rowObj.booklet) });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: e.message });
  }
});

router.delete("/:id", requireAuth, requireAdmin, async (req, res) => {
  try {
    const { rows } = await readRows(req.oauth2Client, TAB, HEADER);
    const match = rows.find((r) => r.id === req.params.id);
    if (!match) return res.status(404).json({ error: "Template not found" });
    await deleteFile(req.oauth2Client, match.driveFileId).catch(() => {});
    const sheetIdNumeric = await getSheetIdByTitle(req.oauth2Client, TAB);
    await deleteRow(req.oauth2Client, sheetIdNumeric, match._row);
    res.json({ ok: true });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: e.message });
  }
});

export default router;