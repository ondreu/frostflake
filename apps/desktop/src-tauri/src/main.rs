fn main() -> Result<(), Box<dyn std::error::Error>> {
    // `mcp VAULT [--allow-write]`: no window, the vault's MCP server for an
    // AI client on this computer.
    if std::env::args_os().nth(1).is_some_and(|word| word == "mcp") {
        return pkm_desktop_lib::run_mcp();
    }
    pkm_desktop_lib::run_desktop()
}
