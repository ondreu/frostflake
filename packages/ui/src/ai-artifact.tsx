// An interactive page the AI made: it runs in the artifact sandbox at once,
// but reaches nothing, neither notes nor the network, until it is kept as an
// artifact, in a note or on Hearth, where its permissions are asked for as usual.
import { useMemo, useState } from "react";
import { ArtifactRunner } from "./artifact-runner";
import { KeepButtons, type CardTo } from "./ai-chart";
import { previewData } from "./ai-card";
import { t } from "./i18n";

/** Answers for a page that is only shown: it can keep data while it is on the screen, and reaches nothing. */
function useShown(source: string) {
  return useMemo(() => {
    let records: unknown[] = [];
    return async ({ method, args }: { method: string; args: unknown[] }): Promise<unknown> => {
      if (method === "host.can-write") return false;
      if (method === "state.get") return { records, revision: "chat" };
      if (method === "state.append") { records = [...records, args[0]]; return { ...args[0] as object, revision: "chat" }; }
      throw new Error("Save this as an artifact or add it to Hearth first. Here it can reach nothing.");
    };
  }, [source]);
}

/** The page of an artifact that would be created, on its card: with made-up data, so it can be tried before Apply. */
export function ArtifactPreview({ title, source }: { title: string; source: string }) {
  const [code, setCode] = useState(false);
  const answer = useMemo(() => previewData(), [source]);
  return <div className="ai-artifact-try">
    {code ? <pre className="ai-artifact-code"><code>{source.slice(0, 40_000)}</code></pre> : <ArtifactRunner source={source} title={title} autoRun onRequest={answer} />}
    <button type="button" className="link" aria-expanded={code} onClick={() => setCode(!code)}>{code ? t("ai.artifact.hideCode", "Hide the code") : t("ai.artifact.code", "Show the code")}</button>
    {/frostflake\s*\.\s*(query|action)/.test(source) && !code && <small>{t("ai.artifact.madeUp", "Shown with made-up data.")}</small>}
  </div>;
}

export default function AiArtifact({ title, source, problem, to }: { title: string; source: string; problem?: string; to: CardTo }) {
  const [code, setCode] = useState(false);
  const answer = useShown(source);
  return <article className="ai-artifact" aria-label={title}>
    <header><b>{title}</b></header>
    <ArtifactRunner source={source} title={title} autoRun onRequest={answer} />
    {problem && <small className="ai-artifact-problem">{t("ai.artifact.problem", "The test run still found: {problem}", { problem })}</small>}
    {code && <pre className="ai-artifact-code"><code>{source.slice(0, 40_000)}</code></pre>}
    <KeepButtons title={title} source={source} to={to}>
      <button type="button" className="secondary" aria-expanded={code} onClick={() => setCode(!code)}>{code ? t("ai.artifact.hideCode", "Hide the code") : t("ai.artifact.code", "Show the code")}</button>
    </KeepButtons>
  </article>;
}
