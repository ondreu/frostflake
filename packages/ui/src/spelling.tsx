// Spelling for the open vault: which languages it is written in and the words
// it taught the app, in Settings → Editor, and the check itself (spell-check.ts).
import { useCallback, useEffect, useState } from "react";
import { errorMessage, type NoteHost } from "./host";
import { t } from "./i18n";
import { Icon } from "./icons";
import { setOwnSpelling } from "./own-spelling.ts";
import { Row, SetCard, useSettings } from "./settings";
import { dropBook } from "./spell-books.ts";
import { canMark, forgetLanguage, loadLanguage, startSpelling } from "./spell-check.ts";
import { SPELL_LANGUAGES, spellLanguage } from "./spell-languages.ts";
import { readSpelling, SPELLING_PATH, spellingText, type SpellSettings } from "./spell-words.ts";

const stored = (host: NoteHost) => host.readText(SPELLING_PATH).catch((problem: { code?: string; message?: string } | null) => {
  if (problem?.code === "not_found" || /not found/i.test(problem?.message ?? "")) return null;
  throw problem;
});

const CHANGED = "pkm-spelling";
/** What the vault keeps, and a change of it. Every place that shows it follows. */
function useSpelling(host: NoteHost, refresh: number) {
  const [spelling, setSpelling] = useState<SpellSettings>({ languages: [], words: [] });
  useEffect(() => {
    let live = true;
    const read = () => void stored(host).then((text) => { if (live) setSpelling((now) => { const next = readSpelling(text); return JSON.stringify(now) === JSON.stringify(next) ? now : next; }); }, () => {});
    read();
    window.addEventListener(CHANGED, read);
    return () => { live = false; window.removeEventListener(CHANGED, read); };
  }, [host, refresh]);
  const change = useCallback(async (next: (now: SpellSettings) => Partial<SpellSettings>) => {
    const before = await stored(host);
    await host.writeConfig(SPELLING_PATH, spellingText(before, next(readSpelling(before))));
    window.dispatchEvent(new Event(CHANGED));
  }, [host]);
  return { spelling, change };
}

/** The check while a vault is open. It loads nothing until a language is chosen. */
export function Spelling({ host, refresh, say }: { host: NoteHost; refresh: number; say: (message: string) => void }) {
  const { settings } = useSettings();
  const { spelling, change } = useSpelling(host, refresh);
  const languages = spelling.languages.filter((id) => spellLanguage(id)).join(" ");
  const words = spelling.words.join("\n");
  useEffect(() => {
    const engine = host.spelling;
    if (!engine || !settings.spellcheck || !languages || !canMark()) return;
    let stop = () => {}; let live = true;
    const ids = languages.split(" ");
    void Promise.allSettled(ids.map((id) => loadLanguage(engine, id))).then((loaded) => {
      if (!live) return;
      const there = ids.filter((_, index) => loaded[index].status === "fulfilled");
      // With one of the languages missing, all its words would be wrong.
      if (there.length < ids.length) { say(t("spelling.missing", "Spelling is not checked: the dictionary for {language} could not be loaded.", { language: spellLanguage(ids.find((id) => !there.includes(id))!)?.name ?? "" })); return; }
      stop = startSpelling(engine, { languages: there, words: words ? words.split("\n") : [] }, (word) =>
        void change((now) => ({ words: [...now.words, word] })).catch((problem) => say(errorMessage(problem))));
      setOwnSpelling(true);
    });
    return () => { live = false; stop(); setOwnSpelling(false); };
  }, [host, settings.spellcheck, languages, words, change]);
  return null;
}

/** Settings → Editor: the languages and the words of this vault. */
export default function SpellingSettings({ host, canWrite }: { host: NoteHost; canWrite: boolean }) {
  const { settings } = useSettings();
  const { spelling, change } = useSpelling(host, 0);
  const [working, setWorking] = useState("");
  const [problem, setProblem] = useState("");
  const engine = host.spelling;
  if (!engine || !canMark()) return null;
  const save = (next: (now: SpellSettings) => Partial<SpellSettings>) => change(next).catch((failure) => setProblem(errorMessage(failure)));
  async function add(id: string) {
    setProblem(""); setWorking(id);
    try {
      await loadLanguage(engine!, id);
      await change((now) => ({ languages: [...now.languages.filter((other) => other !== id), id] }));
    } catch (failure) { setProblem(errorMessage(failure)); } finally { setWorking(""); }
  }
  async function remove(id: string) {
    setProblem("");
    await save((now) => ({ languages: now.languages.filter((other) => other !== id) }));
    forgetLanguage(engine!, id);
    void dropBook(id);
  }
  const title = t("spelling.languages", "Languages of this vault");
  const chips = (items: { id: string; text: string; title?: string }[], onRemove: (id: string) => void) => <span className="chips">{items.map(({ id, text, title: more }) =>
    <span key={id} className="chip" title={more}>{text}{canWrite && <button type="button" className="chip-x" aria-label={t("common.removeNamed", "Remove {name}", { name: text })} onClick={() => onRemove(id)}><Icon name="x" /></button>}</span>)}</span>;
  return <SetCard title={t("spelling.title", "Spelling")}>
    <Row title={title} hint={settings.spellcheck ? t("spelling.languagesHint", "A word is right when any of them knows it. The dictionary is downloaded once from jsdelivr.net; nothing you write leaves this device.")
      : t("spelling.off", "“Check spelling” above is off.")}>
      <span className="spelling-languages">
        {chips(spelling.languages.map((id) => { const language = spellLanguage(id); return { id, text: language?.name ?? id, title: language && `${language.license}, ${(language.size / 1e6).toFixed(1)} MB` }; }), (id) => void remove(id))}
        {canWrite && <select aria-label={t("spelling.add", "Add a language")} value="" disabled={!!working} onChange={(event) => void add(event.currentTarget.value)}>
          <option value="">{working ? t("spelling.loading", "Downloading {language}…", { language: spellLanguage(working)?.name ?? "" }) : t("spelling.add", "Add a language")}</option>
          {SPELL_LANGUAGES.filter(({ id }) => !spelling.languages.includes(id)).map(({ id, name, size }) => <option key={id} value={id}>{name} ({(size / 1e6).toFixed(1)} MB)</option>)}
        </select>}
      </span>
    </Row>
    {spelling.words.length > 0 && <Row title={t("spelling.words", "Words you added")} hint={t("spelling.wordsHint", "The same on all your devices. A right click on an underlined word adds it.")}>
      {chips(spelling.words.map((word) => ({ id: word, text: word })), (word) => void save((now) => ({ words: now.words.filter((other) => other !== word) })))}
    </Row>}
    {problem && <p className="notice" role="alert">{problem}</p>}
  </SetCard>;
}
