# Resource scope for tools and containers

Status: proposed design. This document defines the intended contract and
enforcement boundaries; it does not implement them.

## Purpose

A connection can often reach more external data than one workflow step should
use. Tool authority therefore needs two independent dimensions:

- `toolsByStep` says which tools a step may call; and
- resource scope says which vendor containers those calls may touch through
  each connection.

For one step, effective tool access is the intersection of the connection's
vendor-enforced reach and the signed grant's tools × containers. A connection
is the outer credential boundary. The grant only narrows that boundary; it
never widens the connection or substitutes a separate service account per
role.

The design remains neutral to connector, workflow, role, repository, channel,
and tenant names. Connector-specific knowledge lives in catalog data, not in
the enforcement core.

## Decisions and invariants

1. Scope has the same per-step granularity as `toolsByStep`. Different steps
   may use the same connection with different container scope.
2. Every connection used by a step with granted tools has explicit scope.
   Missing scope and an empty identifier list are refused when the FlowGrant
   is created. Broad access is written as `all`; it is never inferred.
3. A restricted scope contains vendor-stable identifiers, not display names.
   Display names may accompany identifiers in user interfaces but are not
   signed authority.
4. Container-type names, connection identifiers, tool names, and vendor
   identifiers are open value sets. The platform does not embed connector
   names or a fixed container catalog.
5. Patterns and wildcards are not supported in the first version. `all` is the
   only broad value and means the connection's reach at call time.
6. A scope on a container includes its descendants according to the nesting in
   the connector description.
7. The agent never receives an out-of-scope top-level object. A connector may
   fetch a broader response internally only when the interceptor can filter it
   before release.
8. A resource-scope refusal is returned to the agent in plain language and is
   also recorded as the run's tool-call event.

## FlowGrant contract change

The signed FlowGrant gains `scopeByStep` beside `toolsByStep`. A separate field
keeps the current tool ceiling stable and makes the step-to-step scope change
visible. Nesting scope inside the existing `toolsByStep` values would change
the meaning of that field and make compatibility harder to read.

The new contract version requires `scopeByStep` in the signed payload. It may
be `{}` only when no step grants tools. The signed authority remains strict at
its outer shape, while step identifiers, connection identifiers, and container
types remain open keys.

Illustrative signed fields:

```json
{
  "toolsByStep": {
    "step-a": ["search-items", "update-item"],
    "step-b": ["read-item"]
  },
  "scopeByStep": {
    "step-a": {
      "connection-a": {
        "workspace": ["stable-workspace-id"],
        "collection": ["stable-collection-id"]
      }
    },
    "step-b": {
      "connection-a": {
        "collection": "all"
      }
    }
  }
}
```

The corresponding schema shape is deliberately generic:

```json
{
  "scopeByStep": {
    "type": "object",
    "additionalProperties": {
      "type": "object",
      "additionalProperties": {
        "type": "object",
        "minProperties": 1,
        "additionalProperties": {
          "oneOf": [
            { "const": "all" },
            {
              "type": "array",
              "minItems": 1,
              "uniqueItems": true,
              "items": { "type": "string", "minLength": 1 }
            }
          ]
        }
      }
    }
  }
}
```

Schema validation establishes the value form. Grant-creation validation
establishes the relationship to the tool catalog:

- each granted tool resolves to exactly one connection through the flow and
  catalog binding;
- the matching `scopeByStep` step and connection exist;
- every container type that the tool can touch has a non-empty identifier list
  or `all` at that type or at one of its ancestors in the connector
  description;
- an ancestor scope covers its descendants, while a value declared for a
  descendant type narrows inherited coverage at and below that type; and
- a list uses the connector's stable identifier syntax, or the value is
  exactly `all`. This is format validation and does not require a live vendor
  lookup when the grant is created.

A step cannot borrow scope from another step. A connection cannot borrow scope
from another connection. A step with no granted tools does not require a scope
entry. Extra future container types remain readable because the key space is
open, but they do not replace scope required by the selected tools.

Because scope changes signed authority, a later contract implementation must
update the canonical schema, examples, semantic validation, TypeScript and
Rust generated types, and every FlowGrant producer and consumer together. The
current and immediately previous contract versions remain supported during
the compatibility window.

## Connector description

Each connector ships a resource-scope description in the same versioned
artifact as its tool catalog. The catalog and description share one identity
or digest so a tool definition cannot silently drift from its scope rules.
The enforcement core interprets the neutral description and contains no
vendor-specific selectors.

A description provides:

- container types and parent relationships;
- for every tool, every container a request can touch;
- how an adapter obtains a container from arguments;
- whether a write to an existing object requires a current-container lookup;
- how a create call identifies its destination container; and
- how response objects expose their container for collection filtering or a
  single-object release check.

Illustrative format:

```yaml
apiVersion: v0
kind: ConnectorDescription
catalogDigest: sha256:1111111111111111111111111111111111111111111111111111111111111111
containers:
  collection:
    parent: workspace
  item:
    parent: collection
tools:
  update-item:
    before:
      - containerType: collection
        currentContainer:
          objectIdArgument: /itemId
          resolver: current-item-container
  create-item:
    before:
      - containerType: collection
        destinationArgument: /collectionId
  search-items:
    after:
      shape: collection
      items: /items
      containerType: collection
      containerId: /collectionId
  read-item:
    after:
      shape: single
      containerType: collection
      containerId: /collectionId
```

