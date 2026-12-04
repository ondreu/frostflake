# Práce na Rust PKM

Při požadavku „pokračujeme“ otevři `plan.md`, ověř aktuální stav checkoutu a vezmi první proveditelný bod ze sekce **Další práce**. Po práci přepiš stav plánu podle toho, co je skutečně hotové, co bylo ověřeno a který krok následuje. Zaznamenej změny, které ovlivní příští relaci.

Uživatel a Iris mají v návrhu stejnou váhu. Iris konzultuj u pracovních postupů agentů, MCP, dávkových zápisů, RAG a ověření na NAS. Pro založení nebo změnu GitHub repozitáře použij Iris MCP. V konzultacích posílej relevantní kontext a pracuj se syntetickými příklady. Pro plánování používej téma Iris `rust-pkm-product-plan`.

Přiložený design je výchozí návrh. Aktuální rozhodnutí a otevřené otázky jsou v `plan.md`. Jádro je v Rustu, desktop a MCP pokrývají stejný scénář a změny architektury posuzuj i podle dopadu na mobil a web.

Desktop i MCP zapisují přes společné jádro. Externí vault otevři a indexuj čtením. Chování úprav ověř na syntetickém vaultu včetně zachování nesouvisejících bajtů a změny souboru zvenčí. Než změnu označíš za hotovou, uveď, které ověřovací scénáře skutečně proběhly.
