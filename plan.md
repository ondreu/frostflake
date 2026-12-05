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
- Pracovní MCP kontrakt zahrnuje `search`, `read_note`, verzované vytvoření či změnu, výsledek dávky po položkách a `resolve_citation`. Použít strukturované výsledky, klíč opakování pro zápisy a krátké stránkované odpovědi. Pro již existující poznámku je podmínkou zápisu očekávaná revize. Rozpor revizí zachová oba podklady pro zobrazení rozdílu a pozdější sloučení.
- MCP klientům nabídnout při prototypování lokální stdio. Iris zmiňuje zkušenost se Streamable HTTP na NAS a problémy s Host hlavičkou, dostupností vlastní autentizační hlavičky a zkracováním velkých odpovědí. Brzy ověřit skutečného klienta Hermes pomocí `initialize`, `tools/list`, čtení, verzovaného zápisu se zpětným čtením a konfliktu. Pro test vybrat soukromý přístup k instanci a držet tajné údaje mimo URL, zdrojový kód a logy.
- Dlouhodobý design vychází z [původního návrhu](docs/design-draft.md). Položky návrhu včetně označených rozhodnutí lze měnit. První milník odkládá vlastní synchronizaci, pokročilé úkoly, tabulky, Bases, kresbu, grafy a kalendářové konektory.

## Synchronizace a E2EE

- Vlastní sync má podporovat serverový režim i přímý P2P mezi spárovanými zařízeními. Sdílejí protokol verzí a pravidla konfliktů. Server je dostupný mezi připojeními zařízení, přímý přenos vyžaduje jejich současnou dostupnost. První ověření začne se serverem, další ověří stejný scénář přes P2P. Na mobilu a webu ověřit spojení, dostupnost na pozadí a případný relay.
- První verze vlastního syncu má přenášet uložené revize průběžně. Krátká pauza v psaní spustí automatické uložení. Oznámení o nové revizi zahájí přenos. Přes server použít SSE přes HTTPS s dlouhým dotazováním jako záložní variantou a běžné HTTPS požadavky pro přenos revizí. Při P2P si dostupné revize oznamují přímo zařízení. Měřit dobu od potvrzeného místního zápisu po zobrazení změny na druhém zařízení. Orientační cíl pro malou textovou úpravu se dvěma aktivními klienty na stabilním spojení je do dvou sekund.
- Ověřit přenos mezi dvěma zařízeními se zapnutým E2EE, zmeškané oznámení, restart ve frontě, souběžnou úpravu včetně neuloženého návrhu a návrat mobilu či webu z pozadí. Stejný scénář zopakovat se zápisem přes MCP na spárovaném koncovém uzlu.
- Navržený výchozí režim je E2EE pro vestavěný sync nového vaultu s explicitní volbou vypnutí pro celý vault. Obsah, přílohy, názvy a cesty se šifrují na klientovi. Spojení zůstává šifrované v obou režimech. Před nasazením ověřit párování, obnovu po ztrátě všech spárovaných zařízení, odebrání zařízení a přechod mezi režimy včetně dopadu na existující zálohy.
- Vyhledávání a slučování v režimu E2EE běží na koncových uzlech. Po konzultaci s Iris počítat s důvěryhodným koncovým uzlem na NAS schváleným pro daný vault. Přístup Iris k dešifrovaným datům řídí místní složková oprávnění MCP a zapisuje se do auditu. Služba pro ukládání šifrovaných verzí může běžet na stejném stroji. Kurzory, citace a oprávnění MCP se dál vyhodnocují nad místní kopií.

## Sdílení poznámky odkazem

