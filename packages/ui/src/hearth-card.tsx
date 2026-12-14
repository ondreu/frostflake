import type { HearthCard } from "./hearth-types";
import type { NoteHost } from "./host";
import { ArtifactView } from "./artifact-view";
import { isTrustedHearthTemplate } from "./hearth-templates";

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
  frequentNotes?: readonly string[];
  selectedNotePath?: string;
  onOpenNote?: (path: string) => Promise<void> | void;
  onOpenTasks?: () => Promise<void> | void;
  onVaultChanged?: () => void;
};

export function HearthCardContent({
  host, card, source, visible = true, allowTemplateAutorun = false, frequentNotes,
  selectedNotePath, onOpenNote, onOpenTasks, onVaultChanged, onTemplateAutorun, ephemeralPermissions, onHeartbeat, onWatchdogTick,
}: HearthCardContentProps) {
  const templateId = typeof card.template === "string" ? card.template : undefined;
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
    visible={visible}
    templateId={template}
    allowTemplateAutorun={allowTemplateAutorun}
    onTemplateAutorun={onTemplateAutorun}
    ephemeralPermissions={ephemeralPermissions}
    onHeartbeat={onHeartbeat}
    onWatchdogTick={onWatchdogTick}
    frequentNotes={frequentNotes}
    selectedNotePath={selectedNotePath}
    onOpenNote={onOpenNote}
    onOpenTasks={onOpenTasks}
    onVaultChanged={onVaultChanged}
    titleOverride={card.title}
    profileOverride={profile}
    embedded
  />;
}
