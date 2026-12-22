// An interactive page the AI made: it runs in the artifact sandbox at once,
// but reaches nothing, neither notes nor the network, until it is kept in a
// note or on Hearth, where its permissions are asked for as usual.
import { useMemo, useState } from "react";
import { ArtifactRunner } from "./artifact-runner";
import { KeepButtons, type CardTo } from "./ai-chart";
import { t } from "./i18n";

export default function AiArtifact({ title, source, to }: { title: string; source: string; to: CardTo }) {
  const [code, setCode] = useState(false);
  const answer = useMemo(() => {
    let records: unknown[] = [];
    return async ({ method, args }: { method: string; args: unknown[] }): Promise<unknown> => {
      if (method === "host.can-write") return false;
      if (method === "state.get") return { records, revision: "chat" };
      if (method === "state.append") { records = [...records, args[0]]; return { ...args[0] as object, revision: "chat" }; }
      throw new Error("Save this as a note or add it to Hearth first. Here it can reach nothing.");
    };
  }, [source]);
  return <article className="ai-artifact" aria-label={title}>
    <header><b>{title}</b></header>
    <ArtifactRunner source={source} title={title} autoRun onRequest={answer} />
    {code && <pre className="ai-artifact-code"><code>{source.slice(0, 40_000)}</code></pre>}
    <KeepButtons title={title} source={source} to={to}>
      <button type="button" className="secondary" aria-expanded={code} onClick={() => setCode(!code)}>{code ? t("ai.artifact.hideCode", "Hide the code") : t("ai.artifact.code", "Show the code")}</button>
    </KeepButtons>
  </article>;
}
