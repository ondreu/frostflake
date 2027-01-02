// The languages spelling can be checked in. Each is a Hunspell dictionary of
// the project github.com/wooorm/dictionaries as the npm registry has it, in the
// version and with the bytes that were tried with pkm-spell. None is part of
// the app: a dictionary is fetched when its language is chosen, and only then,
// under the licence of its own authors. Left out are Danish, Galician, Latin
// and Turkish, which pkm-spell cannot read, and Greek and Korean for their size.

export type SpellLanguage = {
  id: string;
  /** In the language itself. */
  name: string;
  version: string;
  license: string;
  /** Bytes of both files. */
  size: number;
  /** SHA-256 of the rules and of the words. */
  aff: string;
  dic: string;
  /** It knows only words in this script; any other word is none of its business. */
  script?: "Cyrl" | "Hebr";
};

export const SPELL_LANGUAGES: readonly SpellLanguage[] = [
  { id: "cs", name: "Čeština", version: "4.0.0", license: "GPL-2.0", size: 3760848,
    aff: "175e02acb4786042a9c87e3cb6d3746e3a5b3079752118c2d4f0bb2c756ce72b", dic: "bbc0a495671c29337279182799e171c173a21ae8968c89dd0fb7c713b40c7832" },
  { id: "sk", name: "Slovenčina", version: "2.0.0", license: "GPL-2.0 OR LGPL-2.1 OR MPL-1.1", size: 3601445,
    aff: "a79dc992b849aa2355db38eea9c4722239993639d77bc81c9c1aa79f213e723c", dic: "b6cdb6fb512c44881cc91329aea0b179840f5f9a3e6cb024c2ab8547f96f5d94" },
  { id: "en", name: "English (US)", version: "4.0.0", license: "MIT AND BSD", size: 554848,
    aff: "8ae1f19d4840d957728ad90555d5a8dff6cc5c046279c95ff0c00fc0a0136c7b", dic: "f0b1a234bd178bdd01875b2a392a9647f888b8fe879f79c52aae62c2759b3647" },
  { id: "en-gb", name: "English (UK)", version: "3.0.0", license: "MIT AND BSD", size: 555192,
    aff: "8ae1f19d4840d957728ad90555d5a8dff6cc5c046279c95ff0c00fc0a0136c7b", dic: "869fe17ba4ee4b5401c60a666ee2d6a3dcc237f460b7294435df1cc6a799aa57" },
  { id: "de", name: "Deutsch", version: "3.0.0", license: "GPL-2.0 OR GPL-3.0", size: 1137393,
    aff: "57fdd1b16aac2131003c91e0cf2a488becb970382a402a9ce089307301cb3ef0", dic: "b5c781a0cf6f285fb6b9b8ab02fbea104b987104a1efdda8a835837e89e3ec77" },
  { id: "de-at", name: "Deutsch (Österreich)", version: "3.0.0", license: "GPL-2.0 OR GPL-3.0", size: 1141021,
    aff: "04ebc966a0b1130d8fc62886bb801e77bf7d6a11accf205954c364d3c0c68864", dic: "02cbbeb74af85497b861b5782413b6c8c8ffab5c9423ef2e92265599b9359870" },
  { id: "de-ch", name: "Deutsch (Schweiz)", version: "3.0.0", license: "GPL-2.0 OR GPL-3.0", size: 1138909,
    aff: "11d773a903ece02c71b5094d71dcf3afe27cad0383cfe063fddbde26b8443785", dic: "abb1abcc1951abba255d4e6289e5d44293338ae29d1331dea16c75bd89a43e1c" },
  { id: "fr", name: "Français", version: "3.0.0", license: "MPL-2.0", size: 1429003,
    aff: "05a735d34c912e4e381ff08ee7c747923ccf5cf9dca81d8467982fa1ca51c2b7", dic: "984e933237bc1224a48f42828233be9b03228260ef67aa8e2bdddcd03a26230d" },
  { id: "es", name: "Español", version: "4.0.0", license: "GPL-3.0 OR LGPL-3.0 OR MPL-1.1", size: 873337,
    aff: "892039d59db11d747061b81c3a92a52d48ba0e055b5835af1943cbd3c2fba85b", dic: "907f786a8ceb3456722b20ad91dd4dbe99c5c16e45015ea63155e36f26b06d2c" },
  { id: "it", name: "Italiano", version: "2.0.0", license: "GPL-3.0", size: 1365774,
    aff: "5770cd3e16d494c045b4a9a4a9fcd7962577e642d0384a7129c020a12cdd2c79", dic: "b1348fbdb6f441ea9dd7e33b2cfcb96ead39ccd5e48bf894972774cd5aa86abb" },
  { id: "pt-pt", name: "Português (Portugal)", version: "2.0.0", license: "GPL-2.0 OR LGPL-2.1 OR MPL-1.1", size: 1570417,
    aff: "975a209fcc892cb382fa5f34a28c391a39668661ce373ae071287809c5fcae24", dic: "fcac21564163586df74ba88cde362bb75560548b35bcaa780558c8f97f43de04" },
  { id: "pt", name: "Português (Brasil)", version: "4.0.0", license: "LGPL-3.0 OR MPL-2.0", size: 5457481,
    aff: "a9f3621b94eb4d6838474bf9982027758e77dcb248815f49409b1a4a477dbd27", dic: "32e2edd83541d58613bcc83ef731a79aadf85ed57e977a16c6b5f711a7a36cee" },
  { id: "nl", name: "Nederlands", version: "2.0.0", license: "BSD-3-Clause OR CC-BY-3.0", size: 2535898,
    aff: "b430d9cf5f4170d9e5072397927e1402b34aa877d1f4c8fbc00dab6370d87312", dic: "be192fdc36efd39dde0fb9a5a113143e0a906782e81ed68a74a710edced378d0" },
  { id: "pl", name: "Polski", version: "2.0.0", license: "GPL-3.0 OR LGPL-3.0 OR MPL-2.0", size: 4952403,
    aff: "de7b54a8fa37562d58b481cf3d87a63e3dcc2d74021f6403eb0e4f5df9ecc225", dic: "74b6155391025419967c26913541b55b36d58e80b1028037d4a0b8ddcb18d0b7" },
  { id: "uk", name: "Українська", version: "4.0.0", license: "GPL-3.0", size: 8652483, script: "Cyrl",
    aff: "cd22837ffdbf96d57f3f7c5702f37f9069eb480cb3078668b32e1c69b0549fc1", dic: "38fc49e64b54f7154a045edfd6e51f47ed4cb1e33c013a0e6de942713a82e199" },
  { id: "ru", name: "Русский", version: "3.0.0", license: "BSD-3-Clause", size: 3544427, script: "Cyrl",
    aff: "38ce7d4af78e211e9bafe4bf7e3d6a2c420591136cb738ec6648f8fdf6524cd7", dic: "f6047416a0204adbecf3a451b874ec8a97ee37e2cbc714466ef04d8dbcc0d6fc" },
  { id: "bg", name: "Български", version: "2.0.0", license: "GPL-2.0 OR LGPL-2.1 OR MPL-1.1", size: 1624431, script: "Cyrl",
    aff: "cb6bfc56d6b1e70c812061086d7ec5ad6aaf6d35acd927a035f1cee0188ea477", dic: "44408b1ee50301e8f9a133b0ec92565bb8be49818c444d91821876d447f58906" },
  { id: "hr", name: "Hrvatski", version: "2.0.0", license: "LGPL-2.1 OR SISSL", size: 828688,
    aff: "230a7f0ca65159ecf8f3eea4afd79f7436415e83129b1d6b2424892074d8194d", dic: "fb436f3a758cd4faf9ef4cd5c2e6e2a1e3abe535ee183095a2f59fd18dad0731" },
  { id: "sl", name: "Slovenščina", version: "3.0.0", license: "GPL-3.0 OR LGPL-2.1", size: 3099502,
    aff: "511043a4f9c64a966599e3d53fa1f4e9a172a87de4a7a0c2cf327098a3a605d1", dic: "5bac615dbd301ddbefbdaafdae242a89e46605916d77958df22778e770a95b9e" },
  { id: "sr", name: "Српски", version: "4.0.0", license: "GPL-2.0 OR LGPL-2.1 OR MPL-1.1 OR CC-BY-SA-3.0", size: 4449266, script: "Cyrl",
    aff: "10e11edbd55742975f0720b26a2b6669187e9b91fabc5063ee81f0db2f73279f", dic: "8bdbbe464f20a5a600ccad1ff0257883c42bb6170a55440d45b4b39e002f433a" },
  { id: "hu", name: "Magyar", version: "3.0.0", license: "GPL-2.0 OR LGPL-2.1 OR MPL-1.1", size: 3921980,
    aff: "625a5fb8bf77cf1a4d73288883b8abeff4753f736579a35ec285088fb9098d2c", dic: "b6bda85603bb293de53b6deed5043771b1a61958f76e09aa8058c26e563f63e1" },
  { id: "ro", name: "Română", version: "3.0.0", license: "GPL-2.0 OR LGPL-2.1 OR MPL-1.1", size: 2257434,
    aff: "3ee127a667bdec829faee546ae32033e8f10f7c63117f9b572ef03ad9df2b76b", dic: "c26a9356f598a0ae89e7be650f6bdd9ba70acce66b41d7ab14c0c68639b6ed33" },
  { id: "sv", name: "Svenska", version: "4.0.0", license: "LGPL-3.0", size: 2362780,
    aff: "ff8ddb979daa9f128e7489ece5edd666ada7af787933221543b7cecb2b3ed478", dic: "540ff8d0d9b05aae66dd919625d3a0bd25026d1e157027e6602e5dd11a07b645" },
  { id: "nb", name: "Norsk bokmål", version: "3.0.0", license: "GPL-2.0", size: 5367105,
    aff: "515a1e5f32ffa555d253c827830420dc5bb1d9a59ea9f720729acb0874c6a8c3", dic: "e97fdf7f441b3c46e1d0761a8ad25fa1883d0977d70ea8cb04751cb1c47fa10e" },
  { id: "nn", name: "Norsk nynorsk", version: "3.0.0", license: "GPL-2.0", size: 3352250,
    aff: "e50821655063f5680a3e4cf775b0a69c87de74bd6d2bbbb5da14ff8de4633beb", dic: "eaf1dc7ee7c848358df9aa231640b054ca4e388f2a870185528e4b229626faa6" },
  { id: "is", name: "Íslenska", version: "2.0.0", license: "CC-BY-SA-3.0", size: 2763872,
    aff: "0168050c64a369c55b5aeb61f9dfe484d2aa7512d78bb3fa36779ea24b467c50", dic: "8447594fd7eb1d6d43725c4ca49b00d3f00c4c4f3ac2f2b6dfe3f56eb211d280" },
  { id: "lt", name: "Lietuvių", version: "2.0.0", license: "BSD-3-Clause", size: 1280898,
    aff: "79c6f8304490d1c8b27ec93e509b2f635d9bb21d45a2d41c15162b18c8ff897c", dic: "a751750b040623cf408cf1a3b6f6336141b55ac9519e54068dbeaa52eb395ccd" },
  { id: "lv", name: "Latviešu", version: "2.0.0", license: "LGPL-2.1", size: 1975306,
    aff: "a11f646c6905d6c96f3218ada4a6cf84129c9e6169720ac1a17f1707940a2890", dic: "bf7d054e28bc5e44df19410f3ed9d5fd8d6a4d8c051676650388c4e8d65c3148" },
  { id: "et", name: "Eesti", version: "2.0.0", license: "LGPL-2.1", size: 4697457,
    aff: "f568a1003d9d49d377e87e35a4b712a243b4490ef0647992c85169d46ed948e3", dic: "237ff31093ec03c7f992919b8e7c9a4d3df90cdef9859edab571ebff42c9f5e8" },
  { id: "ca", name: "Català", version: "3.0.0", license: "GPL-2.0 OR LGPL-2.1", size: 2926530,
    aff: "bfc7d8412c9450ec63e00d13f2153191a11d04868b14d51cf6c50eace71efdb2", dic: "e272aeff4b2d1a92b428a22b52c685292d04936e34dfe7786e27539175cbef2e" },
  { id: "eu", name: "Euskara", version: "4.0.0", license: "GPL-2.0", size: 5032811,
    aff: "ba68948c642828c80e5b5fc7ea19876bd38ce6f874f4453c662395adca8fef2a", dic: "2f046ed070c11f9dc6f502577462bdc11a0966be50e0d9750823922a22d9e948" },
  { id: "ga", name: "Gaeilge", version: "3.0.0", license: "GPL-2.0", size: 1602866,
    aff: "1c48edbeb0e4225e612bb92d21f819fec58c9121b236db5ac0bba458982623b7", dic: "3ca59ca30da8875020f83697d9f817d44b4efa02d78fe9fb52a2c5a86527349d" },
  { id: "cy", name: "Cymraeg", version: "2.0.0", license: "LGPL-3.0", size: 896140,
    aff: "757c350b84889c4d0711c93760509fe532863079262695c069550f9a9c1c5222", dic: "ef8f01db311cf17c617377d22b11f6752b01c65f5457820cc04d877bba6b92ff" },
  { id: "eo", name: "Esperanto", version: "2.0.0", license: "GPL-2.0", size: 398459,
    aff: "a668bb25baccb39a758692a94325c47195a70fe723fe9875d1b3a3b4545412a5", dic: "75b09812254cd6b49c2849ed3b92f1c252117906f5a2ce281d25e1798c437ac1" },
  { id: "vi", name: "Tiếng Việt", version: "3.0.0", license: "GPL-2.0", size: 40939,
    aff: "0d836ebf1d4f1e9964d931fbb76464b24037b71995c73784166a07c43e2a7ae5", dic: "9c56725b43e66de33d28aac8e58124e38247c8b2be34a8469b3113169110256c" },
  { id: "he", name: "עברית", version: "2.0.0", license: "AGPL-3.0", size: 5766994, script: "Hebr",
    aff: "e115a0a5014d17a8e904f9d4a67d7992039b396c5fa031eb036a13bf63dfb037", dic: "9bd95042a927e13ab422231e355caa8a7018456e7c49b889f2e6c62ddb5a0552" },
];

export const spellLanguage = (id: string): SpellLanguage | undefined => SPELL_LANGUAGES.find((language) => language.id === id);
