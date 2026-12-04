# Práce na Rust PKM

Při požadavku „pokračujeme“ otevři `plan.md`, ověř aktuální stav checkoutu a vezmi první proveditelný bod ze sekce **Další práce**. Po práci přepiš stav plánu podle toho, co je skutečně hotové, co bylo ověřeno a který krok následuje. Zaznamenej změny, které ovlivní příští relaci.

Uživatel a Iris mají v návrhu stejnou váhu. Iris konzultuj u pracovních postupů agentů, MCP, dávkových zápisů, RAG a ověření na NAS. V konzultacích posílej relevantní kontext a pracuj se syntetickými příklady. Pro plánování používej téma Iris `rust-pkm-product-plan`.

Pro založení GitHub repozitáře a správu jeho nastavení, například nastavení GitHub Actions, změny pravidel nebo přejmenování repozitáře, použij Iris MCP. Commity, pull requesty a issues můžeš řešit přímo vlastními nástroji.

Všechny dokončené změny publikuj na GitHubu. Pro další změny používej pull requesty. Přímo do `main` posílej změny na výslovný pokyn uživatele.

Přiložený design je výchozí návrh. Aktuální rozhodnutí a otevřené otázky jsou v `plan.md`. Jádro je v Rustu, desktop a MCP pokrývají stejný scénář a změny architektury posuzuj i podle dopadu na mobil a web.

Desktop i MCP zapisují přes společné jádro. Externí vault otevři a indexuj čtením. Chování úprav ověř na syntetickém vaultu včetně zachování nesouvisejících bajtů a změny souboru zvenčí. Než změnu označíš za hotovou, uveď, které ověřovací scénáře skutečně proběhly.
