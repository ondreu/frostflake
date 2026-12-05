# Design doc: all-in-one PKM v Rustu

Verze 0.1 · draft · určeno pro autora i pro implementačního agenta. Značky: ✅ rozhodnuto · ❓ otevřené (rozhodne autor) · 🔬 spike (ověřit prototypem před závazkem). Pracovní název produktu: TBD.

## 1. Cíl

Jedna aplikace pro poznámky, PKM a úkoly na všech platformách (Windows, macOS, Linux, iOS, Android, web). Vše nativně, bez pluginů. Opinionated výchozí nastavení, rychlost Rustu, hluboká AI integrace. Částečná kompatibilita s Obsidianem: vault lze otevřít v Obsidianu a nic se nerozbije.

Non-goals ve v1: plugin systém, souběžné psaní znak po znaku a sdílené kurzory, plná parita s pluginy Obsidianu (Dataview, Templater), vlastní formát poznámek, hostovaná služba třetí strany.

## 2. Principy

1. Soubory jsou pravda. Index, cache a embeddingy jsou odvozené a kdykoli smazatelné.
2. Round-trip bez ztráty: co appka nerozumí, zachová bajt po bajtu. Nedotčené bloky se nikdy nepřeformátují.
3. Obsidian-flavored Markdown je primární formát. HTML je záložní (zobrazit, nepsat).
4. Jedno jádro, jeden registr příkazů (vzor SolidCraft): GUI, ribbon, paleta příkazů, CLI, MCP i HTTP API spouštějí tytéž příkazy.
5. Jediný zapisovatel: všechny zápisy do vaultu jdou přes jádro (atomicky, s validací, s commitem do gitu). Platí pro GUI i pro agenta.
6. Nativní funkce místo pluginů, málo nastavení, rozumné výchozí hodnoty.
7. Ztráta dat je nejhorší bug. Každá změna formátu má golden a round-trip testy.
8. AI je občan první třídy, ale nikdy nemá víc práv, než dovolí uživatel.
9. Offline-first. Síť je volitelná.

## 3. Architektura

Cargo workspace:

- `core`: vault, model, index, registr příkazů
- `md`: parser Obsidian-flavored Markdownu s mapováním na zdrojové rozsahy
- `tasks`, `tables` (vzorce), `canvas` (JSON Canvas), `bases`, `graph`
- `search`: BM25 + vektory
- `history`: git
- `sync` (protokol, klient) a `server` (axum)
- `ai`: poskytovatelé, RAG, nástroje
- `cli`, `mcp`
- `app`: UI shell

Vrstvy: UI (desktop, mobil, web) → příkazy → jádro. Jádro se kompiluje nativně (desktop, mobil) a do WASM (web). Mobilní appky volají jádro přes Tauri nebo FFI.

## 4. UI stack ❓ OPEN-1 🔬

Problém: SolidCraft je v egui a wgpu, ale CAD nemá bohatý textový editor. Pro poznámkovou appku jsou nejtěžší místa WYSIWYG editor, IME (čeština), mobilní klávesnice a výběr textu, přístupnost a Excalidraw (je to React komponenta).

Doporučení: hybrid. Rust jádro + webview UI (Tauri 2 pro desktop i mobil, stejný frontend jako web). „Craft“ pocit: vlastní design systém, rychlé jádro a GPU/canvas vykreslování tam, kde to dává smysl (wiki graf, RAG graf, canvas).

Spike (max 2 týdny, před zbytkem): WYSIWYG editor (ProseMirror, např. Tiptap) s wikilinky, inline úkoly a tabulkou v Tauri na desktopu, Androidu a iOS. Kritéria: bajtově věrný round-trip markdownu, psaní s diakritikou bez zpoždění, výběr textu dotykem, poznámka 50 000 slov bez zasekávání, jádro ve WASM v prohlížeči. Fallback při neúspěchu: Dioxus (webview) se stejným jádrem. Čistě Rust UI zvážit jen pro grafové pohledy.

