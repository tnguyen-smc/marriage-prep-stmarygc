import React, { useState, useEffect, useRef } from "react";
import { brick, FONT_SANS, inputStyle } from "../theme.js";

/**
 * A plain typed date box. Replaces the old picker-only date inputs on
 * the couple profile, which saved on every change and jumped around
 * while the save was in flight.
 *
 * - Shows and accepts MM/DD/YYYY. Also accepts 1/5/27, 1-5-2027,
 *   12212026 (8 digits), 122126 (6 digits) and 2027-01-05.
 * - If you type digits only, the slashes are put in for you as you go.
 * - Nothing is saved while typing. It saves once, when you leave the box
 *   or press Enter. Escape puts the saved value back.
 * - Clearing the box and leaving it clears the date.
 * - A date that can't be read is not saved. The box turns red with a short
 *   note until it's fixed.
 *
 * `value` and `onCommit` use the same YYYY-MM-DD strings the Sheet
 * already stores, so nothing else had to change.
 */

const pad = (n) => String(n).padStart(2, "0");

/** "2027-01-05" -> "01/05/2027" (anything unreadable -> "") */
export function isoToDisplay(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || "");
  return m ? `${m[2]}/${m[3]}/${m[1]}` : "";
}

/** Typed text -> "YYYY-MM-DD", "" for blank, or null if it isn't a real date. */
export function parseTypedDate(text) {
  const t = (text || "").trim();
  if (!t) return "";

  let y, mo, d;
  let m;
  if ((m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(t))) {
    [, y, mo, d] = m;
  } else if ((m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})$/.exec(t))) {
    [, mo, d, y] = m;
  } else if ((m = /^(\d{2})(\d{2})(\d{4})$/.exec(t))) {
    [, mo, d, y] = m;
  } else if ((m = /^(\d{2})(\d{2})(\d{2})$/.exec(t))) {
    [, mo, d, y] = m;
  } else {
    return null;
  }

  y = Number(y);
  mo = Number(mo);
  d = Number(d);
  if (y < 100) y += 2000;
  if (mo < 1 || mo > 12 || d < 1) return null;
  const daysInMonth = new Date(y, mo, 0).getDate();
  if (d > daysInMonth) return null;
  return `${y}-${pad(mo)}-${pad(d)}`;
}

/** Digits-only typing -> "MM", "MM/D", "MM/DD/YY..." as they type. */
function autoSlash(digits) {
  const dg = digits.slice(0, 8);
  if (dg.length <= 2) return dg;
  if (dg.length <= 4) return `${dg.slice(0, 2)}/${dg.slice(2)}`;
  return `${dg.slice(0, 2)}/${dg.slice(2, 4)}/${dg.slice(4)}`;
}

export default function DateTextInput({ value, onCommit, style = {}, ariaLabel }) {
  const [draft, setDraft] = useState(isoToDisplay(value));
  const [invalid, setInvalid] = useState(false);
  const focused = useRef(false);
  // Becomes true once the person types a separator themselves, so the
  // auto-slash doesn't fight someone typing "1/5/2027" by hand.
  const typedSeparator = useRef(false);
  // Set by Escape so the blur that follows doesn't save what was typed.
  const reverting = useRef(false);

  // Pick up a new saved value (e.g. once the server answers), but never
  // while someone is typing in the box.
  useEffect(() => {
    if (!focused.current) {
      setDraft(isoToDisplay(value));
      setInvalid(false);
    }
  }, [value]);

  const handleChange = (e) => {
    const raw = e.target.value;
    const growing = raw.length > draft.length;
    if (!raw) typedSeparator.current = false;
    // A "/", "-" or "." typed by the person means they're writing their
    // own format (e.g. 1/5/27), so stop auto-inserting slashes.
    if (growing && /[/\-.]$/.test(raw)) typedSeparator.current = true;

    if (growing && !typedSeparator.current && /^[\d/]*$/.test(raw)) {
      setDraft(autoSlash(raw.replace(/\D/g, "")));
    } else {
      setDraft(raw);
    }
    if (invalid) setInvalid(false);
  };

  const handleKeyDown = (e) => {
    if (e.key === "Enter") e.currentTarget.blur();
    if (e.key === "Escape") {
      reverting.current = true;
      setDraft(isoToDisplay(value));
      setInvalid(false);
      e.currentTarget.blur();
    }
  };

  const handleBlur = () => {
    focused.current = false;
    typedSeparator.current = false;
    if (reverting.current) {
      reverting.current = false;
      return;
    }
    const parsed = parseTypedDate(draft);
    if (parsed === null) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    setDraft(isoToDisplay(parsed));
    if (parsed !== (value || "")) onCommit(parsed);
  };

  return (
    <div className="w-full">
      <input
        type="text"
        inputMode="numeric"
        autoComplete="off"
        aria-label={ariaLabel}
        aria-invalid={invalid || undefined}
        value={draft}
        onFocus={() => { focused.current = true; }}
        onChange={handleChange}
        onKeyDown={handleKeyDown}
        onBlur={handleBlur}
        maxLength={10}
        style={{
          ...inputStyle,
          fontSize: "13px",
          padding: "9px 10px",
          width: "100%",
          ...style,
          ...(invalid ? { borderColor: brick, background: "#FBF3F3" } : {}),
        }}
      />
      {invalid && (
        <div className="text-[11px] mt-1" style={{ color: brick, fontFamily: FONT_SANS }}>
          Not saved. Use MM/DD/YYYY.
        </div>
      )}
    </div>
  );
}
