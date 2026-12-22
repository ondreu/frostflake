// The "Create with AI" pages of the Add a card dialog.
import { useEffect, useMemo, useRef, useState } from "react";
import { ArtifactRunner } from "./artifact-runner";
import { cardAsks, makeCard, previewData } from "./ai-card";
import { destinationOf } from "./ai-config";
import { useAiSetup } from "./ai-settings";
import type { ChatTurn } from "./ai-providers";
import { Icon } from "./icons";
import { t } from "./i18n";

export default function HearthCreate({ close, onBack, parse, onAdd, busy, error }: {
  close: React.ReactNode; onBack: () => void;
  /** The same checks as an imported file. */
  parse: (source: string) => { title: string; error?: string };
  onAdd: (source: string) => void; busy: boolean; error: string | null;
}) {
  const { config } = useAiSetup();
  const [wish, setWish] = useState("");
  const [change, setChange] = useState("");
  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const [source, setSource] = useState<string | null>(null);
  const [working, setWorking] = useState(0);
  const [problem, setProblem] = useState("");
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  const answer = useMemo(() => previewData(), [source]);
  const card = useMemo(() => source === null ? null : { ...parse(source), asks: cardAsks(source) }, [source]);

  async function make(text: string) {
    if (!text.trim() || working) return;
    const asked: ChatTurn[] = [...turns, { role: "user", text: text.trim() }];
    controller.current = new AbortController();
    setWorking(1); setProblem("");
    try {
      const made = await makeCard(asked, controller.current.signal, (length) => setWorking(Math.max(1, length)));
      const checked = parse(made.source);
      if (checked.error) throw new Error(checked.error);
      setTurns([...asked, { role: "assistant", text: made.answer }]);
      setSource(made.source);
      setChange("");
    } catch (failure) {
      if ((failure as Error)?.name !== "AbortError") setProblem((failure as Error)?.message ?? t("hearth.create.failed", "The card could not be made. Try again."));
    } finally { setWorking(0); }
  }
  const status = working > 0 && <p className="hearth-create__status" role="status">{t("hearth.create.making", "Making the card…")}{" "}
    <button type="button" className="hearth-library__text-button" onClick={() => controller.current?.abort()}>{t("ai.stop", "Stop")}</button></p>;
  const alert = (problem || error) && <p className="hearth-library__alert" role="alert">{problem || error}</p>;
  const head = (title: string, text: string, back: () => void) => <header className="hearth-library__header">
    <button type="button" className="hearth-library__close hearth-library__back" aria-label={t("common.back", "Back")} onClick={back}><Icon name="chevron" /></button>
    <div><h2>{title}</h2><p>{text}</p></div>{close}
  </header>;

  if (source === null || !card) return <>
    {head(t("hearth.create.title", "Create with AI"), t("hearth.create.intro", "Say what the card should show. Only this text goes to {host}, none of your notes.", { host: destinationOf(config.baseUrl) }), onBack)}
    <form className="hearth-create" onSubmit={(event) => { event.preventDefault(); void make(wish); }}>
      <textarea rows={5} autoFocus aria-label={t("hearth.create.wish", "What the card should show")} value={wish} disabled={working > 0}
        placeholder={t("hearth.create.placeholder", "For example: tasks due this week, grouped by note, to tick off right there")} onChange={(event) => setWish(event.currentTarget.value)} />
      {alert}{status}
      <div className="hearth-create__actions">
        <button type="submit" className="hearth-library__primary" disabled={!wish.trim() || working > 0}>{t("hearth.create.make", "Make the card")}</button>
        <button type="button" className="hearth-library__secondary" onClick={onBack}>{t("common.cancel", "Cancel")}</button>
      </div>
    </form>
  </>;
  const again = () => { setSource(null); setTurns([]); setProblem(""); };
  return <>
    {head(card.title, t("hearth.create.preview", "A preview with made-up data. It is not on Hearth yet and has read nothing of yours."), again)}
    <div className="hearth-create__body">
      <div className="hearth-create__preview">
        <div className="hearth-create__live"><ArtifactRunner key={source} source={source} title={card.title} autoRun onRequest={answer} height={280} /></div>
        <div className="hearth-create__side">
          {card.asks.length > 0 ? <><b>{t("hearth.create.asks", "This card will ask to")}</b>
            <ul>{card.asks.map((ask) => <li key={ask.text}><Icon name={ask.icon} /><span>{ask.text}</span></li>)}</ul>
            <p>{t("hearth.create.answer", "You answer each one after you press Run in the card.")}{" "}
              {!card.asks.some((ask) => ask.icon === "link") && t("hearth.create.offline", "It asks for no internet access.")}</p></>
            : <p>{t("hearth.create.asksNothing", "This card reads nothing of yours and asks for no internet access.")}</p>}
          <details className="hearth-library__source"><summary>{t("hearth.create.code", "Show the card's code")}</summary><pre><code>{source.slice(0, 40_000)}</code></pre></details>
        </div>
      </div>
      <form className="hearth-create" onSubmit={(event) => { event.preventDefault(); void make(change); }}>
        <label>{t("hearth.create.different", "Want something different?")}
          <input value={change} disabled={working > 0} placeholder={t("hearth.create.differentHint", "For example: show only five, and today first")}
            onChange={(event) => setChange(event.currentTarget.value)} /></label>
        {alert}{status}
        <div className="hearth-create__actions">
          <button type="button" className="hearth-library__primary" disabled={busy || working > 0} onClick={() => onAdd(source)}>
            {busy ? t("common.adding", "Adding…") : t("hearth.library.addToHearth", "Add to Hearth")}</button>
          <button type="submit" className="hearth-library__secondary" disabled={!change.trim() || working > 0}>{t("hearth.create.change", "Change it")}</button>
          <span className="grow" />
          <button type="button" className="hearth-library__secondary" onClick={onBack}>{t("ai.change.discard", "Discard")}</button>
        </div>
      </form>
    </div>
  </>;
}