## 5. Editor ✅

Pravý WYSIWYG: uživatel edituje vykreslený dokument a markdown syntaxe není vidět (žádný live preview, který odkrývá zdroj pod kurzorem). Základ je ProseMirror (např. Tiptap) s vlastním schématem pro konstrukce ze sekce 7: wikilinky, embedy, callouty, inline úkoly, tabulky, canvas a Excalidraw jako bloky. Skrytá metadata (úkoly, vzorce) se zobrazují jako chipy.

Cenou WYSIWYG je věrnost round-tripu. Řešení: parser v Rustu vrací pro každý blok zdrojový rozsah, editor drží původní text bloku a při uložení ho vypíše beze změny, dokud ho uživatel neupraví. Přeformátuje se jen upravený blok, a to kanonickým serializérem s jednou pevnou podobou (odrážky, nadpisy, tabulky). Neznámé konstrukce jsou neprůhledné bloky, jejichž zdroj jde upravit. Zdrojový režim (surový markdown) je vždy po ruce. Funguje to jen s golden testy na reálném korpusu a spike v sekci 4 to musí ověřit jako první.

Ribbon (Office-like): záložky Domů, Vložit, Zobrazení, Úkoly, Tabulka, Kresba, Historie. Kontextové záložky se objeví podle kurzoru (Tabulka v tabulce). Každé tlačítko je příkaz z registru. Na mobilu se ribbon sbalí do spodní lišty. Režimy: WYSIWYG (výchozí) a zdroj (surový markdown).

## 6. Vault a úložiště ✅

Dva režimy:

- **Spravovaný** (výchozí): soubory uvnitř appky (desktop: app data, mobil: sandbox, web: OPFS), sync přes vlastní server nebo přímo mezi spárovanými zařízeními (P2P).
- **Externí vault**: libovolná složka kompatibilní s Obsidianem, sync libovolně (Syncthing, iCloud, Dropbox, git). Desktop a Android; iOS přes document picker s omezeními; web jen File System Access API (Chromium), volitelně.

Opinionated výchozí složky (`Daily/`, `Tasks/`, `Inbox/`, `Attachments/`), konfigurovatelné. Metadata appky v `.app/` (config, index, cache, embeddingy), v externím vaultu mimo git a sync.

Zápisy atomicky (temp soubor + rename). Externí změny detekovat watcherem a hashem. Soubor změněný mimo appku se nikdy nepřepíše bez kontroly hashe. Pozor na Unicode normalizaci názvů, case-insensitive souborové systémy a délku cest.

## 7. Formát: Obsidian-flavored Markdown ✅

Čtení i zápis: frontmatter YAML (properties), wikilinky `[[Poznámka]]`, `[[Poznámka|alias]]`, `[[Poznámka#Nadpis]]`, `[[Poznámka^blok]]`, embedy `![[...]]`, callouty, tagy, bloková ID `^id`, komentáře `%% %%`, GFM tabulky, fenced bloky, matematika, Mermaid, poznámky pod čarou. HTML se vykresluje sanitizovaně, ale appka ho nepíše.

Neznámé konstrukce se zachovají verbatim a zobrazí jako zdroj. Parser vrací zdrojové rozsahy, aby editace byly chirurgické. Testovací korpus: reálný Obsidian vault + vlastní edge cases. CI ověřuje, že načtení a uložení nedotčené poznámky je bajtově identické.

## 8. Úkoly ✅

Dva ekvivalentní tvary.

**a) Inline úkol** ve stylu pluginu Tasks s metadaty ve formátu Dataview inline polí:

`- [ ] Text [start:: 2026-12-05] [scheduled:: 2026-12-08] [due:: 2026-12-10] [priority:: high] [repeat:: every week] [id:: t8f3k]`

