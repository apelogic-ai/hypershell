# Agent instructions

These instructions apply to the entire repository. They are the working
agreement for automated agents and are also useful to human contributors.

## Architecture

HyperShell is an open-source control plane with a TypeScript control-plane
surface and Rust customer-side backends. The core-to-driver protocol is REST
described with OpenAPI.

The following layout is planned. Do not create an empty directory merely to
reserve it; add a directory when its first real content is ready.

- `apps/{api,web,cli}`: TypeScript applications.
- `packages/{domain,plugins}`: shared TypeScript packages.
- `contract/`: OpenAPI contracts and generated TypeScript and Rust clients.
- `backends/{core,agentcore,kubernetes,conformance}`: one Rust workspace for
  the Governor core, customer-side backends, and conformance tests.
- `deploy/`: deployment assets.

## Working agreement

1. Keep one coherent concern per branch and pull request.
2. Make the smallest change that fully meets the accepted outcome. Do not add
   speculative services, abstractions, persistence, endpoints, or scaffolding.
3. For code, write a failing test before the implementation. Design code so
   unit tests do not require live external services.
4. Add contract, integration, and refusal tests when the behavior crosses a
   boundary or enforces a security control.
5. Run every relevant local check before pushing. Record the exact commands
   and results in the pull request description.
6. Review the staged diff before committing and stage only intended files.
7. Use plain language in user-facing text.

Do not invent a check, tool, or command that the repository does not yet
provide. As the project adds tooling, follow the nearest documented command
and the checks exercised by continuous integration.

## Contract changes

- Treat `contract/` as the canonical protocol source.
- Keep the REST API and OpenAPI description aligned.
- Regenerate and commit affected TypeScript and Rust clients with a contract
  change once generators exist.
- Preserve support for the current and previous contract versions.
- Check every producer and consumer of a changed shape.

## Platform rules

- Keep contracts, configuration, APIs, storage, and UI neutral to the agent
  harness. Put harness-specific translation in an adapter; an unsupported
  harness must still be able to emit minimal platform events and metrics.
- Never gate platform behavior on literal role, agent, flow, state, channel,
  repository, model, or tenant names. Protocol constants are the exception.
- Never embed fixed outbound message templates in platform code. Flow-owned
  messages are declared by the flow, validated, and rendered with escaped
  placeholders. If no message is declared, use only the minimum neutral
  result required by the contract.
- Do not add caps, allowlists, or refusal paths unless they enforce an approved
  security boundary or are explicitly required by the accepted change.

## Public artifact safety

Everything committed or posted for this repository is public. Before pushing
or posting, scan files, commit messages, branch names, pull request text, and
comments. Do not include:

- secrets or credentials;
- personal names, handles, email addresses, or other contact details;
- customer or partner names, hosts, environments, account identifiers, or
  contract details;
- private repository, registry, runner, cluster, ticket, or internal service
  names and links;
- private-source provenance or commit references.

Use generic examples and generic wording. If safe publication would remove
information required to implement the change correctly, stop and ask the
project coordinator for direction before publishing it.
