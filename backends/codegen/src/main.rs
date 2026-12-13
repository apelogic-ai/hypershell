use quote::quote;
use schemars::schema::RootSchema;
use serde_json::{Map, Value, json};
use std::{
    env,
    error::Error,
    fs,
    io::Write,
    path::Path,
    process::{Command, Stdio},
};
use typify::{TypeSpace, TypeSpaceSettings};

const OPENAPI_TYPES: &[&str] = &[
    "AuthorizationCodeResolveRequest",
    "AuthorizationCodeResolveResponse",
    "AuthorityReference",
    "AuthorityRenewRequest",
    "AuthorityRenewResponse",
    "ConnectionStatusUpdate",
    "EncryptedCredential",
    "EncryptedConnectionValue",
    "ProtocolError",
    "ResourceList",
    "RegistrationRequest",
    "RegistrationResponse",
    "RunEventBatch",
    "RunEventBatchResponse",
    "StatusUpdate",
];

fn main() -> Result<(), Box<dyn Error>> {
    let mut arguments = env::args_os().skip(1);
    let contract_directory = arguments
        .next()
        .ok_or("expected the Governor contract directory")?;
    let output = arguments.next().ok_or("expected an output file")?;
    if arguments.next().is_some() {
        return Err("expected exactly two arguments".into());
    }

    let contract_directory = Path::new(&contract_directory);
    let root = build_root_schema(contract_directory)?;
    let root_schema: RootSchema = serde_json::from_value(root)?;
    let mut settings = TypeSpaceSettings::default();
    settings.with_conversion(
        serde_json::from_value(json!({
            "type": "string",
            "format": "date-time"
        }))?,
        "std::string::String",
        std::iter::empty(),
    );
    for schema in string_conversion_schemas(contract_directory)? {
        settings.with_conversion(
            serde_json::from_value(schema)?,
            "std::string::String",
            std::iter::empty(),
        );
    }
    let mut type_space = TypeSpace::new(&settings);
    type_space.add_root_schema(root_schema)?;

    let formatted = format_rust(quote! { #type_space }.to_string())?;
    let generated = format!(
        "// Generated from contract/governor/v0. Do not edit by hand.\n\
         // JSON Schema oneOf produces string-or-object enums whose variants intentionally differ in size.\n\
         #![allow(clippy::large_enum_variant)]\n{}",
        formatted
    );
    fs::write(output, generated)?;
    Ok(())
}

fn string_conversion_schemas(contract_directory: &Path) -> Result<Vec<Value>, Box<dyn Error>> {
    let common: Value = read_json(&contract_directory.join("common.schema.json"))?;
    let openapi: Value = read_json(&contract_directory.join("openapi.json"))?;
    let mut schemas = vec![
        json!({ "type": "string", "minLength": 1 }),
        json!({ "type": "string", "format": "uuid" }),
    ];
    for pointer in [
        "/$defs/money/properties/amount",
        "/$defs/money/properties/currency",
        "/$defs/authoritySignature/properties/value",
    ] {
        schemas.push(
            common
                .pointer(pointer)
                .ok_or_else(|| format!("common scalar schema {pointer} is missing"))?
                .clone(),
        );
    }
    let held_run_report: Value =
        read_json(&contract_directory.join("held-run-report.schema.json"))?;
    for pointer in ["/$defs/requestDigest", "/$defs/quantity/properties/value"] {
        schemas.push(
            held_run_report
                .pointer(pointer)
                .ok_or_else(|| format!("held-run scalar schema {pointer} is missing"))?
                .clone(),
        );
    }
    schemas.push(
        openapi
            .pointer(
                "/components/schemas/AuthorityRenewResponse/properties/freshness/properties/signature",
            )
            .ok_or("authority renewal signature schema is missing")?
            .clone(),
    );
    Ok(schemas)
}

fn build_root_schema(contract_directory: &Path) -> Result<Value, Box<dyn Error>> {
    let openapi: Value = read_json(&contract_directory.join("openapi.json"))?;
    let mut backend: Value = read_json(&contract_directory.join("backend.schema.json"))?;
    // Typify cannot represent if/then requirements. The control plane applies the per-algorithm key rule
    // before a Backend document is stored, so the Rust model keeps each key's JWK as an open object.
    backend
        .pointer_mut("/properties/spec/properties/encryptionKeys/items")
        .and_then(Value::as_object_mut)
        .ok_or("backend encryption key schema is missing")?
        .remove("allOf");
    let mut connection: Value = read_json(&contract_directory.join("connection.schema.json"))?;
    let mut authorization_request: Value =
        read_json(&contract_directory.join("authorization-request.schema.json"))?;
    // Typify cannot represent if/then requirements. The API validates the
    // Active-phase pair before this resource reaches a Rust consumer.
    connection
        .pointer_mut("/properties/spec/properties/authorization")
        .and_then(Value::as_object_mut)
        .ok_or("connection authorization schema is missing")?
        .remove("allOf");
    // Typify cannot represent the backend-consent conditional. The control plane
    // enforces subjectEmail before the request reaches a Rust consumer.
    authorization_request
        .pointer_mut("/properties/spec")
        .and_then(Value::as_object_mut)
        .ok_or("authorization request spec schema is missing")?
        .remove("allOf");
    // The control plane enforces connection slugs. Keeping their patterns in the
    // Rust model would make typify generate a regex dependency for plain strings.
    for pointer in [
        "/properties/spec/properties/connectionKind",
        "/properties/spec/properties/name",
    ] {
        connection
            .pointer_mut(pointer)
            .and_then(Value::as_object_mut)
            .ok_or_else(|| format!("connection slug schema {pointer} is missing"))?
            .remove("pattern");
    }
    connection
        .pointer_mut("/properties/status")
        .and_then(Value::as_object_mut)
        .ok_or("connection status schema is missing")?
        .remove("allOf");
    // Parameter names and values are plain text to the Governor; the control plane enforces their shapes.
    strip_text_rules(
        connection
            .pointer_mut("/properties/spec/properties/parameters")
            .ok_or("connection parameters schema is missing")?,
    );
    strip_text_rules(
        backend
            .pointer_mut("/properties/spec/properties/capabilities/properties/connectionKinds")
            .ok_or("backend connection kinds schema is missing")?,
    );
    let mut agent_inventory: Value =
        read_json(&contract_directory.join("agent-inventory.schema.json"))?;
    let mut discovery_request: Value =
        read_json(&contract_directory.join("discovery-request.schema.json"))?;
    let mut inventory_report: Value =
        read_json(&contract_directory.join("inventory-report.schema.json"))?;
    let mut run_event: Value = read_json(&contract_directory.join("run-event.schema.json"))?;
    let mut run_request: Value = read_json(&contract_directory.join("run-request.schema.json"))?;
    let common: Value = read_json(&contract_directory.join("common.schema.json"))?;

    let components = openapi
        .pointer("/components/schemas")
        .and_then(Value::as_object)
        .ok_or("OpenAPI components.schemas is missing")?;
    let mut definitions = Map::new();
    for name in OPENAPI_TYPES {
        let mut schema = components
            .get(*name)
            .ok_or_else(|| format!("OpenAPI schema {name} is missing"))?
            .clone();
        if *name == "RegistrationRequest" {
            strip_text_rules(
                schema
                    .pointer_mut("/properties/capabilities/properties/connectionKinds")
                    .ok_or("registration connection kinds schema is missing")?,
            );
        }
        if *name == "ConnectionStatusUpdate" {
            // The API validates this conditional pair; typify does not support
            // if/then schemas, while both fields remain available to producers.
            schema
                .pointer_mut("/properties/status")
                .and_then(Value::as_object_mut)
                .ok_or("connection status update schema is missing")?
                .remove("allOf");
        }
        definitions.insert((*name).to_owned(), schema);
    }
    let mut encrypted_connection_value = components
        .get("ConnectionCreateRequest")
        .and_then(|value| value.pointer("/properties/encryptedValue"))
        .ok_or("connection encrypted value schema is missing")?
        .clone();
    // The Governor decodes these fields itself and refuses what does not decode. Keeping their patterns in the
    // Rust model would make typify generate a regex dependency for plain strings.
    for pointer in [
        "/properties/nonce",
        "/properties/ciphertext",
        "/properties/recipients/items/properties/encapsulation",
    ] {
        encrypted_connection_value
            .pointer_mut(pointer)
            .and_then(Value::as_object_mut)
            .ok_or_else(|| format!("connection encrypted value schema {pointer} is missing"))?
            .remove("pattern");
    }
    definitions
        .get_mut("EncryptedConnectionValue")
        .and_then(|value| value.pointer_mut("/properties/encryptedValue"))
        .ok_or("encrypted connection delivery schema is missing")?
        .clone_from(&encrypted_connection_value);
    definitions.insert(
        "EncryptedAuthorizationMaterial".to_owned(),
        encrypted_connection_value.clone(),
    );

    let common_definitions = common
        .get("$defs")
        .and_then(Value::as_object)
        .ok_or("common schema definitions are missing")?;
    for name in [
        "authoritySignature",
        "condition",
        "metadata",
        "money",
        "objectReference",
        "resourceStatus",
        "strictDigest",
        "strictObjectReference",
    ] {
        definitions.insert(
            name.to_owned(),
            common_definitions
                .get(name)
                .ok_or_else(|| format!("common schema {name} is missing"))?
                .clone(),
        );
    }
    let run_event_object = run_event
        .as_object_mut()
        .ok_or("Run event schema root is not an object")?;
    run_event_object.remove("$defs");
    run_event_object.remove("allOf");
    definitions.insert("Backend".to_owned(), backend);
    definitions.insert("Connection".to_owned(), connection);
    let run_request_status = run_request
        .as_object_mut()
        .ok_or("run request schema root is not an object")?
        .remove("$defs")
        .and_then(|value| value.get("status").cloned())
        .ok_or("run request status schema is missing")?;
    run_request["properties"]["status"] = json!({ "$ref": "#/definitions/RunRequestStatus" });
    definitions.insert("AuthorizationRequest".to_owned(), authorization_request);
    definitions.insert("RunRequestStatus".to_owned(), run_request_status);
    definitions.insert("RunRequest".to_owned(), run_request);
    definitions.insert("RunEvent".to_owned(), run_event);
    let inventory_definitions = agent_inventory
        .as_object_mut()
        .ok_or("Agent inventory schema root is not an object")?
        .remove("$defs")
        .and_then(|value| value.as_object().cloned())
        .ok_or("Agent inventory schema definitions are missing")?;
    for (source, target) in [
        ("agentCoreResource", "AgentInventoryAgentCoreResource"),
        ("credentialProvider", "AgentInventoryCredentialProvider"),
        ("finding", "AgentInventoryFinding"),
        ("edgeGovernance", "AgentInventoryEdgeGovernance"),
        ("fixActor", "AgentInventoryFixActor"),
        ("fixDetail", "AgentInventoryFixDetail"),
        ("fixEntry", "AgentInventoryFixEntry"),
        ("fixEntryKind", "AgentInventoryFixEntryKind"),
        ("fixStep", "AgentInventoryFixStep"),
        ("governanceBackend", "AgentInventoryGovernanceBackend"),
        ("governanceCapability", "AgentInventoryGovernanceCapability"),
        ("governanceControl", "AgentInventoryGovernanceControl"),
        ("governanceEdge", "AgentInventoryGovernanceEdge"),
        ("governanceGraph", "AgentInventoryGovernanceGraph"),
        (
            "governanceGraphStatus",
            "AgentInventoryGovernanceGraphStatus",
        ),
        (
            "governanceGraphValidationError",
            "AgentInventoryGovernanceGraphValidationError",
        ),
        ("governanceIdentity", "AgentInventoryGovernanceIdentity"),
        ("governanceNode", "AgentInventoryGovernanceNode"),
        ("governanceState", "AgentInventoryGovernanceState"),
        ("governanceGap", "AgentInventoryGovernanceGap"),
        ("gateway", "AgentInventoryGateway"),
        ("gatewayCaller", "AgentInventoryGatewayCaller"),
        ("gatewayCallers", "AgentInventoryGatewayCallers"),
        ("gatewayInterceptor", "AgentInventoryGatewayInterceptor"),
        ("gatewayRoutingRule", "AgentInventoryGatewayRoutingRule"),
        ("gatewayRoutingAction", "AgentInventoryGatewayRoutingAction"),
        ("gatewayRateLimit", "AgentInventoryGatewayRateLimit"),
        (
            "gatewayRateLimitValue",
            "AgentInventoryGatewayRateLimitValue",
        ),
        ("policyEngineMember", "AgentInventoryPolicyEngineMember"),
        (
            "gatewayInterceptorSlot",
            "AgentInventoryGatewayInterceptorSlot",
        ),
        (
            "gatewayInterceptorSlots",
            "AgentInventoryGatewayInterceptorSlots",
        ),
        ("gatewayPolicyEngine", "AgentInventoryGatewayPolicyEngine"),
        ("gatewayTarget", "AgentInventoryGatewayTarget"),
        ("gatewayTargetDetail", "AgentInventoryGatewayTargetDetail"),
        ("harness", "AgentInventoryHarness"),
        ("harnessEndpoint", "AgentInventoryHarnessEndpoint"),
        ("harnessEnvironment", "AgentInventoryHarnessEnvironment"),
        ("harnessHook", "AgentInventoryHarnessHook"),
        ("harnessMemory", "AgentInventoryHarnessMemory"),
        ("harnessModel", "AgentInventoryHarnessModel"),
        ("harnessTool", "AgentInventoryHarnessTool"),
        ("harnessVersion", "AgentInventoryHarnessVersion"),
        (
            "inferenceResourceAccess",
            "AgentInventoryInferenceResourceAccess",
        ),
        ("policyEngine", "AgentInventoryPolicyEngine"),
        ("roleInferenceAccess", "AgentInventoryRoleInferenceAccess"),
        (
            "resourcePolicySummary",
            "AgentInventoryResourcePolicySummary",
        ),
        ("runtime", "AgentInventoryRuntime"),
        ("runtimeCaller", "AgentInventoryRuntimeCaller"),
        ("runtimeCallers", "AgentInventoryRuntimeCallers"),
        ("runtimeEndpoint", "AgentInventoryRuntimeEndpoint"),
        ("runtimeInference", "AgentInventoryRuntimeInference"),
        (
            "runtimeInferenceEndpoint",
            "AgentInventoryRuntimeInferenceEndpoint",
        ),
        ("runtimeNetwork", "AgentInventoryRuntimeNetwork"),
        ("neutralFinding", "AgentInventoryNeutralFinding"),
        ("workloadIdentity", "AgentInventoryWorkloadIdentity"),
    ] {
        let mut schema = inventory_definitions
            .get(source)
            .ok_or_else(|| format!("Agent inventory schema {source} is missing"))?
            .clone();
        // Older reports may omit these fields, but the current Rust producer always emits them.
        if source == "runtime" {
            let required = schema
                .get_mut("required")
                .and_then(Value::as_array_mut)
                .ok_or("Agent inventory runtime required fields are missing")?;
            for field in ["governanceState", "governanceGaps"] {
                if !required.iter().any(|value| value.as_str() == Some(field)) {
                    required.push(Value::String(field.to_owned()));
                }
            }
        }
        // The JSON contract enforces these conditionals at ingest. Typify does not support if/then,
        // while the generated producer types must still expose the optional control and check references.
        if matches!(source, "governanceNode" | "edgeGovernance") {
            schema
                .as_object_mut()
                .ok_or_else(|| format!("Agent inventory {source} schema is not an object"))?
                .remove("allOf");
        }
        // The Rust producer checks the endpoint host itself; the control plane enforces the contract's pattern
        // on ingest. A pattern here would make the generated type depend on a regex crate.
        if matches!(
            source,
            "runtimeInferenceEndpoint" | "harnessModel" | "harnessTool"
        ) {
            let host_property = if source == "runtimeInferenceEndpoint" {
                "host"
            } else {
                "endpointHost"
            };
            schema
                .pointer_mut(&format!("/properties/{host_property}"))
                .and_then(Value::as_object_mut)
                .ok_or_else(|| format!("Agent inventory {source} endpoint host is missing"))?
                .remove("pattern");
        }
        rewrite_inventory_references(&mut schema);
        definitions.insert(target.to_owned(), schema);
    }
    let current_inventory_fields = [
        "credentialProviders",
        "harnesses",
        "inferenceAccess",
        "memories",
        "codeInterpreters",
        "browsers",
    ];
    for field in current_inventory_fields {
        agent_inventory
            .pointer_mut(&format!("/properties/{field}/type"))
            .ok_or_else(|| format!("Agent inventory {field} type is missing"))?
            .clone_from(&json!(["array", "null"]));
    }
    rewrite_inventory_references(&mut agent_inventory);
    definitions.insert("AgentInventory".to_owned(), agent_inventory);
    let discovery_definitions = discovery_request
        .as_object_mut()
        .ok_or("Discovery request schema root is not an object")?
        .remove("$defs")
        .and_then(|value| value.as_object().cloned())
        .ok_or("Discovery request schema definitions are missing")?;
    let mut discovery_phase = discovery_definitions
        .get("phase")
        .ok_or("Discovery request phase schema is missing")?
        .clone();
    let mut discovery_status = discovery_definitions
        .get("status")
        .ok_or("Discovery request status schema is missing")?
        .clone();
    discovery_status
        .as_object_mut()
        .ok_or("Discovery request status schema is not an object")?
        .remove("allOf");
    rewrite_discovery_references(&mut discovery_phase);
    rewrite_discovery_references(&mut discovery_status);
    rewrite_discovery_references(&mut discovery_request);
    definitions.insert("DiscoveryRequestPhase".to_owned(), discovery_phase);
    definitions.insert("DiscoveryRequestStatus".to_owned(), discovery_status);
    definitions.insert("DiscoveryRequest".to_owned(), discovery_request);
    rewrite_exact_reference(
        &mut inventory_report,
        "agent-inventory.schema.json",
        "#/definitions/AgentInventory",
    );
    definitions.insert("InventoryReport".to_owned(), inventory_report);
    let mut held_run_report = read_json(&contract_directory.join("held-run-report.schema.json"))?;
    let held_run_definitions = held_run_report
        .as_object_mut()
        .ok_or("Held-run report schema root is not an object")?
        .remove("$defs")
        .and_then(|value| value.as_object().cloned())
        .ok_or("Held-run report schema definitions are missing")?;
    for (source, target) in HELD_RUN_DEFINITIONS {
        let mut schema = held_run_definitions
            .get(*source)
            .ok_or_else(|| format!("Held-run report schema {source} is missing"))?
            .clone();
        rewrite_held_run_references(&mut schema);
        definitions.insert((*target).to_owned(), schema);
    }
    rewrite_held_run_references(&mut held_run_report);
    definitions.insert("HeldRunReport".to_owned(), held_run_report);
    for (file, resource_name, signed_name) in [
        ("flow-grant.schema.json", "FlowGrant", "FlowGrantSigned"),
        (
            "budget-lease.schema.json",
            "BudgetLease",
            "BudgetLeaseSigned",
        ),
        (
            "approval-record.schema.json",
            "ApprovalRecord",
            "ApprovalRecordSigned",
        ),
    ] {
        let mut resource = read_json(&contract_directory.join(file))?;
        let mut signed = resource
            .pointer("/$defs/signed")
            .ok_or_else(|| format!("{file} signed schema is missing"))?
            .clone();
        if resource_name == "ApprovalRecord" {
            for (source, target) in [
                ("heldRun", "ApprovalRecordHeldRun"),
                ("grantedDifference", "ApprovalRecordGrantedDifference"),
            ] {
                let mut schema = resource
                    .pointer(&format!("/$defs/{source}"))
                    .ok_or_else(|| format!("{file} {source} schema is missing"))?
                    .clone();
                rewrite_approval_record_references(&mut schema);
                definitions.insert(target.to_owned(), schema);
            }
            rewrite_approval_record_references(&mut signed);
        }
        resource
            .as_object_mut()
            .ok_or_else(|| format!("{file} root is not an object"))?
            .remove("$defs");
        rewrite_exact_reference(
            &mut resource,
            "#/$defs/signed",
            &format!("#/definitions/{signed_name}"),
        );
        definitions.insert(signed_name.to_owned(), signed);
        definitions.insert(resource_name.to_owned(), resource);
    }

    let response = definitions
        .get_mut("RegistrationResponse")
        .and_then(|value| value.pointer_mut("/properties/backend"))
        .ok_or("registration response backend property is missing")?;
    *response = json!({ "$ref": "#/definitions/Backend" });

    let mut root = json!({
        "$schema": "http://json-schema.org/draft-07/schema#",
        "title": "GovernorContract",
        "type": "object",
        "definitions": definitions,
    });
    rewrite_references(&mut root);
    Ok(root)
}

const HELD_RUN_DEFINITIONS: &[(&str, &str)] = &[
    ("caller", "HeldRunCaller"),
    ("requestDigest", "HeldRunRequestDigest"),
    ("difference", "HeldRunDifference"),
    ("value", "HeldRunValue"),
    ("quantity", "HeldRunQuantity"),
    ("set", "HeldRunSet"),
];

/// Removes the rules on text (`pattern`, `propertyNames`) anywhere under a schema, so typify models the text
/// as plain strings instead of generating a regex dependency.
fn strip_text_rules(value: &mut Value) {
    match value {
        Value::Object(members) => {
            members.remove("pattern");
            members.remove("propertyNames");
            members.values_mut().for_each(strip_text_rules);
        }
        Value::Array(items) => items.iter_mut().for_each(strip_text_rules),
        _ => {}
    }
}

fn rewrite_held_run_references(value: &mut Value) {
    for (source, target) in HELD_RUN_DEFINITIONS {
        rewrite_exact_reference(
            value,
            &format!("#/$defs/{source}"),
            &format!("#/definitions/{target}"),
        );
    }
}

fn rewrite_approval_record_references(value: &mut Value) {
    for (source, target) in HELD_RUN_DEFINITIONS {
        rewrite_exact_reference(
            value,
            &format!("held-run-report.schema.json#/$defs/{source}"),
            &format!("#/definitions/{target}"),
        );
    }
    for (source, target) in [
        ("heldRun", "ApprovalRecordHeldRun"),
        ("grantedDifference", "ApprovalRecordGrantedDifference"),
    ] {
        rewrite_exact_reference(
            value,
            &format!("#/$defs/{source}"),
            &format!("#/definitions/{target}"),
        );
    }
}

fn rewrite_inventory_references(value: &mut Value) {
    for (source, target) in [
        ("agentCoreResource", "AgentInventoryAgentCoreResource"),
        ("credentialProvider", "AgentInventoryCredentialProvider"),
        ("finding", "AgentInventoryFinding"),
        ("edgeGovernance", "AgentInventoryEdgeGovernance"),
        ("fixActor", "AgentInventoryFixActor"),
        ("fixDetail", "AgentInventoryFixDetail"),
        ("fixEntry", "AgentInventoryFixEntry"),
        ("fixEntryKind", "AgentInventoryFixEntryKind"),
        ("fixStep", "AgentInventoryFixStep"),
        ("governanceBackend", "AgentInventoryGovernanceBackend"),
        ("governanceCapability", "AgentInventoryGovernanceCapability"),
        ("governanceControl", "AgentInventoryGovernanceControl"),
        ("governanceEdge", "AgentInventoryGovernanceEdge"),
        ("governanceGraph", "AgentInventoryGovernanceGraph"),
        (
            "governanceGraphStatus",
            "AgentInventoryGovernanceGraphStatus",
        ),
        (
            "governanceGraphValidationError",
            "AgentInventoryGovernanceGraphValidationError",
        ),
        ("governanceIdentity", "AgentInventoryGovernanceIdentity"),
        ("governanceNode", "AgentInventoryGovernanceNode"),
        ("governanceState", "AgentInventoryGovernanceState"),
        ("governanceGap", "AgentInventoryGovernanceGap"),
        ("gateway", "AgentInventoryGateway"),
        ("gatewayCaller", "AgentInventoryGatewayCaller"),
        ("gatewayCallers", "AgentInventoryGatewayCallers"),
        ("gatewayInterceptor", "AgentInventoryGatewayInterceptor"),
        ("gatewayRoutingRule", "AgentInventoryGatewayRoutingRule"),
        ("gatewayRoutingAction", "AgentInventoryGatewayRoutingAction"),
        ("gatewayRateLimit", "AgentInventoryGatewayRateLimit"),
        (
            "gatewayRateLimitValue",
            "AgentInventoryGatewayRateLimitValue",
        ),
        ("policyEngineMember", "AgentInventoryPolicyEngineMember"),
        (
            "gatewayInterceptorSlot",
            "AgentInventoryGatewayInterceptorSlot",
        ),
        (
            "gatewayInterceptorSlots",
            "AgentInventoryGatewayInterceptorSlots",
        ),
        ("gatewayPolicyEngine", "AgentInventoryGatewayPolicyEngine"),
        ("gatewayTarget", "AgentInventoryGatewayTarget"),
        ("gatewayTargetDetail", "AgentInventoryGatewayTargetDetail"),
        ("harness", "AgentInventoryHarness"),
        ("harnessEndpoint", "AgentInventoryHarnessEndpoint"),
        ("harnessEnvironment", "AgentInventoryHarnessEnvironment"),
        ("harnessHook", "AgentInventoryHarnessHook"),
        ("harnessMemory", "AgentInventoryHarnessMemory"),
        ("harnessModel", "AgentInventoryHarnessModel"),
        ("harnessTool", "AgentInventoryHarnessTool"),
        ("harnessVersion", "AgentInventoryHarnessVersion"),
        (
            "inferenceResourceAccess",
            "AgentInventoryInferenceResourceAccess",
        ),
        ("policyEngine", "AgentInventoryPolicyEngine"),
        ("roleInferenceAccess", "AgentInventoryRoleInferenceAccess"),
        (
            "resourcePolicySummary",
            "AgentInventoryResourcePolicySummary",
        ),
        ("runtime", "AgentInventoryRuntime"),
        ("runtimeCaller", "AgentInventoryRuntimeCaller"),
        ("runtimeCallers", "AgentInventoryRuntimeCallers"),
        ("runtimeEndpoint", "AgentInventoryRuntimeEndpoint"),
        ("runtimeInference", "AgentInventoryRuntimeInference"),
        (
            "runtimeInferenceEndpoint",
            "AgentInventoryRuntimeInferenceEndpoint",
        ),
        ("runtimeNetwork", "AgentInventoryRuntimeNetwork"),
        ("neutralFinding", "AgentInventoryNeutralFinding"),
        ("workloadIdentity", "AgentInventoryWorkloadIdentity"),
    ] {
        rewrite_exact_reference(
            value,
            &format!("#/$defs/{source}"),
            &format!("#/definitions/{target}"),
        );
    }
}

fn rewrite_discovery_references(value: &mut Value) {
    rewrite_exact_reference(
        value,
        "#/$defs/phase",
        "#/definitions/DiscoveryRequestPhase",
    );
    rewrite_exact_reference(
        value,
        "#/$defs/status",
        "#/definitions/DiscoveryRequestStatus",
    );
}

fn rewrite_exact_reference(value: &mut Value, source: &str, target: &str) {
    match value {
        Value::Array(values) => values
            .iter_mut()
            .for_each(|value| rewrite_exact_reference(value, source, target)),
        Value::Object(object) => {
            if object.get("$ref").and_then(Value::as_str) == Some(source) {
                object.insert("$ref".to_owned(), Value::String(target.to_owned()));
            }
            object
                .values_mut()
                .for_each(|value| rewrite_exact_reference(value, source, target));
        }
        _ => {}
    }
}

fn rewrite_references(value: &mut Value) {
    match value {
        Value::Array(values) => values.iter_mut().for_each(rewrite_references),
        Value::Object(object) => {
            if let Some(reference) = object.get("$ref").and_then(Value::as_str) {
                let rewritten = match reference {
                    "./discovery-request.schema.json#/$defs/phase" => {
                        Some("#/definitions/DiscoveryRequestPhase".to_owned())
                    }
                    "./run-event.schema.json" => Some("#/definitions/RunEvent".to_owned()),
                    _ => reference
                        .strip_prefix("#/components/schemas/")
                        .or_else(|| reference.strip_prefix("#/$defs/"))
                        .or_else(|| reference.strip_prefix("common.schema.json#/$defs/"))
                        .or_else(|| reference.strip_prefix("./common.schema.json#/$defs/"))
                        .map(|name| format!("#/definitions/{name}")),
                };
                if let Some(rewritten) = rewritten {
                    object.insert("$ref".to_owned(), Value::String(rewritten));
                }
            }
            object.values_mut().for_each(rewrite_references);
        }
        _ => {}
    }
}

fn read_json(path: &Path) -> Result<Value, Box<dyn Error>> {
    Ok(serde_json::from_slice(&fs::read(path)?)?)
}

fn format_rust(source: String) -> Result<String, Box<dyn Error>> {
    let rustfmt = env::var_os("RUSTFMT").unwrap_or_else(|| "rustfmt".into());
    let mut child = Command::new(rustfmt)
        .args(["--edition", "2024", "--emit", "stdout"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    child
        .stdin
        .take()
        .ok_or("rustfmt input was unavailable")?
        .write_all(source.as_bytes())?;
    let output = child.wait_with_output()?;
    if !output.status.success() {
        return Err(format!(
            "rustfmt failed: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        )
        .into());
    }
    Ok(String::from_utf8(output.stdout)?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn root_schema_contains_the_canonical_agent_inventory_shapes() {
        let contract_directory =
            Path::new(env!("CARGO_MANIFEST_DIR")).join("../../contract/governor/v0");
        let root = build_root_schema(&contract_directory).expect("build contract schema");
        let definitions = root
            .pointer("/definitions")
            .and_then(Value::as_object)
            .expect("root definitions");

        for name in [
            "AgentInventory",
            "AgentInventoryAgentCoreResource",
            "AgentInventoryCredentialProvider",
            "AgentInventoryFinding",
            "AgentInventoryGovernanceGap",
            "AgentInventoryGateway",
            "AgentInventoryGatewayCaller",
            "AgentInventoryGatewayCallers",
            "AgentInventoryGatewayInterceptor",
            "AgentInventoryGatewayInterceptorSlot",
            "AgentInventoryGatewayInterceptorSlots",
            "AgentInventoryGatewayPolicyEngine",
            "AgentInventoryGatewayTarget",
            "AgentInventoryGatewayTargetDetail",
            "AgentInventoryHarness",
            "AgentInventoryHarnessEndpoint",
            "AgentInventoryHarnessEnvironment",
            "AgentInventoryHarnessHook",
            "AgentInventoryHarnessMemory",
            "AgentInventoryHarnessModel",
            "AgentInventoryHarnessTool",
            "AgentInventoryHarnessVersion",
            "AgentInventoryInferenceResourceAccess",
            "AgentInventoryPolicyEngine",
            "AgentInventoryResourcePolicySummary",
            "AgentInventoryRuntime",
            "AgentInventoryRuntimeEndpoint",
            "AgentInventoryRuntimeNetwork",
            "AgentInventoryRoleInferenceAccess",
            "AgentInventoryWorkloadIdentity",
            "AuthorizationCodeResolveRequest",
            "AuthorizationCodeResolveResponse",
            "AuthorizationRequest",
            "DiscoveryRequest",
            "DiscoveryRequestPhase",
            "DiscoveryRequestStatus",
            "InventoryReport",
            "EncryptedAuthorizationMaterial",
            "ResourceList",
            "StatusUpdate",
        ] {
            assert!(definitions.contains_key(name), "missing {name}");
        }

        assert_eq!(
            definitions
                .get("AgentInventory")
                .and_then(|schema| schema.pointer("/properties/runtimes/items/$ref"))
                .and_then(Value::as_str),
            Some("#/definitions/AgentInventoryRuntime")
        );
        assert_eq!(
            definitions["AgentInventoryRuntime"]["properties"]["network"]["$ref"],
            "#/definitions/AgentInventoryRuntimeNetwork"
        );
        assert_eq!(
            definitions["AgentInventoryGatewayTarget"]["properties"]["detail"]["$ref"],
            "#/definitions/AgentInventoryGatewayTargetDetail"
        );
        assert_eq!(
            definitions["AgentInventoryGateway"]["properties"]["interceptorSlots"]["$ref"],
            "#/definitions/AgentInventoryGatewayInterceptorSlots"
        );
        assert_eq!(
            definitions["AgentInventory"]["properties"]["credentialProviders"]["items"]["$ref"],
            "#/definitions/AgentInventoryCredentialProvider"
        );
        assert_eq!(
            definitions["AgentInventory"]["properties"]["inferenceAccess"]["items"]["$ref"],
            "#/definitions/AgentInventoryRoleInferenceAccess"
        );
        assert_eq!(
            definitions["AgentInventoryRoleInferenceAccess"]["properties"]["resources"]["items"]["$ref"],
            "#/definitions/AgentInventoryInferenceResourceAccess"
        );
        assert_eq!(
            definitions["AgentInventory"]["properties"]["harnesses"]["items"]["$ref"],
            "#/definitions/AgentInventoryHarness"
        );
        for field in [
            "credentialProviders",
            "harnesses",
            "inferenceAccess",
            "memories",
            "codeInterpreters",
            "browsers",
        ] {
            assert_eq!(
                definitions["AgentInventory"]["properties"][field]["type"],
                json!(["array", "null"]),
                "current Rust producer can emit {field} while reading older reports"
            );
        }
        let runtime_required = definitions["AgentInventoryRuntime"]["required"]
            .as_array()
            .expect("generated runtime required fields");
        for field in ["governanceState", "governanceGaps"] {
            assert!(
                runtime_required
                    .iter()
                    .any(|value| value.as_str() == Some(field)),
                "generated Governor runtime requires {field}"
            );
        }
    }
}
