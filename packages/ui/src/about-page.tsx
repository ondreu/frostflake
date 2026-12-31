import { useEffect, useState } from "react";
import { changeLines, channelsFor, looksItself, RELEASES, startText, startUpdate, troubleText, updateHost, updateText, type UpdateHost } from "./app-update.ts";
import { t } from "./i18n";
import { Choice, Row, SetCard, Toggle, useSettings } from "./settings";
import { WelcomeScene, WelcomeSnow } from "./welcome-art";
import mark from "../../../assets/brand/frostflake.svg?raw";

const REPOSITORY = "https://github.com/ondreu/frostflake";
declare const __APP_VERSION__: string;
/** Put in by the build. */
const VERSION = typeof __APP_VERSION__ === "string" ? __APP_VERSION__ : "";
/** A new issue with a few headings to fill in; nothing about the person, the device or the notes goes along. */
const issue = (title: string, body: string) =>
  `${REPOSITORY}/issues/new?title=${encodeURIComponent(title)}&body=${encodeURIComponent(body)}`;
const BUG = issue("Bug: ", "**What happened**\n\n\n**What I expected**\n\n\n**How to make it happen again**\n\n1. \n\n**Where** (web, Linux, Android)\n\n" + (VERSION ? `**Version** ${VERSION}\n` : ""));
const FEATURE = issue("Idea: ", "**What I want to do**\n\n\n**What would help**\n\n");

/** The version this app has, how it gets the next one, and what is new. The same rows in every app; those it cannot offer are left out. */
function Updates({ on }: { on: UpdateHost }) {
  const [view, setView] = useState(on.view);
  const [saving, setSaving] = useState(false);
  const [waits, setWaits] = useState("");
  useEffect(() => { setView(on.view()); return on.watch(() => setView(on.view())); }, [on]);
  const { way, ready, phase } = view;
  const itself = looksItself(way);
  const start = () => {
    setSaving(true);
    setWaits("");
    void startUpdate(on).catch(() => troubleText("failed")).then((reason) => { setSaving(false); setWaits(reason); });
  };
  const news = ready?.notes ? { title: t("update.changesNext", "What is new in version {version}", { version: ready.version }), lines: changeLines(ready.notes) }
    : { title: t("update.changes", "What changed"), lines: changeLines(view.changes ?? "") };
  const channel = t("update.channel", "Update channel"), automatic = t("update.automatic", "Automatic updates");
  return <>
    <div aria-live="polite"><Row title={t("settings.about.updates", "Updates")} hint={saving ? t("update.saving", "Saving everything…") : waits || updateText(view)}>
      {!itself ? way !== "store" && way !== "own" && <a className="about-source-link" href={RELEASES} target="_blank" rel="noopener noreferrer">{t("update.releases", "Releases page")}</a>
        : ready && phase === "idle" ? <button type="button" className="primary" disabled={saving} onClick={start}>{startText(way)}</button>
          : <button type="button" className="secondary" disabled={phase !== "idle"} onClick={() => { setWaits(""); void on.look(); }}>{t("settings.about.updateCheck", "Check for updates")}</button>}
    </Row></div>
    {itself && on.choose && <Row title={automatic} hint={t("update.automaticHint", "Looks for a new version now and then, downloads it in the background and tells you.")}>
      <Toggle label={automatic} on={view.automatic} onChange={(next) => void on.choose!({ automatic: next })} />
    </Row>}
    {itself && way !== "flatpak" && on.choose && <Row title={channel} hint={t("update.channelHint", "Nightly brings every change the next day. Beta brings fewer, better tested versions.")}>
      <Choice label={channel} value={view.channel} options={channelsFor(view.channel)} onChange={(next) => void on.choose!({ channel: next })} />
    </Row>}
    <Row title={news.title} wide={news.lines.length > 0} hint={news.lines.length ? undefined : t("update.changesElsewhere", "The list of changes is on GitHub.")}>
      {news.lines.length > 0 && <ul className="about-changes">{news.lines.map((line, i) => <li key={i}>{line}</li>)}</ul>}
      <a className="about-source-link" href={`${REPOSITORY}/commits/main`} target="_blank" rel="noopener noreferrer">{t("update.changesAll", "All changes")}</a>
    </Row>
  </>;
}

/** For someone whose app moves unevenly: a file of times that tells where. Closed, since nobody else needs it. */
function Recorder() {
  const [trouble, setTrouble] = useState("");
  const name = t("movement.title", "Record how smoothly it moves");
  const start = () => {
    setTrouble("");
    void import("./movement-recorder").then(({ recordMovements }) => recordMovements(VERSION))
      .catch(() => setTrouble(t("movement.failed", "The recorder could not start.")));
  };
  return <details className="about-recorder">
    <summary>{t("settings.about.trouble", "Does something move unevenly?")}</summary>
    <SetCard><Row title={name} hint={trouble || t("movement.hint", "Press Record, then use the app for up to 30 seconds: open panels and menus, scroll. You get a text file with times to send us. It holds no text, names or paths.")}>
      <button type="button" className="secondary" onClick={start}>{t("movement.record", "Record")}</button>
    </Row></SetCard>
  </details>;
}

/** Settings → About: who the app is, and the way to its source and its issues. */
export function AboutPage() {
  const source = t("settings.about.source", "Source code"), bug = t("settings.about.bug", "Report a bug"), feature = t("settings.about.feature", "Suggest a feature");
  const { settings } = useSettings();
  const updates = updateHost();
  return <>
    {/* Behind the whole page; it stays while the page scrolls. */}
    <div className="about-scene" data-snow={settings.welcomeSnow}><WelcomeScene /><WelcomeSnow /></div>
    <section className="about-hero" aria-label={t("app.name", "Frostflake")}>
      <span className="about-mark" aria-hidden="true" dangerouslySetInnerHTML={{ __html: mark }} />
      <h3>{t("app.name", "Frostflake")}</h3>
      {VERSION && <p className="about-version">{t("settings.about.version", "Version {version}", { version: VERSION })}</p>}
      <p className="about-motto">{t("app.motto", "Preserve your thoughts. Crystallize your knowledge.")}</p>
    </section>
    <SetCard>
      {updates && <Updates on={updates} />}
      <Row title={source} hint={t("settings.about.sourceHint", "Everything Frostflake is made of, on GitHub.")}>
        <a className="about-source-link" href="https://github.com/ondreu/frostflake" target="_blank" rel="noopener noreferrer">{source}</a>
      </Row>
      <Row title={bug} hint={t("settings.about.issueHint", "Opens a public form on GitHub. Leave your notes and passwords out of it.")}>
        <a className="about-source-link" href={BUG} target="_blank" rel="noopener noreferrer">{bug}</a>
      </Row>
      <Row title={feature} hint={t("settings.about.featureHint", "Also public, on GitHub.")}>
        <a className="about-source-link" href={FEATURE} target="_blank" rel="noopener noreferrer">{feature}</a>
      </Row>
    </SetCard>
    <Recorder />
    <footer className="about-foot">
      <p>{t("settings.about.love", "Built with ❤️ in 🇪🇺")}</p>
      <p className="about-license">{t("settings.about.license", "License: AGPL-3.0-or-later")}</p>
    </footer>
  </>;
}
