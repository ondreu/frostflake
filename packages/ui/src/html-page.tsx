// A plain .html file: shown as the page it is, with its source one press away.
// Its scripts run only after the user allows it, as an artifact's do: in the
// artifact sandbox, with the same questions for everything they ask for.
import { useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { parseArtifactHtml } from "./artifact-dom";
import { hasArtifactPermission, revokeAllArtifactPermissions, subscribeArtifactPermissions } from "./artifact-permissions";
import { ArtifactRuntimeContext, ArtifactView } from "./artifact-view";
import { TextView, baseName } from "./attachments";
import { errorMessage, type NoteHost } from "./host";
import { htmlPageDocument } from "./html-page-document.ts";
import { t } from "./i18n";

export default function HtmlPage({ host, path, title, onOpenNote, onOpenTasks, onChanged }: {
  host: NoteHost; path: string; title?: ReactNode;
  onOpenNote: (path: string) => Promise<void> | void; onOpenTasks: () => void; onChanged: () => void;
}) {
  const { vaultKey, refresh } = useContext(ArtifactRuntimeContext);
  const [shown, setShown] = useState<"page" | "source">("page");
  const [source, setSource] = useState<string | null>(null);
  const [problem, setProblem] = useState("");
  useEffect(() => {
    let live = true;
    host.readText(path).then((text) => { if (live) { setSource(text); setProblem(""); } },
      (error) => { if (live) { setSource(null); setProblem(errorMessage(error)); } });
    return () => { live = false; };
  }, [host, path, refresh]);
  const [, setGrants] = useState(0);
  useEffect(() => subscribeArtifactPermissions(() => setGrants((count) => count + 1)), []);
  const allowed = !!vaultKey && hasArtifactPermission(vaultKey, path, "run");
  const page = useMemo(() => source === null ? null : htmlPageDocument(source), [source]);
  const scripts = useMemo(() => source !== null && parseArtifactHtml(source).scripts.length > 0, [source]);
  const still = page !== null && <iframe className="html-page-frame" sandbox="" srcDoc={page} title={baseName(path)} referrerPolicy="no-referrer" />;
  const choices = [["page", t("htmlPage.page", "Page")], ["source", t("htmlPage.source", "Source")]] as const;
  return <div className="artifact-page html-page">
    <header className="note-header" data-path={path}>
      <h1>{title}</h1>
      {scripts && allowed && shown === "page" && <button type="button" className="ghost" onClick={() => revokeAllArtifactPermissions(vaultKey!, path)}>
        {t("htmlPage.stop", "Stop scripts")}</button>}
      <div className="seg" role="group" aria-label={t("htmlPage.show", "Show as")}>
        {choices.map(([name, label]) => <button key={name} type="button" aria-pressed={shown === name} onClick={() => setShown(name)}>{label}</button>)}
      </div>
    </header>
    {problem && <p className="notice" role="alert">{problem}</p>}
    {shown === "source" && <div className="artifact-page-body html-page-source"><TextView key={refresh} host={host} path={path} language="html" /></div>}
    {/* The page stays while its source is shown: where it was scrolled to, what runs in it, and its steps in the phone's Back. */}
    <div className="artifact-page-body html-page-shown" inert={shown !== "page"}>
      {!scripts || !host.readArtifact ? still
        : <ArtifactView host={host} path={path} selection={{ kind: "file" }} embedded sessionOnly titleOverride={baseName(path)}
          idle={{ text: t("htmlPage.scripts", "This page's scripts are not running. If you allow them, they run in the artifact sandbox: without the page's own style sheet, and asking before they use anything in your vault."),
            run: t("htmlPage.run", "Run scripts"), still }}
          onOpenNote={onOpenNote} onOpenTasks={onOpenTasks} onVaultChanged={onChanged} />}
    </div>
  </div>;
}
