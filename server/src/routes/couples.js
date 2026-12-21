import { Router } from "express";
import express from "express";
import multer from "multer";
import { v4 as uuid } from "uuid";
import { requireAuth } from "../middleware/requireAuth.js";
import { requireAdmin } from "../middleware/requireAdmin.js";
import { readRows, appendRow, updateRow, getSheetIdByTitle, deleteRow } from "../sheets.js";
import { copyFile, updateFileBytes, downloadFileStream, uploadFile, deleteFile, createFolder, findChildByName, listFilesInFolder } from "../drive.js";
import { createEvent } from "../calendar.js";
import { getConfigValue } from "../config.js";

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 25 * 1024 * 1024 } });
const router = Router();
const TAB = "Couples";
const TEMPLATES_TAB = "Templates";
const HEADER = [
  "id", "slug", "groom", "groomEmail", "groomPhone",
  "bride", "brideEmail", "bridePhone", "weddingDate",
  "prepStartDate", "lastAppointment", "status", "drivePath",
  "templateIds", "templateData", "priest",
  "archived", "archivedReason", "archivedAt",
  "templateCopies", "documents", "coupleDriveFolderId", "checklist",
  "customForms", "photoFileId",
];

// JSON-blob columns (templateData, templateCopies, documents) keep the
// sheet's shape fixed no matter how many templates or documents exist:
// - templateData:   { [templateId]: { [pdfFieldName]: value } }
// - templateCopies: { [templateId]: driveFileId }  <- this couple's OWN copy
// - documents:      [ { id, name, driveFileId, webViewLink, uploadedAt } ]
// archived is "true"/"false" (Sheets has no boolean cell type worth relying on).
function parseRow(r) {
  return {
    ...r,
    templateIds: r.templateIds ? r.templateIds.split(",").map((s) => s.trim()).filter(Boolean) : [],
    templateData: r.templateData ? JSON.parse(r.templateData) : {},
    templateCopies: r.templateCopies ? JSON.parse(r.templateCopies) : {},
    documents: r.documents ? JSON.parse(r.documents) : [],
    checklist: r.checklist ? JSON.parse(r.checklist) : { requirements: {}, meetings: {} },
    customForms: r.customForms ? JSON.parse(r.customForms) : [],
    archived: r.archived === "true" || r.archived === true,
  };
}

/** "Michael Alvarez" + "Teresa Nguyen" -> "alvarez-nguyen" */
function makeSlug(groom, bride) {
  const last = (full) => {
    const parts = (full || "").trim().split(/\s+/).filter(Boolean);
    return (parts.length > 1 ? parts[parts.length - 1] : parts[0] || "")
      .toLowerCase()
      .normalize("NFD").replace(/[\u0300-\u036f]/g, "") // strip accents
      .replace(/[^a-z0-9]/g, "");
  };
  return `${last(groom)}-${last(bride)}` || "couple";
}

/** "Michael Alvarez" -> { first: "Michael", last: "Alvarez" } */
function splitName(full) {
  const parts = (full || "").trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return { first: "", last: "" };
  if (parts.length === 1) return { first: parts[0], last: "" };
  return { first: parts.slice(0, -1).join(" "), last: parts[parts.length - 1] };
}

/** "Prenuptial Form" + this couple -> "Prenuptial Form - Michael, Alvarez & Teresa, Nguyen" */
function coupleCopyFilename(templateTitle, coupleRow) {
  const g = splitName(coupleRow.groom);
  const b = splitName(coupleRow.bride);
  return `${templateTitle} - ${g.first}, ${g.last} & ${b.first}, ${b.last}`;
}

/** Accepts either a raw Drive folder id or a full folder URL and returns
 *  just the id — same convention as Settings' Drive folder fields. */
function extractFolderId(input) {
  const trimmed = (input || "").trim();
  const match = trimmed.match(/\/folders\/([a-zA-Z0-9_-]+)/);
  return match ? match[1] : trimmed;
}