The names in this example are catalog data, not platform constants. The final
descriptor schema may use JSON Pointers or adapter-owned resolvers, but it must
make the same facts deterministic and testable. Resolver output is a neutral
container type and stable identifier; credentials and vendor-native response
objects do not cross into the grant.

A tool without a description is refused unless every container type declared
by that connector catalog is explicitly `all` for the step and connection. A
free-form query is available under restricted scope only when its connector
can constrain the query and re-check results, or can safely filter every result
before release.

## Interceptor flow

The tool interceptor applies scope at the existing customer-side enforcement
boundary:

1. Verify the run token and held signed authority as today.
2. Resolve the current step, granted tool, and its one connection from the
   catalog. Refuse if the tool is absent from `toolsByStep`.
3. Load `scopeByStep[current step][connection]` and the connector description
   shipped with that tool catalog. Refuse a missing, empty, or incompatible
   scope before calling the connector.
4. Resolve every pre-call container named by the description. Direct reads use
   argument identifiers. A write to an existing object looks up the object's
   current container immediately before forwarding the write. A create acts on
   its destination container.
5. Require every resolved container to be within the explicit scope, including
   ancestor coverage defined by the connector description. If any container is
   out of scope or cannot be resolved, return a refusal and do not call the
   target.
6. Forward the call through the selected connection.
7. Before returning data to the agent, drop out-of-scope objects from search or
   listing results. Release a single-object read only when its resolved current
   container is in scope. If the response cannot be resolved safely, refuse the
   response rather than release it.
8. Record the decision as the existing `toolCall` RunEvent. A scope refusal has
   decision effect `deny`, outcome status `notExecuted` when stopped before the
   target, and a plain-language reason without out-of-scope identifiers or
   vendor errors.

A single-object response withheld after a successful target call is still a
refusal to release data. Its event records `deny`, the target's actual outcome,
and a plain-language reason that the response was withheld. Collection
filtering records the actual call outcome without including removed objects in
event payloads.

The pre-call and post-call checks use the same step, connection, signed scope,
and connector-description version. Agent-supplied container labels never
replace stable identifiers resolved by the connector.

## Refusal and boundary tests

Grant creation and contract tests cover:

- tools granted with missing `scopeByStep`;
- a granted step missing its scope entry;
- a used connection missing from that step;
- an empty connection scope or empty identifier list;
- a required container type with scope at neither that type nor any ancestor;
- an unrelated container type not satisfying a required type's scope;
- a pattern or wildcard used instead of stable identifiers or `all`;
- different scope for the same connection in two steps, with no cross-step
  borrowing;
- no granted tools with an empty scope map;
- explicit `all` and non-empty stable identifier lists;
- unknown future step, connection, and container-type keys remaining open; and
- signature or digest failure after scope is changed.

Interceptor tests cover:

- an in-scope argument-derived read;
- an out-of-scope argument refused before the connector call;
- a call touching multiple containers where one is out of scope;
- descendant access through an in-scope ancestor;
- descendant scope narrowing access inherited from an ancestor;
- an existing-object write using the current container rather than a stale or
  caller-supplied container;
- refusal when the current-container lookup fails or resolves out of scope;
- create checked against the destination container;
- a missing tool description under restricted scope;
- explicit `all` following the connection's current vendor-enforced reach;
- out-of-scope collection results removed before release;
- an in-scope single-object read released and an out-of-scope one refused;
- an unresolvable response withheld;
- no target call on a pre-call refusal; and
- one plain-language `toolCall` refusal event with `deny` and `notExecuted`.

Tests use generic connector fixtures and stable opaque identifiers. They do not
require a live external service.

## Open decisions

### Objects moved during a write

An object can move after its current container is checked and before a write
commits. The later implementation must choose between a vendor conditional
write where available, or a post-write check with an explicit residual-risk
record where no atomic option exists. The connector description needs to state
which guarantee its adapter can provide.

### References inside allowed results

An in-scope top-level object can contain a link, embedded preview, or summary
of an out-of-scope object. The later implementation must decide whether the
first release filters only top-level objects or recursively removes such
references. Until that decision is made, connector descriptions must identify
fields that can carry cross-container references so the gap is testable and
documented.

## Later implementation slices

1. **Contract and creation validation:** add the versioned `scopeByStep` shape,
   examples, generated clients, catalog-based semantic validation, and refusal
   tests. Do not deploy definitions that use it until the platform version is
   available.
2. **Catalog descriptions:** publish the neutral connector-description format
   with tool catalogs, container nesting, adapter resolvers, and conformance
   fixtures.
3. **Held authority and pre-call enforcement:** carry the admitted per-step
   scope into backend-local authority, enforce argument, current-container,
   and destination checks, and record pre-call refusals.
4. **Post-call enforcement:** filter collection results, gate single-object
   reads, and prove that out-of-scope top-level objects never reach the agent.
5. **Connector expansion and race handling:** add connector descriptions one at
   a time, resolve the two open decisions, and add live conformance only after
   deterministic unit and boundary coverage is complete.

Each slice is independently reviewable. No slice introduces connector names,
fixed workflow text, resource caps, or an implicit broad scope into shared
platform code.
