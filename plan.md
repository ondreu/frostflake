# Plán Rust PKM

Stav k 5. prosinci 2026. Tento soubor je pracovní paměť projektu. Při navázání začni sekcí **Další práce** a po ověřených změnách aktualizuj stav i další krok.

## Cíl

- **Znalostní báze.** Uživatel, Hermes a další agenti společně vytvářejí a upravují poznámky. Agenti zpracovávají větší dávky. Pro orientaci slouží RAG, jehož odpovědi odkazují na konkrétní místa v poznámkách.
- **Osobní práce.** Uživatel píše poznámky a deník, spravuje úkoly. Agenti sem také zapisují. Poznámky, deník i úkoly mohou odkazovat na znalostní zdroje, které k nim vedly.
- Obě vrstvy v prvním prototypu sdílejí vault, identitu poznámek, odkazy a index. Rozlišují je pohledy, metadata a oprávnění. Přístup k osobním složkám je samostatně nastavitelný pro každý agentní klient.
- Rust je pevné zadání. Cíle jsou Windows, macOS, Linux, Android, iOS a web. Desktop a MCP jsou rovnocenné vstupy. Mobil a web následují hned po prvním ověření společného scénáře.
- Projekt bude pod FOSS licencí. Konkrétní licence je otevřená.
- Externí Obsidian vault může upravovat Obsidian, jiný editor i synchronizace. Otevření a indexace provádějí pouze čtení z vaultu. Odvozená data jsou mimo něj. Výslovné úpravy zasahují jen cílovou poznámku. Při návrhu ukládání ověřit i změnu zvenčí mezi poslední kontrolou revize a dokončením zápisu.

## První milník

Na jedné syntetické sadě propojit obě vrstvy a oba vstupy. Hermes přes MCP najde podklad, založí či doplní 1–5 výzkumných poznámek s citacemi a přidá do denní poznámky checkbox s termínem a odkazem na zdroj. Uživatel otevře výsledek na desktopu, přejde mezi oběma vrstvami a upraví odstavec. Nové vyhledání agentovi vrátí aktuální místo s citací. Import URL a PDF může navázat na stejný postup. První dávka používá podklady v testovacím vaultu.

První implementační krok je malý kontrakt pro načtení poznámky, revizi a zápis jednoznačné změny. Hned na něj navážou jednoduchý MCP adaptér a desktopová obrazovka, aby se další návrh řídil oběma klienty. Pro vzdálený test má desktop i Iris pracovat nad stejným testovacím vaultem, například proti jedné běžící instanci jádra. Lokální a vzdálený test jsou dva různé ověřovací kroky. Synchronizace mezi dvěma lokálními kopiemi je samostatný milník.

### Podmínky ověření

- Po otevření a indexaci fixture se kontrolní součty všech vstupních souborů shodují a ve vaultu nepřibydou soubory. Testovaná data zahrnují diakritiku, frontmatter, wikilinky, komentáře, úkoly a neznámou inline syntaxi.
- Při úpravě odstavce zůstávají nedotčené bajty stejné. Pro konstrukci, kterou editor ještě neumí bezpečně upravit, je dostupný zdrojový režim.
- Po změně mimo aplikaci se zápis založený na staré revizi zastaví, rozepsaná změna se zachová a uživatel nebo agent dostane aktuální revizi. Stav se ověří scénářem, kdy se práce člověka a agenta překryje.
- Při založení se předem hledá ekvivalentní poznámka, i když se liší psaní názvu. Opakování téže dávky vede ke stejnému výsledku bez duplikátů. Výsledek identifikuje dokončené, přeskočené a odmítnuté položky, včetně důvodu konfliktu a dostupných revizí. Chybná položka je opravitelná samostatně.
- Vyhledání vrací stránkované úryvky, cestu, skóre a citaci vázanou na dokument, místo a revizi. Stav zápisu rozlišuje uložení a dokončení inkrementální indexace, takže agent ví, kdy hledá nad čerstvým obsahem. Starší citace se ověřuje proti dané revizi nebo se označí jako zastaralá. Automatickou identitu po přejmenování poznámky či přesunu bloku je potřeba ověřit zvlášť.
- První RAG experiment porovná fulltext a hybridní vyhledání na českých dotazech s diakritikou, skloňováním a parafrázemi. Vyhodnotí se správný úryvek, filtry, shluky duplicitních hitů a ověřitelné citace. Odpověď při nedostatku podkladů to výslovně přizná.
- Desktop a MCP projdou scénářem lokálně. Samostatný test ověří skutečného Hermese na NAS a dostupnost společného testovacího vaultu pro desktop.

