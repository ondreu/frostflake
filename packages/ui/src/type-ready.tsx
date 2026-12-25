import { useState } from "react";
import "./type-editor.css";
import { Popover } from "./base-popover";
import type { NoteHost, ObjectType } from "./host";
import { t } from "./i18n";
import { Icon, iconFor } from "./icons";
import { useIsMobile } from "./mobile";
import { operationProblem } from "./object-shell-model.ts";
import { hasReady, readyDetail, readyRequest, READY_GROUPS, READY_TYPES, type ReadyType } from "./type-catalog.ts";
import { typeColor } from "./type-color.ts";

/** The ready-made types: each is added with its properties, views and template in one click. */
export function ReadyTypes({ host, types, onAdded, onOwn, onClose }: {
  host: NoteHost; types: readonly ObjectType[]; onAdded: (name: string) => void;
  /** To the empty form instead. */
  onOwn?: () => void; onClose: () => void;
}) {
  const mobile = useIsMobile();
  const [words, setWords] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [added, setAdded] = useState<string[]>([]);
  const [problem, setProblem] = useState("");
  const wanted = words.trim().toLowerCase();
  const fits = (ready: ReadyType) => `${ready.name} ${ready.plural} ${readyDetail(ready)}`.toLowerCase().includes(wanted);
  const there = (ready: ReadyType) => added.includes(ready.name) || hasReady(ready, types);
  const groups = READY_GROUPS.map((group) => ({ ...group, items: READY_TYPES.filter((ready) => ready.group === group.id && fits(ready)) })).filter((group) => group.items.length);

  async function add(ready: ReadyType) {
    if (busy) return;
    setBusy(ready.name);
    setProblem("");
    try {
      await host.createObjectType!(readyRequest(ready, [...types, ...added.map((name) => ({ name }))]));
      setAdded((names) => [...names, ready.name]);
      onAdded(ready.name);
    } catch (failure) { setProblem(`${ready.name}: ${operationProblem(failure, t)}`); }
    finally { setBusy(null); }
  }

  const title = t("ready.title", "Ready-made types");
  return <Popover label={title} title={title} sheet={mobile} wide onClose={onClose}>
    <div className="ready-types">
      <input type="search" value={words} data-autofocus autoFocus={!mobile} aria-label={t("ready.find", "Find a type")} placeholder={t("ready.find", "Find a type")} onChange={(event) => setWords(event.currentTarget.value)} />
      <p className="visually-hidden" role="status">{added.length > 0 && t("ready.added", "Added {name}.", { name: added[added.length - 1] })}</p>
      {groups.map((group) => <section key={group.id}><h3>{group.label()}</h3>
        <ul>{group.items.map((ready) => <li key={ready.name} data-ready-type={ready.name}>
          <span className="ready-icon" data-type-color={typeColor(ready)}><Icon name={iconFor(ready.icon)} color={typeColor(ready)} /></span>
          <span className="ready-words"><strong>{ready.name}</strong><small>{readyDetail(ready)}</small></span>
          {there(ready) ? <span className="ready-there"><Icon name="check" />{t("ready.there", "Added")}</span>
            : <button type="button" className="secondary" disabled={busy !== null} aria-label={t("ready.addNamed", "Add {name}", { name: ready.name })} onClick={() => void add(ready)}>
              {busy === ready.name ? t("ready.adding", "Adding…") : t("ready.add", "Add")}</button>}
        </li>)}</ul></section>)}
      {!groups.length && <p className="bv-faint" role="status">{t("ready.none", "No ready-made type matches. Make your own.")}</p>}
      {(!mobile || problem || onOwn) && <div className="type-foot">{problem && <p className="bv-problem" role="alert">{problem}</p>}{onOwn && <button type="button" className="ghost" onClick={onOwn}><Icon name="plus" />{t("ready.own", "Make your own")}</button>}<span className="grow" />
        {!mobile && <button type="button" className="primary" onClick={onClose}>{t("common.done", "Done")}</button>}</div>}
    </div>
  </Popover>;
}