/** Guarantees the slug is unique across all couples (appends -2, -3, ...). */
function uniqueSlug(base, existingSlugs) {
  if (!existingSlugs.includes(base)) return base;
  let n = 2;
  while (existingSlugs.includes(`${base}-${n}`)) n += 1;
  return `${base}-${n}`;
}

async function findCouple(auth, idOrSlug) {
  const { rows } = await readRows(auth, TAB, HEADER);
  return rows.find((r) => r.id === idOrSlug || r.slug === idOrSlug);
}

async function saveRow(auth, row) {
  const rowNumber = row._row;
  const copy = { ...row };
  delete copy._row;
  await updateRow(auth, TAB, rowNumber, HEADER, copy);
  return copy;
}

/** Returns this couple's own subfolder in Drive, creating it (under the
 *  "Couples" parent folder set in Settings) the first time it's needed.
 *  Every file that belongs to this couple — their template copies AND
 *  any supporting documents — lives inside this one subfolder together,
 *  so browsing Drive shows one folder per couple rather than everything
 *  dumped flat into the parent. */
async function ensureCoupleFolder(auth, coupleRow) {
  if (coupleRow.coupleDriveFolderId) return coupleRow.coupleDriveFolderId;

  const legacyFallback = await getConfigValue(auth, "driveFolderId", process.env.GOOGLE_DRIVE_FOLDER_ID || "");
  const couplesParentId = await getConfigValue(auth, "couplesFolderId", legacyFallback);

  // Without a parent id, Drive creates the folder in the signed-in
  // user's personal My Drive root instead of inside the Shared Drive —
  // invisible to everyone else, and copying a Shared Drive template
  // file into it can fail outright. Refuse instead of silently
  // misplacing the couple's files.
  if (!couplesParentId) {
    throw Object.assign(
      new Error('No "Couples folder" is set. Go to Settings → Drive folders and set it before creating a couple\'s files.'),
      { status: 400 }
    );
  }

  const folderName = `${coupleRow.groom}_${coupleRow.bride}`;

  // Check Drive itself first, not just the Sheet's cached id. If two
  // requests raced to open this couple's first form at nearly the same
  // moment, both would otherwise see an empty coupleDriveFolderId and
  // each create their own subfolder — this is what caused a separate
  // subfolder to appear per template instead of one shared one. Looking
  // the name up in Drive directly means both requests converge on
  // whichever one actually got created first.
  const existing = await findChildByName(auth, couplesParentId, folderName, "application/vnd.google-apps.folder");
  const folderId = existing || (await createFolder(auth, folderName, couplesParentId));

  // Mutate the caller's row object in place (rather than spreading it
  // into a new one) so that if the caller goes on to save this same row
  // again later in the same request — e.g. ensureCoupleCopy saving
  // templateCopies right after this runs — that later save still
  // includes this folder id instead of overwriting it back to blank.
  coupleRow.coupleDriveFolderId = folderId;
  await saveRow(auth, coupleRow);
  return folderId;
}

/** Returns this couple's own Drive copy of `templateId`, creating it from
 *  the template's master file on first use. The master is never modified. */
async function ensureCoupleCopy(auth, coupleRow, templateId) {
  const copies = coupleRow.templateCopies ? JSON.parse(coupleRow.templateCopies) : {};
  if (copies[templateId]) return copies[templateId];

  const { rows: templateRows } = await readRows(auth, TEMPLATES_TAB);
  const template = templateRows.find((t) => t.id === templateId);
  if (!template) throw Object.assign(new Error("Template not found"), { status: 404 });

  const coupleFolderId = await ensureCoupleFolder(auth, coupleRow);
  const copyName = coupleCopyFilename(template.title, coupleRow);
  const existingCopy = await findChildByName(auth, coupleFolderId, copyName, "application/pdf");
  const newFileId = existingCopy || (await copyFile(auth, template.driveFileId, copyName, coupleFolderId));

  copies[templateId] = newFileId;
  await saveRow(auth, { ...coupleRow, templateCopies: JSON.stringify(copies) });
  return newFileId;
}