## Technický směr k ověření

- Rust jádro vlastní model, práci s Markdownem, revize, vyhledávání a příkazy. Přístup k souborům je za rozhraním, aby desktop, mobil a web mohly využít své úložiště. Sdílené jádro pro prohlížeč je potřeba ověřit na WASM s relevantním rozsahem funkcí.
- Pro UI začít s Tauri 2, Reactem, TypeScriptem a ProseMirror přes Tiptap. Jeden frontend má jít sestavit samostatně pro web. Hned po základním scénáři ověřit české psaní, výběr textu a sestavení na Androidu a iOS. Ověřit i browserové úložiště na malé fixture. Desktopový prototyp může nejprve zpřístupnit zdrojový režim a potom WYSIWYG nad stejným rozhraním zápisu.
- Pro desktop a server vyzkoušet fulltext jako výchozí metriku pro RAG. Embeddingy a způsob řazení rozhodnout podle dotazů, které fulltext mine, a podle paměti a latence. Index je odvozený, takže úložiště indexu může být na platformách různé.
- Pracovní MCP kontrakt zahrnuje `search`, `get`, verzované vytvoření či změnu, výsledek dávky po položkách a `resolve_citation`. Použít strukturované výsledky, klíč opakování pro zápisy a krátké stránkované odpovědi. Pro již existující poznámku je podmínkou zápisu očekávaná revize. Rozpor revizí zachová oba podklady pro zobrazení rozdílu a pozdější sloučení.
- MCP klientům nabídnout při prototypování lokální stdio. Iris zmiňuje zkušenost se Streamable HTTP na NAS a problémy s Host hlavičkou, dostupností vlastní autentizační hlavičky a zkracováním velkých odpovědí. Brzy ověřit skutečného klienta Hermes pomocí `initialize`, `tools/list`, čtení, verzovaného zápisu se zpětným čtením a konfliktu. Pro test vybrat soukromý přístup k instanci a držet tajné údaje mimo URL, zdrojový kód a logy.
- Dlouhodobý design vychází z [původního návrhu](docs/design-draft.md). Položky návrhu včetně označených rozhodnutí lze měnit. První milník odkládá vlastní synchronizaci, pokročilé úkoly, tabulky, Bases, kresbu, grafy a kalendářové konektory.

## Další práce

1. Před nasazením úprav do externího vaultu ověřit bezpečné zachování externí verze při souběhu až do okamžiku nahrazení souboru. Vyřešit případ, kdy externí editor zapíše po poslední kontrole revize. Ověřit také vlastnictví, rozšířená oprávnění a chování na cílových souborových systémech. Při ověřování prototypu používat externí vault jen pro čtení a zápisy zkoušet na testovacích datech.
2. Se skutečnou Iris projít stejný scénář nad dohodnutou testovací instancí. Podle výsledku upravit kontrakt a připravit první RAG vyhodnocení a mobilní a webový spike.

## První kontrakt dávky a vyhledávání

Konzultace s Iris v tématu `rust-pkm-product-plan` doporučila společné typy v Rustu, JSON Schema odvozené z těchto typů a tenké adaptéry pro Tauri a MCP. Stávající `read_note` poskytuje zdroj a revizi pro přípravu cílené úpravy. Prototyp využije stejnou syntetickou sadu v obou klientech.

### Dávka