Pole podle formátu Dataview v pluginu Tasks: `created`, `start`, `scheduled`, `due`, `completion`, `cancelled`, `priority` (highest až lowest), `repeat`, `dependsOn`, `id` (ověřit proti aktuální dokumentaci pluginu Tasks). Interní model je nezávislý na serializaci a výchozí serializátor je Dataview `[klíč:: hodnota]`. Emoji formát pluginu Tasks se jen čte (volitelný import) a řádek s emoji se nepřepíše, dokud ho uživatel neupraví. V WYSIWYG se metadata zobrazují jako skryté chipy (datum, priorita, opakování), raw tokeny nejsou vidět. Klik na chip otevře editor, ve zdrojovém režimu je vidět vše.

**b) Úkol jako poznámka**: soubor `Tasks/Název.md` s frontmatterem (`type: task`, status, start, scheduled, due, priority, recurrence, project, tags, id, created) a tělem.

**Povýšení** (`task.promote`): vytvoří se soubor, metadata se přesunou do frontmatteru a inline řádek se nahradí `- [ ] [[Název]]`. V editoru vypadá řádek dál jako úkol s chipy (čtenými z frontmatteru), takže je změna bezešvá. V Obsidianu je to běžný checkbox s wikilinkem. Zdroj pravdy povýšeného úkolu je frontmatter poznámky. Zaškrtnutí kdekoliv aktualizuje frontmatter i znak checkboxu v odkazujících řádcích. Opačně `task.demote` (sloučení zpět).

**Opakování**: po dokončení se spočítá další výskyt (od termínu nebo od dokončení, jako v Tasks). Inline: vloží se nový řádek. Poznámka: data se posunou na místě a dokončení se zapíše do `completions:` ve frontmatteru. ❓ potvrdit.

