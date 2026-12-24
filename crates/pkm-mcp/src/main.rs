fn main() -> Result<(), Box<dyn std::error::Error>> {
    pkm_mcp::run(std::env::args_os().skip(1), None)
}