// Both priests and the admin can see every couple — the parish works as
// one office, so the Pastor and Parochial Vicar cover for each other.
// `priest` records who's responsible, not who's allowed to look.
router.get("/", requireAuth, async (req, res) => {
  try {
    const { rows } = await readRows(req.oauth2Client, TAB, HEADER);
    res.json(rows.map(({ _row, ...r }) => parseRow(r)));
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: e.message });
  }
});

router.get("/:idOrSlug", requireAuth, async (req, res) => {
  try {
    const match = await findCouple(req.oauth2Client, req.params.idOrSlug);
    if (!match) return res.status(404).json({ error: "Couple not found" });
    const { _row, ...rest } = match;
    res.json(parseRow(rest));
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: e.message });
  }
});

router.post("/", requireAuth, async (req, res) => {
  try {
    const b = req.body;
    const today = new Date().toISOString().slice(0, 10);
    const { rows } = await readRows(req.oauth2Client, TAB, HEADER);
    const slug = uniqueSlug(makeSlug(b.groom, b.bride), rows.map((r) => r.slug).filter(Boolean));

    const row = {
      id: uuid(),
      slug,
      groom: b.groom || "",
      groomEmail: b.groomEmail || "",
      groomPhone: b.groomPhone || "",
      bride: b.bride || "",
      brideEmail: b.brideEmail || "",
      bridePhone: b.bridePhone || "",
      weddingDate: b.weddingDate || "",
      prepStartDate: b.prepStartDate || today,
      lastAppointment: today,
      status: "In Progress",
      drivePath: b.drivePath || "",
      templateIds: (b.templateIds || []).join(","),
      templateData: "{}",
      priest: b.priest || "",
      archived: "false",
      archivedReason: "",
      archivedAt: "",
      templateCopies: "{}",
      documents: "[]",
      coupleDriveFolderId: "",
      checklist: JSON.stringify({ requirements: {}, meetings: {} }),
      customForms: "[]",
      photoFileId: "",
    };
    await appendRow(req.oauth2Client, TAB, HEADER, row);
    res.json(parseRow(row));
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: e.message });
  }
});

router.patch("/:idOrSlug", requireAuth, async (req, res) => {
  try {
    const match = await findCouple(req.oauth2Client, req.params.idOrSlug);
    if (!match) return res.status(404).json({ error: "Couple not found" });

    const updated = { ...match, ...req.body };
    if (req.body.templateIds) updated.templateIds = req.body.templateIds.join(",");
    if (req.body.templateData) updated.templateData = JSON.stringify(req.body.templateData);
    if (req.body.templateCopies) updated.templateCopies = JSON.stringify(req.body.templateCopies);
    if (req.body.documents) updated.documents = JSON.stringify(req.body.documents);
    if (req.body.checklist) updated.checklist = JSON.stringify(req.body.checklist);
    if (req.body.customForms) updated.customForms = JSON.stringify(req.body.customForms);
    if (typeof req.body.archived === "boolean") updated.archived = req.body.archived ? "true" : "false";

    // Names changed -> refresh the slug so the URL keeps matching, but
    // only if that wouldn't collide with another couple's slug.
    if ((req.body.groom && req.body.groom !== match.groom) || (req.body.bride && req.body.bride !== match.bride)) {
      const { rows } = await readRows(req.oauth2Client, TAB, HEADER);
      const others = rows.filter((r) => r.id !== match.id).map((r) => r.slug).filter(Boolean);
      updated.slug = uniqueSlug(makeSlug(updated.groom, updated.bride), others);
    }

    const saved = await saveRow(req.oauth2Client, updated);
    res.json(parseRow(saved));
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: e.message });
  }
});

/* ---------- This couple's own copy of an assigned template ---------- */

router.get("/:idOrSlug/templates/:templateId/file", requireAuth, async (req, res) => {
  try {
    const match = await findCouple(req.oauth2Client, req.params.idOrSlug);
    if (!match) return res.status(404).json({ error: "Couple not found" });
    const fileId = await ensureCoupleCopy(req.oauth2Client, match, req.params.templateId);
    await downloadFileStream(req.oauth2Client, fileId, res);
  } catch (e) {
    console.error(e);
    res.status(e.status || 500).json({ error: e.message });
  }
});

