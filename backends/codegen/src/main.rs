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
    "EncryptedCredential",
    "ProtocolError",
    "RegistrationRequest",
    "RegistrationResponse",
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

    let root = build_root_schema(Path::new(&contract_directory))?;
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
    let mut type_space = TypeSpace::new(&settings);
    type_space.add_root_schema(root_schema)?;

    let formatted = format_rust(quote! { #type_space }.to_string())?;
    let generated = format!(
        "// Generated from contract/governor/v0. Do not edit by hand.\n{}",
        formatted
    );
    fs::write(output, generated)?;
    Ok(())
}

fn build_root_schema(contract_directory: &Path) -> Result<Value, Box<dyn Error>> {
    let openapi: Value = read_json(&contract_directory.join("openapi.json"))?;
    let backend: Value = read_json(&contract_directory.join("backend.schema.json"))?;
    let common: Value = read_json(&contract_directory.join("common.schema.json"))?;

    let components = openapi
        .pointer("/components/schemas")
        .and_then(Value::as_object)
        .ok_or("OpenAPI components.schemas is missing")?;
    let mut definitions = Map::new();
    for name in OPENAPI_TYPES {
        definitions.insert(
            (*name).to_owned(),
            components
                .get(*name)
                .ok_or_else(|| format!("OpenAPI schema {name} is missing"))?
                .clone(),
        );
    }

    let common_definitions = common
        .get("$defs")
        .and_then(Value::as_object)
        .ok_or("common schema definitions are missing")?;
    for name in ["condition", "metadata", "resourceStatus"] {
        definitions.insert(
            name.to_owned(),
            common_definitions
                .get(name)
                .ok_or_else(|| format!("common schema {name} is missing"))?
                .clone(),
        );
    }
    definitions.insert("Backend".to_owned(), backend);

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

fn rewrite_references(value: &mut Value) {
    match value {
        Value::Array(values) => values.iter_mut().for_each(rewrite_references),
        Value::Object(object) => {
            if let Some(reference) = object.get("$ref").and_then(Value::as_str) {
                let rewritten = reference
                    .strip_prefix("#/components/schemas/")
                    .or_else(|| reference.strip_prefix("#/$defs/"))
                    .or_else(|| reference.strip_prefix("common.schema.json#/$defs/"))
                    .map(|name| format!("#/definitions/{name}"));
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
