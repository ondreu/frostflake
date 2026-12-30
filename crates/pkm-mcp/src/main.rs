fn main() -> Result<(), Box<dyn std::error::Error>> {
    let command = std::env::current_exe()?.to_string_lossy().into_owned();
    pkm_mcp::run(
        std::env::args_os().skip(1),
        pkm_mcp::Host {
            state: None,
            connect: pkm_agents::connect_command::Host {
                command: vec![command],
                app: false,
                sandboxed: false,
            },
        },
    )
}