- `apply_batch` přijímá klientské `batch_id` a 1–5 položek. Položka má `item_id` jedinečné v dávce, relativní `path`, volitelné zdrojové citace a buď `create` se zdrojem Markdown, nebo `edit` s `expected_revision`, `start_byte`, `end_byte` a náhradou. Úprava denního checkboxu používá stejný verzovaný `edit`. Zápis vyžaduje `--allow-write`. Před prvním zápisem se ověří struktura celé dávky, včetně jedinečnosti ID. Položky se pak vyhodnotí sekvenčně v zadaném pořadí.
- Výsledek vrací `batch_id` a výsledky položek v původním pořadí. Každá položka uvádí `item_id`, cestu, stav `applied`, `skipped` nebo `rejected` a podle výsledku revize a důvod. `equivalent_exists` uvádí cestu a revizi nalezené poznámky, `conflict` dostupnou očekávanou a aktuální revizi. Dodané citace se ověří před zápisem položky. Konflikt jedné položky dovolí pokračovat s ostatními. Stav dávky je `completed`, když všechny položky proběhly nebo byly přeskočeny, `partial` při kombinaci s odmítnutím a `rejected`, pokud se odmítly všechny položky. Chybný počet položek nebo neplatné identifikátory vrátí `invalid_batch` před prvním zápisem. Opravenou položku klient pošle samostatně v nové dávce.
- Desktop a MCP používají pro jeden vault zámek sdílený mezi procesy a trvalý záznam v SQLite v aplikačních datech mimo vault. Záznam obsahuje otisk celé dávky, stavy položek a před zápisem souboru také cílovou cestu, výchozí podmínku a očekávanou výslednou revizi. Položka se potvrdí po uložení souboru a synchronizaci změny na disk. Obnovení po přerušení nejprve porovná revizi souboru s očekávaným výsledkem. Shoda potvrdí provedení, splněná výchozí podmínka umožní znovu provést zápis a jiný stav vrátí konflikt. Potom pokračují zbývající položky. Opakování ukončené dávky vrátí uložený výsledek včetně dřívějších konfliktů. Stejné `batch_id` s jinými vstupy vrátí `idempotency_key_reuse`.
- Při vytvoření začít stejnou cestou a ekvivalentním názvem souboru v cílové složce. Použít NFC, Unicode case folding, ořez a sjednocení mezer se zachováním diakritiky. Více shod vrátit jako nejednoznačnost. Vyhledání shody i vytvoření spadají pod tentýž zámek. Samotné vytvoření musí odmítnout přepsání cíle i při souběhu s externím procesem. Aliasy z frontmatteru a hledání napříč složkami přijdou po ověření tohoto scénáře.

### Vyhledávání a citace

- `search` dostává dotaz, volitelný filtr relativní složky, limit 1–20 s výchozí hodnotou 10 a kurzor. Vrací krátké úryvky, cestu, skóre a citaci `{path, revision, start_byte, end_byte, quote_sha256}`. Rozsah citace používá hranice UTF-8 ve zdrojovém Markdownu. Pořadí určuje sestupně skóre a při shodě vzestupně cesta a začátek úryvku. Kurzor je vázaný na dotaz, filtr a otisk prohledávané kolekce. Změna mezi stránkami vrátí `cursor_expired` a klient může začít znovu od první.
- První implementace pro malou fixture hledá čtením aktuálních snímků. Další hledání po úspěšném zápisu najde novou revizi i ze druhého procesu. `resolve_citation` ověří revizi, rozsah i otisk a vrátí přesný citovaný text. Změněnou revizi označí `stale`. Přesun citací mezi revizemi se ověří samostatně. Až se přidá odvozený index, odpověď zápisu uvede, jestli je uložená revize už dohledatelná, a čerstvé hledání musí mít výslovný stav pro případ zpoždění indexu.

### Scénář ověření

1. Přes MCP vyhledat český podklad, rozbalit citaci a odeslat dávku se založením výzkumné poznámky a doplněním denního checkboxu. Přidat jednu úpravu se starou revizí, aby byla vidět chyba vedle úspěšných položek.
2. Na desktopu nové položky ihned najít. Odeslat tutéž dávku druhým klientem, zopakovat ji po restartu a porovnat strukturované výsledky, stejné revize, jeden checkbox, jeden výzkumný soubor a shodné bajty mimo schválené změny. Zahrnout přerušení po uložení souboru a před potvrzením položky v záznamu. Opravit odmítnutou položku samostatně. Zopakovat s opačným pořadím klientů.
3. Na desktopu ručně změnit nalezený odstavec. Přes MCP ověřit nový úryvek s platnou citací a zastaralý stav předchozí citace. Na 25 shodách ověřit stránky o 10, 10 a 5 výsledcích a po změně kolekce ověřit vypršení kurzoru. Zahrnout českou diakritiku a emoji na hranicích rozsahu i pokus o duplicitní vytvoření s ekvivalentním názvem.

