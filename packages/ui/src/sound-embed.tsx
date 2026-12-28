import { useEffect, useRef, useState } from "react";
import { useAttachmentUrl, useVideoProblem } from "./attachments";
import { clock } from "./embed-edit";
import { EmbedBar, FileRow, MediaFrame, useFileItems } from "./embed-frame";
import { errorMessage, type NoteHost } from "./host";
import { Icon } from "./icons";
import { t } from "./i18n";

// Sound and video in a note. Sound plays in its own row; a video keeps the
// platform's controls. What the platform cannot play stays a file.

const SPEEDS = [0.75, 1, 1.25, 1.5, 2];
type Props = { host: NoteHost; path: string; mime: string; open: (path: string) => void };

function SoundRow({ host, path, url, open, onFail }: Props & { url: string; onFail: () => void }) {
  const name = path.split("/").pop() ?? path;
  const audio = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [at, setAt] = useState(0);
  const [length, setLength] = useState(NaN);
  const [speed, setSpeed] = useState(1);
  const { items, problem } = useFileItems(host, path, open);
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
      onLoadedMetadata={(event) => { setLength(event.currentTarget.duration); event.currentTarget.playbackRate = speed; }}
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
    <EmbedBar name={name} className="inline" items={[
      { id: "speed", icon: "clock", label: t("sound.speed", "Speed"), items: SPEEDS.map((value) => ({
        label: `${value}×`, icon: value === speed ? "check" as const : undefined, run: () => setSpeed(value) })) },
      "-", ...items]} />
  </span>;
}

export function MediaEmbed({ host, path, mime, open }: Props) {
  const { url, error } = useAttachmentUrl(host, path, mime);
  const problem = useVideoProblem(host, path, url);
  const [failed, setFailed] = useState(false);
  const { items } = useFileItems(host, path, open);
  const name = path.split("/").pop() ?? path;
  if (error || failed || problem.message) return <FileRow host={host} path={path} open={open} note={error ?? problem.message ?? t("sound.cannotPlay", "This file cannot be played here")} />;
  if (!url) return <span className="file-row att-pending" style={{ minHeight: 58 }}>{name}</span>;
  if (!mime.startsWith("video/")) return <SoundRow host={host} path={path} mime={mime} url={url} open={open} onFail={() => setFailed(true)} />;
  return <MediaFrame name={name} buttons={[]} items={items}>
    <video className="att-media" controls playsInline preload="metadata" src={url} aria-label={name} onError={problem.onError}
      onClick={(event) => event.stopPropagation()} />
  </MediaFrame>;
}