router.put(
  "/:idOrSlug/templates/:templateId/file",
  requireAuth,
  express.raw({ type: "application/pdf", limit: "25mb" }),
  async (req, res) => {
    try {
      const match = await findCouple(req.oauth2Client, req.params.idOrSlug);
      if (!match) return res.status(404).json({ error: "Couple not found" });
      const fileId = await ensureCoupleCopy(req.oauth2Client, match, req.params.templateId);
      await updateFileBytes(req.oauth2Client, fileId, req.body);
      res.json({ ok: true });
    } catch (e) {
      console.error(e);
      res.status(e.status || 500).json({ error: e.message });
    }
  }
);

/* ---------- Custom forms: files imported directly from a couple's own
   pre-existing Drive folder, not tied to any shared Settings template.
   See POST /import below for how these get created. ---------- */

router.get("/:idOrSlug/customForms/:formId/file", requireAuth, async (req, res) => {
  try {
    const match = await findCouple(req.oauth2Client, req.params.idOrSlug);
    if (!match) return res.status(404).json({ error: "Couple not found" });
    const customForms = match.customForms ? JSON.parse(match.customForms) : [];
    const form = customForms.find((f) => f.id === req.params.formId);
    if (!form) return res.status(404).json({ error: "Form not found" });
    await downloadFileStream(req.oauth2Client, form.driveFileId, res);
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: e.message });
  }
});

router.put(
  "/:idOrSlug/customForms/:formId/file",
  requireAuth,
  express.raw({ type: "application/pdf", limit: "25mb" }),
  async (req, res) => {
    try {
      const match = await findCouple(req.oauth2Client, req.params.idOrSlug);
      if (!match) return res.status(404).json({ error: "Couple not found" });
      const customForms = match.customForms ? JSON.parse(match.customForms) : [];
      const form = customForms.find((f) => f.id === req.params.formId);
      if (!form) return res.status(404).json({ error: "Form not found" });
      await updateFileBytes(req.oauth2Client, form.driveFileId, req.body);
      res.json({ ok: true });
    } catch (e) {
      console.error(e);
      res.status(500).json({ error: e.message });
    }
  }
);

/* ---------- Couple photo ----------
   One photo per couple, stored as an image file in the couple's own Drive
   subfolder. The browser shrinks it before upload, so these stay small.
   Uploading a new photo deletes the previous one. ---------- */

const photoUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
});

// Fast path used by the home-screen cards and the profile: fetches a
// photo straight from Drive by its file id, without reading the Sheet.
// Loading one card per couple through the Sheet would mean one Sheets
// read per card, which quickly hits Google's per-minute read limit.
// A photo's file id changes whenever the photo is replaced, so the
// browser can safely cache each one.
router.get("/photos/:fileId", requireAuth, async (req, res) => {
  try {
    await downloadFileStream(req.oauth2Client, req.params.fileId, res, "image/jpeg", "private, max-age=604800, immutable");
  } catch (e) {
    console.error(e);
    if (!res.headersSent) res.status(e.code === 404 ? 404 : 500).json({ error: e.message });
  }
});

router.get("/:idOrSlug/photo", requireAuth, async (req, res) => {
  try {
    const match = await findCouple(req.oauth2Client, req.params.idOrSlug);
    if (!match) return res.status(404).json({ error: "Couple not found" });
    if (!match.photoFileId) return res.status(404).json({ error: "No photo" });
    await downloadFileStream(req.oauth2Client, match.photoFileId, res, "image/jpeg");
  } catch (e) {
    console.error(e);
    if (!res.headersSent) res.status(500).json({ error: e.message });
  }
});

