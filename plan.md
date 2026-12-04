# Plán Rust PKM

Stav k 4. prosinci 2026. Tento soubor je pracovní paměť projektu. Při navázání začni sekcí **Další práce** a po ověřených změnách aktualizuj stav i další krok.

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

1. Připojit minimální desktopovou obrazovku ke stejnému modelu a souborové vrstvě jako MCP. Pro obě rozhraní ověřit ruční změnu, opakování dávky a zohlednění změny ve vyhledávání.
2. Před nasazením úprav do externího vaultu ověřit bezpečné zachování externí verze při souběhu až do okamžiku nahrazení souboru. Vyřešit případ, kdy externí editor zapíše po poslední kontrole revize. Ověřit také vlastnictví, rozšířená oprávnění a chování na cílových souborových systémech. Při ověřování prototypu používat externí vault jen pro čtení a zápisy zkoušet na testovacích datech.
3. Se skutečnou Iris projít stejný scénář nad dohodnutou testovací instancí. Podle výsledku upravit kontrakt a připravit první RAG vyhodnocení a mobilní a webový spike.

## Stav

- První konzultace s Iris pokryla dávku 1–5 poznámek, dohledatelné citace, přepisy s člověkem, osobní denní poznámku a ověření transportu z NAS. Implementace a praktické ověření jsou v dalších krocích.
- `pkm-core` obsahuje UTF-8 snímek poznámky, SHA-256 revizi a editaci bajtového rozsahu podmíněnou revizí. `pkm-vault-fs` přidává nativní čtení a podmíněné nahrazení existující Markdown poznámky. Používá operace vztažené k otevřenému adresáři přes `cap-std`, zákaz průchodu přes symbolické odkazy přes `cap-fs-ext` a dočasný soubor vedle cíle přes `cap-tempfile`. Celý zápis se serializuje v procesu, přičemž po přípravě nového souboru znovu ověří revizi na disku.
- Na Linuxu prošlo deset testů, Clippy a kontrola formátování. Syntetický vault po otevření a čtení zachoval názvy i bajty všech souborů včetně `.obsidian`. Při zápisu se mění jen požadovaný rozsah. Testy pokrývají souběh dvou požadavků v procesu i externí změnu po přípravě dočasného souboru. `cargo check` prošel také pro Windows, macOS, Android a iOS. Pro WASM prošlo `pkm-core`. Běh na ostatních platformách zbývá ověřit.
- `pkm-mcp` používá Rust SDK `rmcp` a lokální stdio. `read_note` vrací zdroj a revizi. `edit_note` je dostupný jen s `--allow-write`, přijímá rozsah v bajtech UTF-8 a při zastaralé revizi vrací strukturovaný konflikt. Zápis ověřovat na syntetickém vaultu. Smoke test přímo na Linuxu i v Dockeru ověřil inicializaci MCP 2025-11-25, režim čtení, zápis, zpětné čtení a zachování změny mimo MCP.
- Iris ověřila spouštění podprocesů přes stdio uvnitř svého kontejneru. Docker klient tam je, spojení s daemonem z kontejneru dostupné nebylo. Na Linux laptopu našla Podman a grafickou relaci s WebKitGTK 4.1. Skutečný běh z prostředí Iris a sestavení Tauri jsou samostatné kroky ověření.
- Ověření commitu `b55f8f9` na Linux laptopu: rootless Podman image postavil a celý `scripts/smoke_mcp.py` prošel nad syntetickým dočasným vaultem přes `--userns=keep-id` a bind mount s `:Z`. Ověřeny byly inicializace MCP, režim jen pro čtení, zápis, zpětné čtení i konflikt po externí změně.
- Stejná binárka `pkm-mcp` byla exportována z testovacího image a spuštěna přímo v kontejneru na NAS. Její SHA-256 se shodoval s binárkou v image a celý smoke test prošel i zde.
- Vlastní jednorázový handshake přes Hermes nebyl proveden: `hermes mcp test` umí jen již nakonfigurovaný server a konfigurace zůstala beze změny. MCP handshake byl ověřen smoke klientem. Testovací image, kontejner i dočasné soubory byly uklizeny.

## Ověření MCP

Smoke test si vytvoří dočasný vault a sám ho uklidí.

```sh
cargo build --locked -p pkm-mcp
python3 scripts/smoke_mcp.py target/debug/pkm-mcp '{vault}'
```

Docker obraz spouští MCP přes stdio a nepotřebuje síťový port. Pro stejný test přes Docker nebo Podman použij dočasný bind mount s uživatelem, který k němu má přístup.

```sh
docker build -t pkm-mcp:smoke .
python3 scripts/smoke_mcp.py docker run --rm -i --user "$(id -u):$(id -g)" \
  -v '{vault}:/vault:Z' pkm-mcp:smoke /vault
```

Při použití vlastní důvěryhodné CA pro crates.io předá `--secret id=cargo_ca,src=/cesta/k/ca.pem` certifikát pouze sestavovacímu kroku. Pro rootless Podman může být potřeba `--userns=keep-id`.