- Po verzovaném webovém přístupu přidat odkaz na jednu poznámku s právem číst nebo upravovat. Příjemce v prohlížeči vidí uložené revize průběžně. Úpravy procházejí stávající kontrolou revizí a při konfliktu se zachová rozepsaný text. Sdílení nezpřístupňuje zbytek vaultu.
- Odkaz bez hesla má časový limit. Odkaz s heslem může být také bez časového limitu. U obou lze vybrat jednorázové otevření. Po prvním výslovném otevření se odkaz zneplatní a příjemce pokračuje v jedné časově omezené relaci. Vlastník může kdykoli odvolat odkaz i přístup přes jeho relace.
- U vaultu s E2EE ověřit v prohlížeči odemčení pouze sdílené poznámky a vybraných příloh. U odkazu s heslem ověřit i ochranu sdíleného klíče. Testovat čtení, uložení a konflikt dvou úprav, omezení přístupu, paralelní použití jednorázového odkazu, přednačtení náhledu, vypršení a ruční odvolání.

## Další práce

1. Před nasazením úprav do externího vaultu ověřit bezpečné zachování externí verze při souběhu až do okamžiku nahrazení souboru. Vyřešit případ, kdy externí editor zapíše po poslední kontrole revize. Ověřit také vlastnictví, rozšířená oprávnění a chování na cílových souborových systémech. Při ověřování prototypu používat externí vault jen pro čtení a zápisy zkoušet na testovacích datech.
2. Se skutečnou Iris projít stejný scénář nad dohodnutou testovací instancí. Podle výsledku upravit kontrakt a připravit první RAG vyhodnocení a mobilní a webový spike.
3. Rozšířit MCP pro každodenní práci Iris podle kontraktu níže. Začít čtením rozsahu, procházením vaultu a strukturovaným frontmatterem. Následuje náhled dávky a dotazy nad úkoly.
4. Připravit složková oprávnění a audit pro potvrzované operace a vzdálený přístup. Ověřit Streamable HTTP s tokenem na NAS nad syntetickým vaultem, od inicializace po kontrolu rozsahů a auditovaného zápisu.

## Stav