router.post("/:idOrSlug/photo", requireAuth, photoUpload.single("photo"), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: "No photo uploaded" });
    if (!/^image\//.test(req.file.mimetype)) return res.status(400).json({ error: "That file isn't an image" });
    const match = await findCouple(req.oauth2Client, req.params.idOrSlug);
    if (!match) return res.status(404).json({ error: "Couple not found" });

    // ensureCoupleFolder updates match.coupleDriveFolderId in place, so
    // the save below keeps the folder id.
    const folderId = await ensureCoupleFolder(req.oauth2Client, match);
    const ext = req.file.mimetype === "image/png" ? "png" : "jpg";
    const { id: photoFileId } = await uploadFile(
      req.oauth2Client,
      `Couple photo - ${match.groom} & ${match.bride}.${ext}`,
      req.file.mimetype,
      req.file.buffer,
      folderId
    );

    const oldPhotoId = match.photoFileId;
    const saved = await saveRow(req.oauth2Client, { ...match, photoFileId });
    if (oldPhotoId) await deleteFile(req.oauth2Client, oldPhotoId).catch(() => {});
    res.json(parseRow(saved));
  } catch (e) {
    console.error(e);
    res.status(e.status || 500).json({ error: e.message });
  }
});

router.delete("/:idOrSlug/photo", requireAuth, async (req, res) => {
  try {
    const match = await findCouple(req.oauth2Client, req.params.idOrSlug);
    if (!match) return res.status(404).json({ error: "Couple not found" });
    const oldPhotoId = match.photoFileId;
    const saved = await saveRow(req.oauth2Client, { ...match, photoFileId: "" });
    if (oldPhotoId) await deleteFile(req.oauth2Client, oldPhotoId).catch(() => {});
    res.json(parseRow(saved));
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: e.message });
  }
});

/* ---------- Supporting documents (baptism certs, scans, etc.) ---------- */

router.post("/:idOrSlug/documents", requireAuth, upload.single("file"), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: "No file uploaded" });
    const match = await findCouple(req.oauth2Client, req.params.idOrSlug);
    if (!match) return res.status(404).json({ error: "Couple not found" });

    const folderId = await ensureCoupleFolder(req.oauth2Client, match);
    const { id: driveFileId, webViewLink } = await uploadFile(
      req.oauth2Client,
      req.body.name || req.file.originalname,
      req.file.mimetype,
      req.file.buffer,
      folderId
    );

    const documents = match.documents ? JSON.parse(match.documents) : [];
    documents.push({
      id: uuid(),
      name: req.body.name || req.file.originalname,
      driveFileId,
      webViewLink,
      uploadedAt: new Date().toISOString(),
    });

    const saved = await saveRow(req.oauth2Client, { ...match, documents: JSON.stringify(documents) });
    res.json(parseRow(saved));
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: e.message });
  }
});

router.delete("/:idOrSlug/documents/:docId", requireAuth, async (req, res) => {
  try {
    const match = await findCouple(req.oauth2Client, req.params.idOrSlug);
    if (!match) return res.status(404).json({ error: "Couple not found" });

    const documents = match.documents ? JSON.parse(match.documents) : [];
    const doc = documents.find((d) => d.id === req.params.docId);
    if (doc) await deleteFile(req.oauth2Client, doc.driveFileId).catch(() => {});

    const remaining = documents.filter((d) => d.id !== req.params.docId);
    const saved = await saveRow(req.oauth2Client, { ...match, documents: JSON.stringify(remaining) });
    res.json(parseRow(saved));
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: e.message });
  }
});

router.delete("/:idOrSlug", requireAuth, requireAdmin, async (req, res) => {
  try {
    const { rows } = await readRows(req.oauth2Client, TAB, HEADER);
    const match = rows.find((r) => r.id === req.params.idOrSlug || r.slug === req.params.idOrSlug);
    if (!match) return res.status(404).json({ error: "Couple not found" });

    // Deletes the couple's record only — their Drive subfolder (PDF
    // copies and any uploaded documents) is intentionally left alone.
    // Deleting real files is destructive and hard to undo; a priest who
    // wants those files gone too can delete the Drive folder directly.
    const sheetIdNumeric = await getSheetIdByTitle(req.oauth2Client, TAB);
    await deleteRow(req.oauth2Client, sheetIdNumeric, match._row);
    res.json({ ok: true });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: e.message });
  }
});

/* ---------- Schedule the next session (real Google Calendar event) ---------- */

