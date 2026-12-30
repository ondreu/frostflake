FROM rust:1.100.1-slim-bookworm AS build
RUN --mount=type=bind,target=/src --mount=type=secret,id=cargo_ca \
    if [ -f /run/secrets/cargo_ca ]; then export CARGO_HTTP_CAINFO=/run/secrets/cargo_ca; fi \
    && cargo build --manifest-path /src/Cargo.toml --target-dir /tmp/pkm-target --locked --release -p pkm-mcp \
    && install /tmp/pkm-target/release/pkm-mcp /usr/local/bin/pkm-mcp \
    && rm -rf /tmp/pkm-target

FROM debian:bookworm-slim
COPY --from=build /usr/local/bin/pkm-mcp /usr/local/bin/pkm-mcp
# A volume here can keep the list of agents (docs/mcp-http.md).
RUN install -d -o 10001 -g 10001 -m 700 /data
USER 10001:10001
ENTRYPOINT ["/usr/local/bin/pkm-mcp"]
CMD ["/vault"]