- První konzultace s Iris pokryla dávku 1–5 poznámek, dohledatelné citace, přepisy s člověkem, osobní denní poznámku a ověření transportu z NAS. Implementace a praktické ověření jsou v dalších krocích.
- `pkm-core` obsahuje UTF-8 snímek poznámky, SHA-256 revizi a editaci bajtového rozsahu podmíněnou revizí. `pkm-vault-fs` přidává nativní čtení a podmíněné nahrazení existující Markdown poznámky. Používá operace vztažené k otevřenému adresáři přes `cap-std`, zákaz průchodu přes symbolické odkazy přes `cap-fs-ext` a dočasný soubor vedle cíle přes `cap-tempfile`. Celý zápis se serializuje v procesu, přičemž po přípravě nového souboru znovu ověří revizi na disku.
- Na Linuxu prošlo deset testů, Clippy a kontrola formátování. Syntetický vault po otevření a čtení zachoval názvy i bajty všech souborů včetně `.obsidian`. Při zápisu se mění jen požadovaný rozsah. Testy pokrývají souběh dvou požadavků v procesu i externí změnu po přípravě dočasného souboru. `cargo check` prošel také pro Windows, macOS, Android a iOS. Pro WASM prošlo `pkm-core`. Běh na ostatních platformách zbývá ověřit.
- `pkm-mcp` používá Rust SDK `rmcp` a lokální stdio. `read_note` vrací zdroj a revizi. `edit_note` je dostupný jen s `--allow-write`, přijímá rozsah v bajtech UTF-8 a při zastaralé revizi vrací strukturovaný konflikt. Zápis ověřovat na syntetickém vaultu. Smoke test přímo na Linuxu i v Dockeru ověřil inicializaci MCP 2025-11-25, režim čtení, zápis, zpětné čtení a zachování změny mimo MCP.
- Iris ověřila spouštění podprocesů přes stdio uvnitř svého kontejneru. Docker klient tam je, spojení s daemonem z kontejneru dostupné nebylo. Na Linux laptopu našla Podman a grafickou relaci s WebKitGTK 4.1. Skutečný běh z prostředí Iris a sestavení Tauri jsou samostatné kroky ověření.
- Ověření commitu `b55f8f9` na Linux laptopu: rootless Podman image postavil a celý `scripts/smoke_mcp.py` prošel nad syntetickým dočasným vaultem přes `--userns=keep-id` a bind mount s `:Z`. Ověřeny byly inicializace MCP, režim jen pro čtení, zápis, zpětné čtení i konflikt po externí změně.
- Stejná binárka `pkm-mcp` byla exportována z testovacího image a spuštěna přímo v kontejneru na NAS. Její SHA-256 se shodoval s binárkou v image a celý smoke test prošel i zde.
- Vlastní jednorázový handshake přes Hermes nebyl proveden: `hermes mcp test` umí jen již nakonfigurovaný server a konfigurace zůstala beze změny. MCP handshake byl ověřen smoke klientem. Testovací image, kontejner i dočasné soubory byly uklizeny.
- `apps/desktop` obsahuje první obrazovku v Tauri 2, Reactu a TypeScriptu. Otevírá poznámku podle relativní cesty a mění vybraný rozsah přes stejné `pkm-core` a `pkm-vault-fs` jako MCP. Nativní sestavení a test okna proběhly v Linux kontejneru s WebKitGTK a Xvfb. Při otevření se bajty poznámky nezměnily. Úprava výběru myší zachovala ostatní bajty včetně BOM a CRLF. MCP změnu přečetlo a doplnilo stejnou poznámku. Desktop odmítl uložit ze staré revize, po načtení aktuální revize zachoval návrh a uložil jej do znovu vybraného rozsahu. Prošly také dva testy převodu výběru na bajty, deset testů Rust workspace a MCP smoke test. V této relaci ještě nebylo Iris MCP k dispozici.
- Konzultace s Iris v tématu `rust-pkm-product-plan` upřesnila dávku 1–5 položek, revizi deníku, opakování s totožným požadavkem, kontrolu názvů a ověřitelné citace. Dávkový zápis a hledání mají společnou implementaci pro MCP a desktop. Lokální prototyp ukládá žurnál po dávkách do atomicky nahrazovaných JSON souborů. Žurnál drží otisk požadavku, revize a výsledky. Stejnou dávku zpracovává vždy jeden klient nad společným soukromým adresářem.
- Jedenáct testů Rust prošlo na Linuxu, včetně obnovy rozepsané položky před a po dokončení zápisu a po mezilehlé externí změně. Prošly Clippy, původní MCP smoke test, rozšířený MCP test dávky a hledání a produkční webový build desktopu. MCP test ověřil částečný úspěch, replay po restartu, kontrolu názvů při odlišném zápisu, checkbox v CRLF deníku, položkový konflikt, čerstvé výsledky, filtrování, stránkování a zastarání citace a kurzoru. Prošly také dva frontendové testy výběru.
- Nativní desktop sestavený v Linux kontejneru s WebKitGTK a Xvfb převzal uložený výsledek dávky z MCP i po externí změně. Desktop zapsal vlastní revizovanou dávku, našel novou frázi a otevřel citovanou poznámku. MCP pod stejným uživatelem přečetlo přesné bajty obou poznámek, zopakovalo obě dávky a ověřilo novou citaci. První zpětné čtení pod jiným uživatelem selhalo na oprávnění po nahrazení souboru. Vlastnictví při zápisu dál patří do prvního bodu další práce.

## Lokální kontrakt dávky a hledání

