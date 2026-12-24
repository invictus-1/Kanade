import { useEffect, useRef, useState } from "react";
import { K } from "./ds";
import { ACCIDENTALS, NAME_STYLES, type Accidentals, type NameStyle } from "./noteNames";
import type { Settings } from "./store";
import { percent, t } from "./words";

interface Props {
  settings: Settings;
  update: (p: Partial<Settings>) => void;
  /** Told when the panel opens and closes. */
  onOpen?: (open: boolean) => void;
}

/** The "Aa" button in the player: note names on or off, their size and their style, without leaving the song. */
export function NoteNameOptions({ settings, update, onOpen }: Props) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => onOpen?.(open), [open, onOpen]);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    // Esc closes this first, before the player takes it as "back to the library".
    const esc = (e: KeyboardEvent) => {
      if (e.code !== "Escape") return;
      e.stopPropagation();
      e.preventDefault();
      setOpen(false);
      box.current?.querySelector<HTMLButtonElement>(".nn-toggle")?.focus();
    };
    window.addEventListener("pointerdown", away, true);
    window.addEventListener("keydown", esc, true);
    return () => {
      window.removeEventListener("pointerdown", away, true);
      window.removeEventListener("keydown", esc, true);
    };
  }, [open]);

  return (
    <div className="nn" ref={box}>
      <button
        type="button"
        className={"kd-iconbtn kd-iconbtn-quiet kd-iconbtn-md nn-toggle" + (open ? " is-active" : "")}
        aria-label={t("Note names")}
        aria-expanded={open}
        title={t("Note names: size and style")}
        onClick={() => setOpen((o) => !o)}
      >
        <span aria-hidden>Aa</span>
      </button>
      {open ? (
        // A slider keeps the keyboard after a drag unless let go, and the player's keys stop working.
        <div className="nn-pop" role="dialog" aria-label={t("Note names")} onPointerUp={(e) => { if (e.target instanceof HTMLInputElement && e.target.type === "range") e.target.blur(); }}>
          <K.Toggle label={t("Note names")} description={t("On the falling notes and the keys")} checked={settings.labels} onChange={(v: boolean) => update({ labels: v })} />
          <div className={"nn-body" + (settings.labels ? "" : " is-off")}>
            <K.Slider label={t("Size")} value={settings.noteSize} min={70} max={200} step={10} onChange={(v: number) => update({ noteSize: v })} format={(v: number) => (v === 100 ? t("Standard") : percent(v / 100))} />
            <div className="nn-row">
              <span className="nn-label">{t("Names||of notes")}</span>
              <K.SegmentedControl size="sm" label={t("Names||of notes")} value={settings.nameStyle} onChange={(v: string) => update({ nameStyle: v as NameStyle })} options={NAME_STYLES} />
            </div>
            <div className="nn-row">
              <span className="nn-label">{t("Black keys")}</span>
              <K.SegmentedControl size="sm" label={t("Black keys")} value={settings.accidentals} onChange={(v: string) => update({ accidentals: v as Accidentals })} options={ACCIDENTALS} />
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