router.post("/:idOrSlug/events", requireAuth, async (req, res) => {
  try {
    const match = await findCouple(req.oauth2Client, req.params.idOrSlug);
    if (!match) return res.status(404).json({ error: "Couple not found" });

    const { start, end, summary, timeZone } = req.body;
    if (!start || !end) return res.status(400).json({ error: "start and end are required" });

    // The description links back to this couple's profile card in the app.
    const profileUrl = `${process.env.CLIENT_URL.replace(/\/$/, "")}/couples/${match.slug}`;

    const event = await createEvent(req.oauth2Client, {
      summary: summary || `Marriage prep — ${match.groom} & ${match.bride}`,
      description: `Couple profile: ${profileUrl}`,
      start,
      end,
      timeZone: timeZone || "America/Chicago",
      attendees: [match.groomEmail, match.brideEmail],
    });

    // Scheduling a session counts as contact — keep the card's date fresh.
    await saveRow(req.oauth2Client, { ...match, lastAppointment: start.slice(0, 10) });

    res.json(event);
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: e.message });
  }
});

// Brings a couple who was already in marriage prep before this app
// existed into it — they already have their own Drive folder with their
// fillable document copies sitting in it. Rather than creating a brand
// new (empty) subfolder the way normal intake does, this points the
// couple's record at their EXISTING folder, and tries to automatically
// match its files against uploaded templates by name so their existing
// paperwork shows up already linked, instead of the app creating fresh,
// duplicate copies alongside what's already there. Admin only, since
// getting this wrong (pointing two couples at the same folder, say)
// could mix up real records.
router.post("/import", requireAuth, requireAdmin, async (req, res) => {
  try {
    const b = req.body;
    if (!b.groom || !b.bride) {
      return res.status(400).json({ error: "Groom and bride names are required" });
    }
    const folderId = extractFolderId(b.existingFolder);
    if (!folderId) {
      return res.status(400).json({ error: "An existing Drive folder (URL or id) is required" });
    }

    // Rather than trying to match these against uploaded Settings
    // templates by name (old pre-launch files rarely correspond 1:1 with
    // whatever's been uploaded since), every PDF actually sitting in the
    // folder becomes one of this couple's own "custom forms" — a form
    // that's just theirs, with an editable title, not tied to any shared
    // template. The priest can rename each one from the profile page,
    // since old files are often labeled inconsistently.
    const existingFiles = await listFilesInFolder(req.oauth2Client, folderId);
    const pdfFiles = existingFiles.filter((f) => f.mimeType === "application/pdf");
    const customForms = pdfFiles.map((f) => ({
      id: uuid(),
      title: f.name.replace(/\.pdf$/i, ""),
      driveFileId: f.id,
    }));

    const { rows } = await readRows(req.oauth2Client, TAB, HEADER);
    const slug = uniqueSlug(makeSlug(b.groom, b.bride), rows.map((r) => r.slug).filter(Boolean));
    const today = new Date().toISOString().slice(0, 10);

    const row = {
      id: uuid(),
      slug,
      groom: b.groom,
      groomEmail: b.groomEmail || "",
      groomPhone: b.groomPhone || "",
      bride: b.bride,
      brideEmail: b.brideEmail || "",
      bridePhone: b.bridePhone || "",
      weddingDate: b.weddingDate || "",
      prepStartDate: b.prepStartDate || today,
      lastAppointment: b.lastAppointment || today,
      status: b.status || "In Progress",
      drivePath: "",
      templateIds: "",
      templateData: "{}",
      priest: b.priest || "",
      archived: "false",
      archivedReason: "",
      archivedAt: "",
      templateCopies: "{}",
      documents: "[]",
      coupleDriveFolderId: folderId,
      checklist: JSON.stringify({ requirements: {}, meetings: {} }),
      customForms: JSON.stringify(customForms),
      photoFileId: "",
    };
    await appendRow(req.oauth2Client, TAB, HEADER, row);

    res.json({ couple: parseRow(row), importedForms: customForms.map((f) => f.title) });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: e.message });
  }
});

export default router;