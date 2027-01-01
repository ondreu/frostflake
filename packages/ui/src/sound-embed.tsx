import "./embeds.css";
import { useEffect, useRef, useState, type ComponentProps, type ReactNode, type RefObject } from "react";
import { ExternalFile, useAttachmentUrl, useMediaProblem } from "./attachments";
import { clock } from "./embed-edit";
import { EmbedBar, FileRow, MediaFrame, useFileItems } from "./embed-frame";
import { useFileOpening } from "./file-opening";
import { Floating } from "./floating";
import { errorMessage, type FileKind, type NoteHost } from "./host";
import { Icon } from "./icons";
import { t } from "./i18n";
import { soundMenu } from "./sound-menu";
import { unstick } from "./unstick";
import { LASTING_LAYER } from "./use-canvas-glide";

// Sound and video in a note. Sound plays in its own row; a video keeps the
// platform's controls. What the platform cannot play stays a file.

type Props = { host: NoteHost; path: string; mime: string; open: (path: string) => void };

function SoundRow({ host, path, url, open, onFail }: Props & { url: string; onFail: () => void }) {
  const name = path.split("/").pop() ?? path;
  const audio = useRef<HTMLAudioElement>(null);
  usePlayerCare(audio);
  const [playing, setPlaying] = useState(false);
  const [at, setAt] = useState(0);
  const [length, setLength] = useState(NaN);
  const [speed, setSpeed] = useState(1);
  const again = useRef(0);
  const { items, problem, run } = useFileItems(host, path, open);
  const [refused, setRefused] = useState<string | null>(null);
  useEffect(() => { if (audio.current) audio.current.playbackRate = speed; }, [speed]);
  const toggle = () => {
    const player = audio.current;
    if (!player) return;
    setRefused(null);
    if (player.paused) void player.play().catch((error) => setRefused(errorMessage(error))); else player.pause();
  };
  const message = problem ?? refused;
  return <span className="file-row sound-row" contentEditable={false} data-sound={path}>
    <audio ref={audio} className="att-media" preload="metadata" src={url} onError={onFail}
      onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onEnded={() => setPlaying(false)}
      onTimeUpdate={(event) => setAt(event.currentTarget.currentTime)}
      onLoadedMetadata={(event) => {
        const player = event.currentTarget;
        // WebKitGTK now and then takes an Ogg file for one of no length, and knows better when it is asked again:
        // at once on an idle computer, on a busy one only after several times. Each takes a few milliseconds.
        if (player.duration === 0 && again.current++ < 20) { player.load(); return; }
        setLength(player.duration);
        player.playbackRate = speed;
      }}
      onDurationChange={(event) => setLength(event.currentTarget.duration)} />
    <button type="button" className="sound-play" aria-label={playing ? t("sound.pause", "Pause {name}", { name }) : t("sound.play", "Play {name}", { name })}
      onClick={toggle}><Icon name={playing ? "pause" : "play"} /></button>
    <span className="file-text">
      <button type="button" className="file-name" title={path} onClick={() => open(path)}>{name}</button>
      {message ? <small role="alert">{message}</small>
        : <input type="range" min={0} max={Number.isFinite(length) ? length : 1} step="any" value={at} disabled={!Number.isFinite(length)}
          aria-label={t("sound.position", "Position in {name}", { name })} aria-valuetext={clock(at)}
          onChange={(event) => { const next = Number(event.currentTarget.value); setAt(next); if (audio.current) audio.current.currentTime = next; }} />}
    </span>
    <small className="sound-time">{clock(at)} / {clock(length)}{speed !== 1 && ` · ${speed}×`}</small>
    <EmbedBar name={name} className="inline" items={soundMenu({ host, path, speed, setSpeed, file: items, run })} />
  </span>;
}

/** In WebKit a player that stands still is started again (unstick.ts), and one that is gone gives back its file and its memory at once; by itself WebKit keeps both until it next tidies up. */
function usePlayerCare(player: RefObject<HTMLMediaElement | null>) {
  useEffect(() => {
    const held = player.current;
    const leave = held && LASTING_LAYER ? unstick(held) : undefined;
    return () => {
      leave?.();
      if (!held) return;
      held.pause();
      held.removeAttribute("src");
      held.load();
    };
  }, [player]);
}

function Video(props: ComponentProps<"video">) {
  const video = useRef<HTMLVideoElement>(null);
  usePlayerCare(video);
  return <video ref={video} className="att-media" controls playsInline preload="metadata" onClick={(event) => event.stopPropagation()} {...props} />;
}

/**
 * The one player for a file of the vault, wherever it is shown: a row for
 * sound, the platform's own controls for a video. `problem` says why it does
 * not play; whoever shows it then offers another app.
 */
function usePlayer({ host, path, mime, open }: Props): { player: ReactNode; problem: string | null; loading: boolean } {
  const { url, error } = useAttachmentUrl(host, path, mime);
  const { message, onError, onLoaded } = useMediaProblem(host, path, mime, url);
  const { items } = useFileItems(host, path, open);
  const name = path.split("/").pop() ?? path;
  const player = !url ? null : !mime.startsWith("video/") ? <SoundRow host={host} path={path} mime={mime} url={url} open={open} onFail={onError} />
    : <Floating><MediaFrame name={name} buttons={[]} items={items}>
      <Video src={url} aria-label={name} onError={onError} onLoadedMetadata={onLoaded} />
    </MediaFrame></Floating>;
  return { player, problem: error ?? message, loading: !url };
}

/** Sound or a video in a note and in a canvas card. What does not play is a file, to open with another app. */
export function MediaEmbed(props: Props) {
  const { host, path, open } = props;
  const { player, problem, loading } = usePlayer(props);
  if (problem) return <FileRow host={host} path={path} open={open} note={problem} />;
  return loading ? <span className="file-row att-pending" style={{ minHeight: 58 }}>{path.split("/").pop() ?? path}</span> : player;
}

/** Sound or a video in its own tab, with the ways out of the app under it. */
export function MediaPage({ host, path, kind }: { host: NoteHost; path: string; kind: Extract<FileKind, { kind: "media" }> }) {
  const openFile = useFileOpening();
  const { player, problem, loading } = usePlayer({ host, path, mime: kind.mime, open: (next) => openFile({ path: next }) });
  return <div className="attachment-media">
    {problem ? <p role="alert">{problem}</p> : loading ? <p role="status">{t("attachments.loading", "Loading file…")}</p> : player}
    <ExternalFile host={host} path={path} kind={kind} compact />
  </div>;
}