**Dotazy**: nativní query engine nad indexem. Pro kompatibilitu čtení podmnožiny \`\`\`tasks bloků (not done, due before/after, sort, group, filtry podle cesty a tagu).

**Pohledy**: Dnes, Nadcházející, Inbox, Projekty, Board (Kanban), Kalendář, později Gantt. Dále závislosti, připomínky (lokální notifikace), rychlý záchyt (globální zkratka, widget) a data v přirozeném jazyce („zítra v 9“).

## 9. Tabulky a tabulkový pohled

Zdroj pravdy je validní GFM tabulka. Vzorce se zapisují přímo do buňky za vypočtenou hodnotu jako komentář `%% =SUM(B2:B3) %%`. Stejnou konvenci používá plugin `ondreu/markdown-spreadsheets` podle svého popisu v katalogu pluginů Obsidianu a podobně i Simple Table Formulas, takže převzetí syntaxe dává kompatibilitu zdarma. 🔬 Agent se má inspirovat aktuální verzí pluginu markdown-spreadsheets (kód, testy a dokumentace v repozitáři, ne starší README): gramatika vzorců, funkce, pravidla podmíněného formátování a způsob jejich uložení. Převzít syntaxi a chování, ne kód (plugin je MIT, licenci ověřit).

- Buňka obsahuje poslední vypočtenou hodnotu a za ní komentář se vzorcem, např. `22 140 %% =SUM(B2:B3) %%`. Obsidian komentář skryje, prohlížeč bez podpory `%%` ukáže číslo a za ním text vzorce. Appka vzorec přepočítává a hodnotu přepíše.
- Vzorec cestuje s buňkou: řazení, kopírování řádků i řádkové diffy v gitu fungují bez blokového ID a bez sidecar souboru.
- Podmíněné formátování, šířky a typy sloupců GFM nevyjádří. ❓ OPEN-2: kam je uložit. Možnosti: komentářový blok `%% sheet ... %%` pod tabulkou, nebo `.app/` (nepřenositelné). Doporučení: blok pod tabulkou. Kde přesně plugin ukládá svá pravidla formátování, jsem nezjistil, ověřit v repozitáři.

Grid pohled: klávesnice jako v tabulkovém procesoru, výběr, kopírování TSV, řazení a filtry (jen zobrazení), vzorce (A1 odkazy, rozsahy, SUM, AVG, COUNT, IF, LOOKUP, odkazy mezi tabulkami a na vlastnosti poznámek), podmíněné formátování, export CSV a XLSX. Omezení GFM zůstávají: hlavička vždy, jednořádkové buňky, zarovnání po sloupcích. Vzorcový engine je Rust knihovna, deterministická, bez sítě, s detekcí cyklů. Cíl v1: asi 2 000 řádků.

## 10. Bases a databázové pohledy

Podpora souborů `.base` (formát Obsidian Bases, YAML): čtení a zápis podmnožiny (filtry, vlastnosti, vzorce, pohledy tabulka, karty, seznam). 🔬 Spike: stáhnout aktuální specifikaci z dokumentace Obsidianu a postavit parser. Neznámé klíče zachovat. Naše rozšíření (Board, Kalendář) jako klíče, které Obsidian ignoruje. Stejný query engine slouží úkolům, Homepage i pohledům.

## 11. Canvas a kresby

**Canvas**: JSON Canvas (`.canvas`, otevřená specifikace jsoncanvas.org), uzly text, soubor, odkaz, skupina a hrany. Čtení a zápis beze ztráty neznámých polí. Nativní canvas editor vykreslovaný na GPU nebo canvas.

**Excalidraw**: integrovaný editor (komponenta s licencí MIT, což je další důvod pro webview UI). Nativní formát `.excalidraw` (JSON), import a export `.excalidraw.md` z pluginu Obsidianu best-effort. Embed `![[kresba.excalidraw]]` zobrazuje SVG. ❓ OPEN-3: ukládat vedle i `.svg` náhled pro zobrazení mimo appku?

## 12. Homepage

Opinionated úvodní obrazovka: timeline poznámek (nedávné, denní), dnešní a prošlé úkoly, kalendář týdne a měsíce, rychlý záchyt.

Konektory jsou vestavěné za traitem `Connector`. V1: kalendář přes ICS/CalDAV a Google Calendar (OAuth). Později e-mail, GitHub a další. Z události lze jedním příkazem vytvořit poznámku ze šablony (název, čas, účastníci, odkaz) s `event_uid` ve frontmatteru, aby nevznikaly duplicity. Tokeny v systémovém úložišti klíčů.

## 13. Git historie ✅

Spravovaný vault je git repozitář a historie je vestavěná funkce, ne plugin.

- **Auto-commit**: debounce při nečinnosti (výchozí 30 s) a při zavření nebo přepnutí poznámky. Zpráva generovaná, např. „edit: Poznámka.md“. Autor commitu označuje zdroj (uživatel vs. agent, např. Hermes), takže změny agenta lze filtrovat a hromadně vrátit.
- **UI**: historie poznámky (seznam verzí, diff po řádcích a slovech, náhled, obnovení verze), timeline celého vaultu, obnovení smazané poznámky přes git, volitelně blame.
- **Externí vault**: pokud už je git repozitář, appka necommituje bez výslovného souhlasu. Jinak nabídne inicializaci.
- `.app/` a velké binárky v ignore. Git LFS ve v1 ne.
- Git je historie a záloha, ne transport sync. Volitelně git remote jako záložní push. Synchronizace mezi zařízeními jde přes sync protokol (sekce 14).
- Implementace: 🔬 vyhodnotit `gix` (čisté Rust) vs `git2` (libgit2) včetně překladu pro iOS a Android. Za abstrakcí `History` trait, začít s tím, co funguje na všech cílech.
- Příkazy: `history.list`, `history.diff`, `history.restore`, `history.snapshot` (pojmenovaný bod).

## 14. Sync ✅

- **Sync přes server**: Rust (axum), self-host jedním binárem nebo Dockerem. Server uchovává verze a umožňuje synchronizaci i tehdy, když se jednotlivá zařízení připojují v různou dobu. Rozhraní `SyncBackend` nechává prostor pro další úložiště (WebDAV, S3, složka).
- **P2P sync**: přímá výměna verzí mezi spárovanými zařízeními, když jsou současně dostupná. Oba režimy sdílejí formát verzí a pravidla konfliktů. Pro web a mobil ověřit omezení přímého spojení, signalizaci, případný relay a dostupnost na pozadí. První ověření protokolu začne se serverem, P2P ověří stejný scénář následně.
- **Protokol v1**: souborový, s manifestem verzí, identifikátorem rodičovské revize a kontrolou obsahu hashem. Přenos lze obnovit, mazání má záznam typu tombstone. V režimu E2EE se soukromá část manifestu včetně hashů obsahu šifruje na klientovi.
- **Průběžná synchronizace v1**: po úspěšném místním zápisu se revize zařadí k odeslání. Editor průběžně ukládá po krátké pauze v psaní. Server oznamuje nové revize přes SSE (Server-Sent Events) přes HTTPS, s dlouhým dotazováním jako záložní variantou. Klienti nahrávají a stahují revize běžnými HTTPS požadavky. Při P2P si nové revize oznamují přímo. Po stažení klient aktualizuje čistou otevřenou poznámku i místní index. Oznámení v režimu E2EE nenese obsah ani soukromá metadata. Přílohy se přenášejí samostatně, aby nebrzdily běžné textové změny.
- **Odpojení a obnovení**: místní fronta zápisů přežije restart. Po opětovném připojení klient porovná stav a dožene revize včetně zmeškaných oznámení. Mobil a web synchronizují podle toho, kdy systém dovolí běh na pozadí, a stav dorovnají při návratu do aplikace. UI rozlišuje místní uložení, čekající přenos, dokončenou synchronizaci a konflikt.
- **Konflikty**: 3-way merge textu nad společným základem (verze ze sdílené historie). Rozpracovaný text v otevřeném editoru se při příjmu vzdálené revize zachová. Když sloučení selže, vznikne deterministická konfliktní kopie `Název (konflikt zařízení, datum).md`. Nic se nepřepisuje potichu.
- **Šifrování**: autentizované šifrované spojení v obou režimech. Pro vestavěný sync nového vaultu navrhujeme E2EE zapnuté ve výchozím stavu. Klient šifruje obsah poznámek, přílohy a soukromá metadata včetně názvů a cest. Sync server ukládá šifrované verze a údaje nezbytné pro přenos. Indexace a slučování probíhají na koncových zařízeních. Lokální formát Markdownu a externí synchronizace mají vlastní pravidla ochrany.
- **Volitelný režim bez E2EE**: explicitní nastavení pro celý vault. Přechod mezi režimy navrhnout jako migraci s jasným dopadem na přístup k obsahu a existující serverové kopie nebo zálohy. Šifrovaný transport platí i v tomto režimu.
- **Autentizace a klíče**: odvolatelné tokeny zařízení, párování kódem nebo QR. ❓ OPEN-4: výměna klíčů, způsob obnovy po ztrátě všech spárovaných zařízení, odebrání zařízení, rotace klíče a migrace existujícího vaultu.
- **Iris na NAS**: pokud má Iris nad obsahem hledat a zapisovat, potřebuje místní přístup k dešifrovaným datům v povolených složkách. NAS může na základě výslovného nastavení pro daný vault hostit důvěryhodný koncový uzel vedle služby pro ukládání šifrovaných verzí. Koncový uzel vynucuje složková oprávnění MCP, audit a běžná pravidla konfliktů. Případné kryptografické oddělení klíčů po složkách zůstává otevřené. Webový klient v režimu E2EE také odemyká obsah a indexuje v prohlížeči.

### Sdílení poznámky odkazem

- Vlastník vytvoří odkaz na jednu poznámku pro otevření v prohlížeči. Zvolí čtení nebo úpravy. Rozsah oprávnění zahrnuje sdílenou poznámku a výslovně vybrané přílohy. Odkazy v textu samy o sobě neudělují přístup k dalším poznámkám. Výchozí oprávnění je čtení.
- S heslem lze zvolit jednorázový přístup, časový limit nebo dobu platnosti bez omezení. Odkaz bez hesla má povinný časový limit a může být jednorázový. Vlastník může odkaz kdykoli odvolat. Po vypršení či odvolání skončí další čtení i ukládání přes tento odkaz včetně otevřených relací.
- Jednorázový odkaz se zneplatní po prvním úspěšném výslovném otevření poznámky. Příjemce dostane jednu časově omezenou relaci pro čtení nebo úpravy. Náhled odkazu v chatu a otevření stránky pro zadání hesla odkaz nespotřebují. Ověřit souběžné pokusy o použití a zachování rozepsané změny po konci relace.
- Čtení i úpravy sledují uložené revize sdílené poznámky. Příjemce s právem úprav ukládá vůči očekávané revizi. Souběžné změny použijí stejná pravidla konfliktů jako sync. Oznámení o nové revizi dorazí přes SSE.
- U vaultu s E2EE odkaz zpřístupní pouze klíč vyhrazený sdílené poznámce a vybraným přílohám. Obsah se dešifruje v prohlížeči příjemce. U odkazu s heslem chrání heslo i odemčení sdíleného klíče. Sdílení počítá s dosažitelnou webovou službou, zatímco párování vlastních zařízení může fungovat čistě přes P2P.

## 15. Vyhledávání, RAG a grafy

- **Fulltext**: BM25 (tantivy nebo SQLite FTS5, 🔬 vybrat podle nároků na mobilu). Hybridní dotaz = BM25 + vektory + rerank.
- **Sémantika**: chunkování podle nadpisů a bloků, embeddingy lokálně (ONNX nebo candle, malý vícejazyčný model, musí umět češtinu) nebo přes zvoleného poskytovatele. Vektorový index je odvozený, na každém zařízení zvlášť, nesyncuje se.
- **Wiki graf**: explicitní odkazy, tagy, backlinky. Layout (Barnes-Hut) v Rustu nebo WASM, vykreslení na GPU. Cíl 10 000 uzlů plynule, lokální graf kolem aktuální poznámky.
- **RAG graf**: sémantické hrany (top-k podobné poznámky a chunky nad prahem), shluky témat, volitelně extrakce entit pomocí LLM (opt-in). Přepínač nebo překryv s wiki grafem.
- Odpovědi AI citují zdroje (poznámka + blok), klik otevře místo.

## 16. AI a agentní rozhraní

- **Poskytovatelé**: Anthropic, OpenAI-kompatibilní, lokální (Ollama, llama.cpp). Klíče a modely nastavuje uživatel, žádná povinná cloud služba.
- **V appce**: postranní panel (chat nad vaultem) a inline akce (shrň, přepiš, extrahuj úkoly, navrhni odkazy), vždy jako návrh nebo diff k potvrzení.
- **Externí agenti (Hermes)**: tentýž registr příkazů vystavený jako CLI, MCP přes stdio (`app mcp`) a MCP přes streamable HTTP s tokenem. Hermes ho zapíše do `~/.hermes/config.yaml` v sekci `mcp_servers`. Čtení je povolené i přímo ze souborů, zápisy jdou přes jádro.
- **Oprávnění**: tokeny s rozsahem (složky, read, write, delete). Mazání a hromadné změny jen s potvrzením nebo přes frontu ke schválení. Limit rychlosti, audit log a git commity s autorem agenta.
- **Bezpečnost**: obsah poznámek, webů a e-mailů je nedůvěryhodný vstup (prompt injection). Nástroje nesmí z obsahu získat vyšší práva a destruktivní akce nikdy neběží automaticky.

## 17. Vzhled a UX

Reference vzhledu: screenshoty SolidCraftu v0.54.1 (hlavní okno, obrazovka Začátek, Předvolby), které má autor. Níže je popsáno, co z nich přebíráme. Screenshoty ukazují tmavý i světlý režim a z nich vychází náš výchozí tmavý a světlý motiv (viz Motivy).

**Okno a ribbon**

- Horní lišta: logo a název, domů, menu Soubor, uložit, zpět a vpřed, záložky dokumentů s tlačítkem +, vpravo nastavení, nápověda, nahlásit chybu a verze (u nás navíc stav synchronizace).
- Ribbon: řada záložek, aktivní záložka je plná modrá pilulka. Pod ní velká tlačítka s ikonou a popiskem, seskupená do skupin. Název skupiny je dole s rozbalovací šipkou. Vpravo pole Hledat příkazy se zkratkou (u nás Ctrl/Cmd+K).
- Vlevo od ribbonu je volič pracovního prostoru s modrým proužkem nahoře. U nás pracovní prostory: Psaní, Úkoly, Plánování, Graf a výzkum, Kresba.

**Panely a dialogy**

- Plovoucí panely se zaoblenými rohy, jemným stínem a úchytem k přetažení. Prohlížeč je strom s ikonou oka a vyhledáváním (u nás Soubory, Osnova, Backlinky). Dole je panel Historie s přehráváním a časovou osou kroků (u nás Git historie, sekce 13).
- Styl panelů je volba Plovoucí nebo Kompaktní. Rozvržení jsou pojmenované předvolby (Modelování, Načrt, Render, Kontrola, Klasické), uživatel si ukládá vlastní a vážou se na profil.
- Příkaz otevře malý dialog ukotvený vpravo: název, jednořádkový popis, pole se zaostřením (modrý rámeček) a tlačítka Zrušit a OK.
- Uprostřed dole je plovoucí lišta pohledu ve tvaru pilulky. U nás přepínání režimů editoru a ovládání grafu.

**Obrazovka Soubor (backstage)**

- Široké sytě modré levé menu se zkratkami v monospace písmu zarovnanými vpravo a odkazem Zpět na dokument (Esc).
- Vpravo velké karty akcí (Nový, Otevřít, Importovat), seznam Nedávné a galerie Ukázky s náhledy. U nás: nový vault, externí vault, import z Obsidianu, nedávné vaulty, ukázkový vault.

**Předvolby**

- Modální okno s vyhledáváním (Ctrl F), levou navigací po skupinách (Zobrazení, Práce, Vstup, Prodloužit), segmentovanými přepínači a zaškrtávátky, dole volba profilu. SolidCraft tu má i skupinu Asistent, u nás nastavení AI.

**Obecný charakter**

Tmavý režim: modrošedé pozadí, povrchy panelů o stupeň světlejší, jeden modrý akcent. Světlý režim: téměř bílé až světle šedé pozadí, bílé panely a karty s jemným šedým okrajem, tmavě modrý text a stejný modrý akcent. V obou režimech zůstává horní lišta tmavá a levé menu obrazovky Soubor sytě modré (v tmavém režimu tlumenější, ve světlém jasnější). Vybraná položka nebo karta má modrý rámeček a modrou výplň (ve světlém režimu světlou, v tmavém tmavou). Další barvy se používají jen s významem (osy X, Y, Z v ViewCube; u nás priorita a stav úkolů). Hustá, ale vzdušná bezpatková typografie, jemné okraje, zaoblené rohy, čeština jako výchozí jazyk UI. Všechno je dostupné klávesovou zkratkou nebo vyhledáním příkazu.

**Motivy ✅**

- Základ: výchozí tmavý a světlý motiv podle SolidCraftu (viz Obecný charakter), každý ve variantách podle akcentové barvy (modrá výchozí, dále zelená, fialová, oranžová, červená, růžová, tyrkysová). Akcent jemně ovlivní i odstín povrchů.
- Komunitní palety jako vestavěné motivy: Catppuccin (Latte, Frappé, Macchiato, Mocha), Dracula, dále Nord, Gruvbox, Solarized, Tokyo Night a Rosé Pine. Licence palet ověřit.
- Design tokeny jsou sémantické: povrch, zvýšený povrch, okraj, text, tlumený text, akcent, úspěch, varování, chyba, výběr, odkaz. K nim doménové tokeny: priority a stavy úkolů, barvy chipů, uzly a hrany grafů (wiki i RAG), zvýraznění hledání, barvy kódu. Motiv je soubor (TOML nebo JSON) s paletou a mapováním na tokeny.
- Vlastní motiv uživatel přidá souborem. Z pojmenované palety (jako u Catppuccin) se tokeny odvodí automaticky šablonou mapování a lze je ručně přepsat.
- Volba Podle systému přepíná dvojici motivů (např. Latte a Mocha). Akcent je nezávislý na motivu.
- Při načtení motivu se kontroluje kontrast (WCAG AA) a nečitelné kombinace se hlásí.
- Motiv platí všude: editor, tabulky, graf, canvas, Excalidraw (jeho světlý a tmavý režim se mapuje na motiv), kód, kalendář, web i mobil. Motiv a rozvržení panelů jsou součástí profilu nastavení.

UX: čeština a angličtina od začátku (i18n), přístupnost (klávesnice, kontrasty, čtečky obrazovky). Mobil: spodní lišta, gesta, rychlý záchyt.

## 18. Výkon a kvalita

Cíle: start desktopu pod 1 s, otevření poznámky pod 50 ms, psaní bez zpoždění (pod 16 ms na klávesu) v poznámce o 50 000 slovech, inkrementální indexace vaultu o 10 000 poznámkách pod 3 s po startu, vyhledávání pod 50 ms. Testy: round-trip korpus, property testy parserů, testy sync konfliktů, benchmarky v CI.

## 19. Fáze

- **Fáze 0, spiky (2 až 3 týdny)**: UI stack (OPEN-1), round-trip korpus a parser, serializace úkolů, výběr gitové knihovny. Výstup: ADR zápisy.
- **Fáze 1, jádro + CLI + MCP**: vault, parser, index, wikilinky a backlinky, inline úkoly + query, git auto-commit, BM25. Výstup: Hermes pracuje s vaultem přes MCP.
- **Fáze 2, desktop**: WYSIWYG editor, ribbon, úkoly (obě formy + povýšení), Homepage bez konektorů, historie v UI, wiki graf.
- **Fáze 3**: server, sync, web, spravovaný vault. Na verzovaný webový přístup naváže sdílení poznámky odkazem.
- **Fáze 4**: mobil (iOS, Android), notifikace, rychlý záchyt.
- **Fáze 5**: embeddingy, hybridní search, RAG chat, RAG graf.
- **Fáze 6**: tabulky se vzorci, Bases, JSON Canvas, Excalidraw, konektory kalendářů.

Definice hotovo pro každou fázi: funkce + testy + round-trip bez regresí + dokumentace.

## 20. Pravidla pro implementačního agenta

1. Před kódem přečti tento dokument. Změny architektury zapisuj jako ADR do `docs/decisions/`.
2. Nepřekračuj aktuální fázi. Věci z pozdějších fází jen jako rozhraní a traity.
3. Každý zápis do vaultu jde přes jádro. Žádné přímé zápisy z UI vrstvy.
4. Každá nová konstrukce formátu: parser + serializér + round-trip test + test na neznámé konstrukce.
5. Žádné `unwrap` ani `panic` v cestách se zápisem. Chyby vracet typované. Ztráta dat je blocker.
6. Malé commity, zelené CI (fmt, clippy, testy, benchmarky). Mobil a WASM se překládají v CI od fáze 0.
7. Nejasné nebo chybějící zapiš do Otevřených otázek, nehádej.
8. Nové závislosti preferuj udržované a permisivně licencované, každou zdůvodni v ADR.

## 21. Otevřené otázky

OPEN-1 UI stack · OPEN-2 uložení metadat tabulek · OPEN-3 SVG náhled kreseb · OPEN-4 párování, obnova a rotace klíčů E2EE, odebrání zařízení a migrace · OPEN-5 výchozí motiv a akcentová barva · název produktu · licence jádra a serveru a financování serveru · embeddingový model · verze a podmnožina Bases · chování opakujících se poznámkových úkolů · externí vault na iOS.
