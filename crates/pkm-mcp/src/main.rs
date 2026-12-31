fn main() -> Result<(), Box<dyn std::error::Error>> {
    let exe = std::env::current_exe()?;
    let bundled = pkm_agents::keeper::bundled(&exe);
    let command = bundled
        .as_ref()
        .unwrap_or(&exe)
        .to_string_lossy()
        .into_owned();
    pkm_mcp::run(
        std::env::args_os().skip(1),
        pkm_mcp::Host {
            state: bundled
                .is_some()
                .then_some(pkm_mcp::default_state as pkm_mcp::StateDir),
            connect: pkm_agents::connect_command::Host {
                command: vec![command],
                app: false,
                sandboxed: false,
                bundled: bundled.is_some(),
            },
        },
    )
}
