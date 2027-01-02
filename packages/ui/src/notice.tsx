import { type FocusEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import "./notice.css";
import { t } from "./i18n";
import { Icon } from "./icons";

/** Every notice stands in one place, above the bottom of the window in the middle; several stand above each other. */
function place(): HTMLElement {
  const found = document.querySelector<HTMLElement>("body > .notices");
  if (found) return found;
  const made = document.createElement("div");
  made.className = "notices";
  return document.body.appendChild(made);
}

/** Puts something in the place of the notices. */
export function InNotices({ children }: { children: ReactNode }) {
  return createPortal(children, place());
}

/**
 * What was just done, with its Undo. It leaves by itself after a while, and
 * waits while the pointer or the focus is on it.
 */
export function Notice({ text, problem = false, undo, undoLabel, mark = {}, busy = false, stays = false, onClose, children }: {
  text: ReactNode; problem?: boolean;
  undo?: () => void; undoLabel?: string;
  /** Attributes of the Undo button. */
  mark?: Record<`data-${string}`, string>;
  busy?: boolean; stays?: boolean; onClose: () => void;
  /** Other buttons, before Undo. */
  children?: ReactNode;
}) {
  const [held, setHeld] = useState(false);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    // A word with nothing to press does not wait: the pointer may still be where the Undo was.
    if ((held && (undo || problem || children)) || stays || busy) return;
    const timer = setTimeout(() => close.current(), undo || problem ? 10_000 : 3_500);
    return () => clearTimeout(timer);
  }, [held, stays, busy, problem, !!undo, text, undoLabel]); // eslint-disable-line react-hooks/exhaustive-deps
  return <InNotices><div className="notice-bar" role={problem ? "alert" : "status"} data-problem={problem || undefined}
    onPointerEnter={() => setHeld(true)} onPointerLeave={() => setHeld(false)} onFocus={() => setHeld(true)}
    onBlur={(event: FocusEvent<HTMLElement>) => { if (!event.currentTarget.contains(event.relatedTarget)) setHeld(false); }}>
    <span>{text}</span>
    {children}
    {undo && <button type="button" className="ghost" {...mark} disabled={busy} onClick={undo}>{undoLabel ?? t("common.undo", "Undo")}</button>}
    <button type="button" className="icobtn" aria-label={t("common.dismiss", "Dismiss")} onClick={onClose}><Icon name="x" /></button>
  </div></InNotices>;
}
