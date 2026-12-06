# HyperShell

HyperShell is an open-source control plane for running and governing agent
workloads across execution backends. The control plane is written in
TypeScript. Customer-side backends are written in Rust.

The project is at an early stage. The repository layout below is decided but
planned; these directories will be added as their first working content lands.

## Planned repository layout

| Path | Language | Purpose |
| --- | --- | --- |
| `apps/api` | TypeScript | Control-plane API |
| `apps/web` | TypeScript | Web application |
| `apps/cli` | TypeScript | Command-line client |
| `packages/domain` | TypeScript | Shared domain model and logic |
| `packages/plugins` | TypeScript | Control-plane extension points and plugins |
| `contract` | OpenAPI | API and driver contracts, plus generated TypeScript and Rust clients |
| `backends/core` | Rust | Governor core |
| `backends/agentcore` | Rust | Customer-side execution backend and gateway integration |
| `backends/kubernetes` | Rust | Reserved customer-side backend |
| `backends/conformance` | Rust | Contract conformance suite |
| `deploy` | Configuration | Deployment assets |

The core-to-driver protocol is REST described with OpenAPI. Deployed pieces
will support the current and previous contract versions, with compatibility
checked by the conformance suite.

## Contributing

Contributions are welcome. Keep each change focused and use one branch per
coherent change.

1. For code changes, write the failing test first and then implement the
   smallest change that makes it pass.
2. Run the checks relevant to the files you changed. The JavaScript tooling uses
   [bun](https://bun.sh) 1.4.5 or later; older versions can't read the
   lockfiles and stop with "lockfile is frozen".
3. Open a pull request with a clear description and the exact verification
   you performed.
4. Address review feedback before merge.

See [AGENTS.md](AGENTS.md) for the repository's engineering and public-content
rules. Those rules apply to both human and automated contributors.

## Public repository ground rules

- Keep public artifacts generic. Do not include secrets, personal contact
  details, customer-specific information, private infrastructure details,
  internal links, or provenance from private sources.
- Keep platform contracts neutral to the agent harness. Harness-specific
  behavior belongs behind adapters.
- Do not hard-code role, agent, flow, state, channel, repository, or tenant
  names into platform behavior.
- Do not hard-code outbound message templates. Flow-owned messages belong in
  flow definitions and use validated placeholders.
- Build as much as the accepted outcome needs and as little as possible.

## License

HyperShell is licensed under the [Apache License 2.0](LICENSE).
