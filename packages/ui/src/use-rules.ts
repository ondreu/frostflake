import { useCallback, useEffect, useState } from "react";
import { errorMessage, type NoteHost, type RuleChange, type VaultRules } from "./host";

// The vault's own rules on the screen. Whoever saves them tells the rest.

const RULES_CHANGED = "frostflake:rules-changed";

export type RulesState = {
  /** Null until they are read, or when the file cannot be read. */
  rules: VaultRules | null;
  problem: string;
  /** Changes with every save. */
  version: number;
  save: (change: RuleChange) => Promise<void>;
};

export function useVaultRules(host: NoteHost, refresh = 0): RulesState {
  const [state, setState] = useState<{ rules: VaultRules | null; problem: string }>({ rules: null, problem: "" });
  const [version, setVersion] = useState(0);
  useEffect(() => {
    const changed = () => setVersion((value) => value + 1);
    window.addEventListener(RULES_CHANGED, changed);
    return () => window.removeEventListener(RULES_CHANGED, changed);
  }, []);
  useEffect(() => {
    let live = true;
    const read: Promise<VaultRules> = host.vaultRules?.() ?? Promise.resolve({ version: 1 });
    read.then((rules) => { if (live) setState({ rules, problem: "" }); },
      (error) => { if (live) setState({ rules: null, problem: errorMessage(error) }); });
    return () => { live = false; };
  }, [host, version, refresh]);
  const save = useCallback(async (change: RuleChange) => {
    await host.saveVaultRules!(change);
    window.dispatchEvent(new Event(RULES_CHANGED));
  }, [host]);
  return { ...state, version, save };
}