- V režimu pro čtení jsou dostupné `read_note`, `search` a `resolve_citation`. Zápis jedné úpravy vyžaduje `--allow-write`. Pro dávku spusť desktop i MCP navíc s `--batch-state /cesta/ke/stavu`. Použij stejný syntetický vault a existující soukromý adresář stavu mimo něj. Stav je vázaný na kanonickou cestu k vaultu.
- `apply_batch` přijímá `batch_id` a `items` s jednou až pěti položkami. Každá položka má unikátní `item_id`, relativní `path` a `op`. `create` přijímá `source`, `edit` očekávanou revizi a UTF-8 bajtový rozsah stejně jako `edit_note`, `append_task` očekávanou revizi a `checkbox` s jedním řádkem `- [ ] …`. Cílová složka a deník musí existovat. Odkaz a termín jsou součástí Markdown textu checkboxu. Před vytvořením se kontroluje stem souboru v celém viditelném vaultu včetně normalizace Unicode, velikosti písmen a mezer. Shoda po odstranění diakritiky vyžaduje potvrzení identity poznámky.
- Odpověď uvádí stav dávky `completed`, `partial` nebo `rejected` a u každé položky `applied`, `skipped` nebo `rejected` s důvodem či revizemi. Po přerušení pošli znovu původní `batch_id` i celý totožný požadavek. K opravě odmítnuté položky použij novou dávku. Při obnově rozpracované položky vede stejná výchozí revize k opakování a stejná plánovaná revize k potvrzení. Jiné bajty znamenají konflikt, který vyžaduje nové načtení.
- `search` přijímá `query`, volitelně `folder`, `limit` a `cursor`. Výchozí velikost stránky je 10 a maximum je 25 výsledků. První verze hledá doslovnou frázi bez rozlišení velikosti písmen v jednotlivých řádcích Markdownu. Po zápisu je vyhledávání dostupné z aktuálních souborů bez čekání na indexaci. Vrací fragment, skóre a citaci s cestou, revizí, řádkem, bajtovým rozsahem a otiskem citátu. Pro další stránku pošli stejný dotaz a složku s `next_cursor`. Při změně výsledků spusť hledání znovu. `resolve_citation` přijímá celý objekt `citation` a vrátí `current` s přesným úryvkem nebo `stale` po změně či odstranění citované poznámky.
- Desktop obsahuje hledání s otevřením citované poznámky a panel pro spuštění JSON dávky a zobrazení výsledků po položkách. Lokální žurnál podporuje obnovení po přerušení procesu. Výpadek napájení, současný zápis z externího editoru po poslední kontrole revize a nasazení na NAS zůstávají samostatné scénáře.

Příklad dávky pro desktopový panel i argumenty MCP. Před spuštěním dosaď revizi `Dnes.md` z `read_note`.

```json
{
  "batch_id": "pokus-1",
  "items": [
    {"item_id": "rozbor", "op": "create", "path": "Rozbor.md", "source": "# Rozbor\n\nPodklad je v [[Dnes]].\n"},
    {"item_id": "ukol", "op": "append_task", "path": "Dnes.md", "expected_revision": "REVIZE_DENIKU", "checkbox": "- [ ] Projít [[Rozbor]] 📅 2026-12-06"}
  ]
}
```

## MCP pro běžnou práci Iris

Aktuální implementace má pět nástrojů a transport stdio. Pro vzdálené použití dnes slouží stdio přes SSH. `search` už má volitelný filtr `folder` a stránkování. Řadí podle četnosti doslovné fráze v řádku. `apply_batch` přijímá 1–5 položek. Limit šesti položek zavést jednou ve společném jádru a promítnout do schématu obou rozhraní. Ověřit částečný výsledek, obnovu po přerušení a délku odpovědi v Hermesu.

### První sada

Rozdělení nástrojů vychází z konzultace s Iris v tématu `rust-pkm-product-plan`.

