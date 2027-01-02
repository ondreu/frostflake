import { useEffect, useState, type ComponentProps } from "react";
import type { HearthCard } from "./hearth-types";
import type { NoteHost } from "./host";
import { ArtifactView } from "./artifact-view";
import { followed } from "./hearth-link.ts";
import { t } from "./i18n";
import { isLateTemplate, isTrustedHearthTemplate, loadHearthTemplate, normalizeHearthTemplateSource } from "./hearth-templates";

const WHOLE_FILE = { kind: "file" } as const;

/** Runtime body for one Hearth artifact card; the shell owns layout and title chrome. */
export type HearthCardContentProps = {
  host: NoteHost;
  card: HearthCard;
  /** Source is supplied only for a session-only card with no saved file. */
  source?: string;
  visible?: boolean;
  /** Device-local insertion/seed eligibility, never read from layout JSON. */
  allowTemplateAutorun?: boolean;
  onTemplateAutorun?: () => void;
  /** Keep grants in memory for externally opened read-only cards. */
  ephemeralPermissions?: boolean;
  onHeartbeat?: () => void;
  onWatchdogTick?: () => void;
  onRest?: () => void;
  frequentNotes?: readonly string[];
  selectedNotePath?: string;
  onOpenNote?: (path: string) => Promise<void> | void;
  onOpenTasks?: () => Promise<void> | void;
  onVaultChanged?: () => void;
  onUndo?: ComponentProps<typeof ArtifactView>["onUndo"];
  refreshKey?: string | number;
};

/** A card whose source is a file of its own waits for it: until then nobody can say that the card is the app's. */
export function HearthCardContent(props: HearthCardContentProps) {
  const id = typeof props.card.template === "string" && !followed(props.card) ? props.card.template : undefined;
  const [, arrived] = useState(0);
  const [failed, setFailed] = useState(false);
  const late = isLateTemplate(id);
  useEffect(() => {
    if (!late) return;
    let live = true;
    setFailed(false);
    loadHearthTemplate(id).then(() => { if (live) arrived((count) => count + 1); }, () => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [id, late]);
  if (late) return failed ? <p className="hearth-card-status" role="alert">{t("hearth.cardNotLoaded", "This card could not load. Open Hearth again to try once more.")}</p>
    : <div className="artifact-runner"><p role="status" className="artifact-starting">{t("artifact.starting", "Loading card…")}</p></div>;
  return <HearthCardBody {...props} />;
}

function HearthCardBody({
  host, card, source: saved, visible = true, allowTemplateAutorun = false, frequentNotes,
  selectedNotePath, onOpenNote, onOpenTasks, onVaultChanged, onTemplateAutorun, ephemeralPermissions, onHeartbeat, onWatchdogTick, onRest, onUndo, refreshKey,
}: HearthCardContentProps) {
  const path = followed(card);
  const running = { visible, ephemeralPermissions, onHeartbeat, onWatchdogTick, onRest, frequentNotes, selectedNotePath, onOpenNote, onOpenTasks, onVaultChanged, onUndo, refreshKey };
  // The file itself, so an edit of the artifact is what the card runs next.
  if (path) return <ArtifactView host={host} path={path} selection={WHOLE_FILE} keepDrafts titleOverride={card.title} embedded {...running} />;
  const templateId = typeof card.template === "string" ? card.template : undefined;
  const source = saved === undefined ? undefined : normalizeHearthTemplateSource(templateId, saved);
  // When the shell supplied session source, verify it here before marking it
  // eligible. Persisted sources are rechecked again by ArtifactView after read.
  const verifiedTemplateId = source === undefined || isTrustedHearthTemplate(templateId, source)
    ? templateId
    : undefined;
  const template = verifiedTemplateId;
  const profile = card.profile === "preact-htm" ? "preact-htm" : "plain";
  return <ArtifactView
    host={host}
    hearthId={card.id}
    fallbackSource={source ?? ""}
    sessionOnly={source !== undefined}
    templateId={template}
    allowTemplateAutorun={allowTemplateAutorun}
    onTemplateAutorun={onTemplateAutorun}
    {...running}
    titleOverride={card.title}
    profileOverride={profile}
    embedded
  />;
}