## Stav

- První konzultace s Iris pokryla dávku 1–5 poznámek, dohledatelné citace, přepisy s člověkem, osobní denní poznámku a ověření transportu z NAS.
- `pkm-core` obsahuje UTF-8 snímek poznámky, SHA-256 revizi a editaci bajtového rozsahu podmíněnou revizí. `pkm-vault-fs` přidává nativní čtení a podmíněné nahrazení existující Markdown poznámky. Používá operace vztažené k otevřenému adresáři přes `cap-std`, zákaz průchodu přes symbolické odkazy přes `cap-fs-ext` a dočasný soubor vedle cíle přes `cap-tempfile`. Celý zápis se serializuje v procesu, přičemž po přípravě nového souboru znovu ověří revizi na disku.
- Na Linuxu prošlo deset testů, Clippy a kontrola formátování. Syntetický vault po otevření a čtení zachoval názvy i bajty všech souborů včetně `.obsidian`. Při zápisu se mění jen požadovaný rozsah. Testy pokrývají souběh dvou požadavků v procesu i externí změnu po přípravě dočasného souboru. `cargo check` prošel také pro Windows, macOS, Android a iOS. Pro WASM prošlo `pkm-core`. Běh na ostatních platformách zbývá ověřit.
- `pkm-mcp` používá Rust SDK `rmcp` a lokální stdio. `read_note` vrací zdroj a revizi. `edit_note` je dostupný jen s `--allow-write`, přijímá rozsah v bajtech UTF-8 a při zastaralé revizi vrací strukturovaný konflikt. Zápis ověřovat na syntetickém vaultu. Smoke test přímo na Linuxu i v Dockeru ověřil inicializaci MCP 2025-11-25, režim čtení, zápis, zpětné čtení a zachování změny mimo MCP.
- Iris ověřila spouštění podprocesů přes stdio uvnitř svého kontejneru. Docker klient tam je, spojení s daemonem z kontejneru dostupné nebylo. Na Linux laptopu našla Podman a grafickou relaci s WebKitGTK 4.1. Skutečný běh z prostředí Iris a sestavení Tauri jsou samostatné kroky ověření.
- Ověření commitu `b55f8f9` na Linux laptopu: rootless Podman image postavil a celý `scripts/smoke_mcp.py` prošel nad syntetickým dočasným vaultem přes `--userns=keep-id` a bind mount s `:Z`. Ověřeny byly inicializace MCP, režim jen pro čtení, zápis, zpětné čtení i konflikt po externí změně.
- Stejná binárka `pkm-mcp` byla exportována z testovacího image a spuštěna přímo v kontejneru na NAS. Její SHA-256 se shodoval s binárkou v image a celý smoke test prošel i zde.
- Vlastní jednorázový handshake přes Hermes nebyl proveden: `hermes mcp test` umí jen již nakonfigurovaný server a konfigurace zůstala beze změny. MCP handshake byl ověřen smoke klientem. Testovací image, kontejner i dočasné soubory byly uklizeny.
- `apps/desktop` obsahuje první obrazovku v Tauri 2, Reactu a TypeScriptu. Otevírá poznámku podle relativní cesty a mění vybraný rozsah přes stejné `pkm-core` a `pkm-vault-fs` jako MCP. Nativní sestavení a test okna proběhly v Linux kontejneru s WebKitGTK a Xvfb. Při otevření se bajty poznámky nezměnily. Úprava výběru myší zachovala ostatní bajty včetně BOM a CRLF. MCP změnu přečetlo a doplnilo stejnou poznámku. Desktop odmítl uložit ze staré revize, po načtení aktuální revize zachoval návrh a uložil jej do znovu vybraného rozsahu.
- `pkm-core` obsahuje společné typy kontraktu a vyhledávání v aktuálních UTF-8 snímcích. `pkm-vault-fs` přidává čtení složek, ověření citací a dávku se zámkem a SQLite záznamem mimo vault. Novou poznámku zveřejní atomicky bez přepsání existujícího cíle. Volby pro sdílený stav a příkazy `search`, `resolve_citation` a `apply_batch` používají jak MCP, tak Tauri.
- Prošlo 12 testů Rust workspace, Clippy, kontrola formátování, dva testy desktopového výběru, sestavení frontendu, nativní sestavení Tauri a oba MCP smoke testy. Testy pokryly obnovu po přerušení po zápisu, změnu zvenčí mezi přerušením a obnovou, souběžné založení ekvivalentní poznámky, samostatnou opravu položky a stránkování 10/10/5 s vypršením kurzoru. Nativní desktop v Xvfb a lokální MCP vrátily shodný výsledek dávky v obou pořadích. Uložily jediný checkbox a výzkumný soubor. Zbývající bajty denní poznámky se shodovaly a desktop ihned našel vytvořený úryvek. Po ruční úpravě výzkumné poznámky v desktopu MCP našlo nový text a označilo předchozí citaci jako zastaralou.