- `list_notes` obslouží strom i seznam jedním stránkovaným rozhraním. Vrací přímé potomky zvolené složky. Strom si klient sestaví postupným rozbalováním. Filtr typu vybírá složky nebo poznámky. U poznámky výsledek obsahuje cestu, název, revizi a velikost. Tagový filtr sdílí pravidla se `search` a používá přesnou shodu normalizovaného tagu.
- `read_note` dostane volitelný bajtový rozsah s kontextem, skutečný rozsah výsledku, revizi celého souboru a případné pokračování. Volitelné rozšíření k syrovému textu přidá strukturovaný frontmatter, tagy, odkazy ven, zpětné odkazy a nerozřešené cíle. Případnou chybu při čtení YAML vrátí spolu se syrovým textem. Seznamy odkazů mají omezenou velikost a pokračování pro velké výsledky.
- `preview_batch` použije stejné operace a validaci jako `apply_batch`. Vrací změny a případné kolize či konflikty po položkách. Náhled je bezstavový a má vlastní vstup bez `batch_id`. Strukturovanou změnu frontmatteru přidat jako operaci dávky s očekávanou revizí a explicitním nastavením či odebráním klíčů. Zachovat bajty mimo upravená pole včetně nesouvisejících komentářů a formátování.
- `list_tasks` pokryje dotazy v deníku podle složky, stavu, termínu či tagu. Vrací text, termín, revizi a přesné místo v poznámce. Vytváření a změny úkolů využijí stávající zápisové operace.
- `search` dostane přesný filtr podle tagu před řazením a stránkováním. BM25 ověřit ve stejném nástroji na českých dotazech proti současnému hledání fráze. Porovnat pořadí užitečných úryvků, platnost citací a chování při kombinaci složky a tagu. Při změně řazení oddělit verze kurzorů a skóre používat jen v rámci stejného řazení.

První sada tak přidává tři nástroje a rozšiřuje stávající kontrakty. Přidání dalšího nástroje má vycházet z konkrétního scénáře integrace a odlišného vstupu, výsledku nebo oprávnění. Import URL a PDF naváže později a vrátí původ podkladu pro citace.

### Potvrzované operace a vzdálený přístup

- Přejmenování a přesun sdílejí operaci `move` v dávce. Po ověření přesunů přidat smazání jako vratný přesun do koše. U obou operací ukázat náhled, dotčené cesty a dopad na odkazy. Potvrzení uživatele svázat s konkrétními cestami a revizemi. Při zápisu se práva a revize znovu ověří. Aktualizaci odkazů zahrnout do náhledu jako explicitní změny.
- Složkové oprávnění pro každý klientský účet oddělí právo číst a právo zapisovat. Vynucuje ho společné jádro. Použije se i pro strom, výsledky hledání, tagy, odkazy, citace, náhled a zdrojovou i cílovou složku přesunu. Audit mimo vault přidává záznamy o zápisech, přesunech a koši. Eviduje klienta, operaci, dotčené cesty, revize a výsledek. Konfiguraci přístupu a audit spravuje provozovatel.
- Streamable HTTP má stejný kontrakt nástrojů jako stdio. Pro soukromou instanci na NAS ověřit token v hlavičce `Authorization` a jeho vazbu na konkrétní rozsahy přístupu. Se skutečným Hermesem ověřit `initialize`, `tools/list`, velikost odpovědí a Host hlavičku, odmítnutí přístupu mimo rozsah a zopakování auditovaného zápisu na syntetických datech. Token držet mimo URL a logy.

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

Spusť `apps/desktop/src-tauri/target/debug/pkm-desktop /cesta/k/vaultu`. Výchozí režim je pouze pro čtení. Pro ověření zápisu přidej `--allow-write` a použij syntetický vault. Pro dávku přidej stejný `--batch-state` jako při spuštění MCP. Otevři existující poznámku, v poli Markdown vyber rozsah, zadej náhradu a ulož ji. Po změně poznámky zvenčí musí editor odmítnout zápis ze starého snímku. Po načtení aktuální verze znovu vyber rozsah a pokračuj s původním návrhem náhrady.

## Ověření MCP

Smoke test si vytvoří dočasný vault a sám ho uklidí. Při přímém spuštění binárky ověřuje také dávku, opakování po restartu, hledání a citace nad dalším dočasným vaultem se stavem mimo něj.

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
