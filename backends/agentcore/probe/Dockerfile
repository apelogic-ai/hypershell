FROM rust:1.95-bookworm AS build
WORKDIR /src
COPY . .
RUN cargo build --locked --release --package hypershell-agentcore --bin agentcore-probe

FROM debian:bookworm-slim
RUN apt-get update \
    && apt-get install --yes --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/*
COPY --from=build /src/target/release/agentcore-probe /usr/local/bin/agentcore-probe
EXPOSE 8080
ENTRYPOINT ["/usr/local/bin/agentcore-probe"]
