import { useState } from "react";
import { updateLook, type UpdateAnswer } from "./app-update.ts";
import { t } from "./i18n";
import { mayLeave } from "./open-files";
import { Row, SetCard, useSettings } from "./settings";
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

/** The web app fetches new versions by itself; here a person can ask for one and start it. */
function Updates({ look }: { look: () => Promise<UpdateAnswer> }) {
  const [state, setState] = useState<UpdateAnswer | "idle" | "looking">("idle");
  const says = {
    idle: t("settings.about.updateHint", "New versions come by themselves. You can also look for one now."),
    looking: t("settings.about.updateLooking", "Looking for a new version…"),
    current: t("settings.about.updateCurrent", "You have the newest version."),
    new: t("settings.about.updateNew", "A new version is ready. Reload to start it."),
    failed: t("settings.about.updateFailed", "Could not look for a new version. Check your connection and try again."),
  }[state];
  return <div aria-live="polite"><Row title={t("settings.about.updates", "Updates")} hint={says}>
    {state === "new"
      ? <button type="button" className="primary" onClick={() => void mayLeave().then((leave) => { if (leave) location.reload(); })}>{t("app.reload", "Reload")}</button>
      : <button type="button" className="secondary" disabled={state === "looking"} onClick={() => {
        setState("looking");
        void look().then(setState, () => setState("failed"));
      }}>{t("settings.about.updateCheck", "Check for updates")}</button>}
  </Row></div>;
}

/** Settings → About: who the app is, and the way to its source and its issues. */
export function AboutPage() {
  const source = t("settings.about.source", "Source code"), bug = t("settings.about.bug", "Report a bug"), feature = t("settings.about.feature", "Suggest a feature");
  const { settings } = useSettings();
  const look = updateLook();
  return <>
    <section className="about-hero" data-snow={settings.welcomeSnow} aria-label={t("app.name", "Frostflake")}>
      <WelcomeScene /><WelcomeSnow />
      <span className="about-mark" aria-hidden="true" dangerouslySetInnerHTML={{ __html: mark }} />
      <h3>{t("app.name", "Frostflake")}</h3>
      {VERSION && <p className="about-version">{t("settings.about.version", "Version {version}", { version: VERSION })}</p>}
      <p className="about-motto">{t("app.motto", "Preserve your thoughts. Crystallize your knowledge.")}</p>
    </section>
    <SetCard>
      {look && <Updates look={look} />}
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
    <footer className="about-foot">
      <p>{t("settings.about.love", "Built with ❤️ in 🇪🇺")}</p>
      <p className="about-license">{t("settings.about.license", "License: AGPL-3.0-or-later")}</p>
    </footer>
  </>;
}