- Na Linuxu prošlo všech deset testů `pkm-vault-fs` včetně nové regrese pro zpřísnění práv po přípravě dočasného souboru. Zápis se odmítl a původní bajty i nová práva zůstaly zachované. Souběh mezi poslední kontrolou a nahrazením souboru zůstává otevřený.

## Ověření desktopu

Desktop má vlastní Cargo workspace, aby sestavení MCP nevyžadovalo závislosti grafické aplikace. Na Linuxu desktop potřebuje vývojové knihovny WebKitGTK 4.1 a systémový kompilátor. Na Debianu je poskytují balíčky `libwebkit2gtk-4.1-dev`, `pkg-config` a `build-essential`. Pro běh je potřeba grafická relace.

Z kořene repozitáře s Node.js 24 a Rustem 1.100.1:

```sh
npm --prefix apps/desktop ci
npm --prefix apps/desktop run build
node --test apps/desktop/tests/selection.test.ts
cargo +1.100.1 build --locked --features custom-protocol \
  --manifest-path apps/desktop/src-tauri/Cargo.toml
```

Spusť `apps/desktop/src-tauri/target/debug/pkm-desktop /cesta/k/vaultu`. Výchozí režim je pouze pro čtení. Pro ověření zápisu přidej `--allow-write` a použij syntetický vault. Otevři existující poznámku, v poli Markdown vyber rozsah, zadej náhradu a ulož ji. Po změně poznámky zvenčí musí editor odmítnout zápis ze starého snímku. Po načtení aktuální verze znovu vyber rozsah a pokračuj s původním návrhem náhrady.

Pro dávkový zápis přidej v obou klientech `--allow-write --batch-state /cesta/k/aplikačním-datům`. Oba procesy musí používat stejnou kanonickou cestu k testovacímu vaultu a stejný existující lokální adresář aplikačních dat mimo něj. V desktopu se zobrazí sekce **Dávkový zápis**, do které lze vložit stejný JSON požadavek jako do MCP `apply_batch`. Hledání je dostupné i v režimu čtení.

## Ověření MCP

Smoke test si vytvoří dočasný vault a sám ho uklidí.

```sh
cargo build --locked -p pkm-mcp
python3 scripts/smoke_mcp.py target/debug/pkm-mcp '{vault}'
python3 scripts/smoke_workflow.py target/debug/pkm-mcp
```

Docker obraz spouští MCP přes stdio a nepotřebuje síťový port. Pro stejný test přes Docker nebo Podman použij dočasný bind mount s uživatelem, který k němu má přístup.

```sh
docker build -t pkm-mcp:smoke .
python3 scripts/smoke_mcp.py docker run --rm -i --user "$(id -u):$(id -g)" \
  -v '{vault}:/vault:Z' pkm-mcp:smoke /vault
```

Při použití vlastní důvěryhodné CA pro crates.io předá `--secret id=cargo_ca,src=/cesta/k/ca.pem` certifikát pouze sestavovacímu kroku. Pro rootless Podman může být potřeba `--userns=keep-id`.
