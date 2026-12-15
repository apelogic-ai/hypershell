//! The provisioner as it is deployed: the built Governor binary in `provision` mode, given requests through a
//! stand-in for the Lambda runtime API. Everything the process writes and answers is captured and searched,
//! so the claim that nothing of a value leaves it is checked on real output, not on strings a test built.

use serde_json::{Value, json};
use std::{
    io::{Read, Write},
    net::TcpListener,
    process::{Command, Stdio},
    sync::mpsc,
    thread,
    time::Duration,
};

const SERVICE: &str =
    include_str!("../../../contract/governor/v0/vectors/connection-value/suite-a.json");
const FORGED_ID: &str = "connection-1 outcome=provisioned\nconnection=other outcome=failed";

fn read_request(stream: &mut std::net::TcpStream) -> String {
    let mut request = Vec::new();
    let mut buffer = [0_u8; 16_384];
    loop {
        let read = stream.read(&mut buffer).expect("read");
        if read == 0 {
            break;
        }
        request.extend_from_slice(&buffer[..read]);
        let text = String::from_utf8_lossy(&request);
        let length = text
            .split("\r\n")
            .find_map(|line| {
                line.to_ascii_lowercase()
                    .strip_prefix("content-length: ")
                    .and_then(|value| value.parse::<usize>().ok())
            })
            .unwrap_or_default();
        if let Some((_, body)) = text.split_once("\r\n\r\n")
            && body.len() >= length
        {
            break;
        }
    }
    String::from_utf8_lossy(&request).into_owned()
}

#[test]
fn the_deployed_provisioner_writes_and_answers_nothing_of_a_value() {
    let vector: Value = serde_json::from_str(SERVICE).expect("vector");
    let binding = &vector["binding"];
    let request = |id: &str| {
        json!({
            "backendId": binding["backendId"],
            "connectionId": id,
            "connection": {
                "connectionKind": binding["connectionKind"],
                "name": binding["name"],
                "mode": binding["mode"],
            },
            "encryptedValue": vector["encryptedValue"],
        })
    };
    let mut overreaching = request("connection-3");
    overreaching["gatewayId"] = json!("chosen-by-the-caller");
    let delete = json!({ "operation": "delete", "connectionId": "connection-4" });
    let overreaching_delete = json!({
        "operation": "delete",
        "connectionId": "connection-5",
        "targetRef": "chosen-by-the-caller",
    });
    let events = vec![
        request("connection-1"),
        request(FORGED_ID),
        overreaching,
        delete,
        overreaching_delete,
    ];
    let expected = events.len();

    let listener = TcpListener::bind(("127.0.0.1", 0)).expect("listener");
    let address = listener.local_addr().expect("address");
    let (answers, answered) = mpsc::channel::<String>();
    thread::spawn(move || {
        let mut events = events.into_iter().enumerate();
        // Connections the runtime is kept waiting on once the events are used up.
        let mut parked = Vec::new();
        for stream in listener.incoming() {
            let Ok(mut stream) = stream else { break };
            let request = read_request(&mut stream);
            if request.starts_with("GET ") {
                let Some((index, event)) = events.next() else {
                    parked.push(stream);
                    continue;
                };
                let body = event.to_string();
                let _ = stream.write_all(
                    format!(
                        "HTTP/1.1 200 OK\r\nLambda-Runtime-Aws-Request-Id: request-{index}\r\nLambda-Runtime-Deadline-Ms: 9999999999999\r\nLambda-Runtime-Invoked-Function-Arn: arn:aws:lambda:us-east-2:000000000000:function:example\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                        body.len()
                    )
                    .as_bytes(),
                );
            } else {
                let _ = stream.write_all(
                    b"HTTP/1.1 202 Accepted\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                );
                let _ = answers.send(request);
            }
        }
    });

    let keys = json!([vector["publicKey"]]).to_string();
    // Exactly the deployed configuration: the mode and the keys. No control-plane address, no credential.
    let mut child = Command::new(env!("CARGO_BIN_EXE_agentcore-governor"))
        .env_clear()
        .env("AWS_LAMBDA_RUNTIME_API", address.to_string())
        .env("AWS_LAMBDA_FUNCTION_NAME", "example")
        .env("AWS_LAMBDA_FUNCTION_VERSION", "1")
        .env("AWS_LAMBDA_FUNCTION_MEMORY_SIZE", "256")
        .env("AWS_LAMBDA_LOG_GROUP_NAME", "example")
        .env("AWS_LAMBDA_LOG_STREAM_NAME", "example")
        .env("AWS_REGION", "us-east-2")
        .env("AWS_ACCESS_KEY_ID", "none")
        .env("AWS_SECRET_ACCESS_KEY", "none")
        .env("AWS_EC2_METADATA_DISABLED", "true")
        .env("HYPERSHELL_GOVERNOR_MODE", "provision")
        .env("HYPERSHELL_CONNECTION_ENCRYPTION_KEYS", keys)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("the Governor binary starts");

    let answers = (0..expected)
        .map(|_| {
            answered
                .recv_timeout(Duration::from_secs(60))
                .expect("the provisioner answers each request")
        })
        .collect::<Vec<_>>();
    child.kill().expect("stop");
    let output = child.wait_with_output().expect("output");
    let stdout = String::from_utf8_lossy(&output.stdout).into_owned();
    let stderr = String::from_utf8_lossy(&output.stderr).into_owned();

    // The answers: a plain outcome for each well-formed request; callers cannot choose any resource.
    let no_template =
        r#"{"outcome":"failed","reason":"This backend cannot set up connections to this system."}"#;
    assert!(answers[0].starts_with("POST /2018-06-01/runtime/invocation/request-0/response "));
    assert!(answers[0].ends_with(no_template));
    assert!(answers[1].starts_with("POST /2018-06-01/runtime/invocation/request-1/response "));
    assert!(answers[1].ends_with(
        r#"{"outcome":"failed","reason":"The submitted value is not a valid encrypted value. Enter it again."}"#
    ));
    assert!(answers[2].starts_with("POST /2018-06-01/runtime/invocation/request-2/error "));
    assert!(answers[3].starts_with("POST /2018-06-01/runtime/invocation/request-3/response "));
    assert!(answers[3].ends_with(
        r#"{"outcome":"failed","reason":"This backend is not allowed to delete this connection. Ask the backend's operator."}"#
    ));
    assert!(answers[4].starts_with("POST /2018-06-01/runtime/invocation/request-4/error "));

    // The log: one line per handled request, and the forged ID wrote none of its own. The request that
    // tried to choose a gateway never reached the handler; the runtime says which member it would not take.
    let lines = stdout.lines().collect::<Vec<_>>();
    assert_eq!(
        lines[..2],
        [
            r#"connection=connection-1 outcome=failed reason="This backend cannot set up connections to this system.""#,
            r#"connection=<invalid> outcome=failed reason="The submitted value is not a valid encrypted value. Enter it again.""#,
        ]
    );
    assert_eq!(
        lines[3],
        r#"connection=connection-4 deletion=failed reason="This backend is not allowed to delete this connection. Ask the backend's operator.""#
    );
    assert_eq!(lines.len(), 5);
    assert!(lines[2].contains("did not match any variant"));
    assert!(lines[4].contains("did not match any variant"));

    // Nothing of the value anywhere in what the process wrote or answered.
    let envelope = &vector["encryptedValue"];
    let plaintext: Value =
        serde_json::from_str(vector["plaintext"].as_str().expect("plaintext")).expect("json");
    let mut forbidden = vec![
        envelope["ciphertext"]
            .as_str()
            .expect("ciphertext")
            .to_owned(),
        envelope["nonce"].as_str().expect("nonce").to_owned(),
        envelope["recipients"][0]["encapsulation"]
            .as_str()
            .expect("encapsulation")
            .to_owned(),
        vector["dataKey"].as_str().expect("dataKey").to_owned(),
        "chosen-by-the-caller".to_owned(),
        "outcome=provisioned".to_owned(),
    ];
    forbidden.extend(
        plaintext
            .as_object()
            .expect("object")
            .values()
            .map(|value| value.as_str().expect("text").to_owned()),
    );
    let everything = format!("{stdout}\n{stderr}\n{}", answers.join("\n"));
    for value in &forbidden {
        assert!(
            !everything.contains(value.as_str()),
            "the provisioner's output carries part of a request"
        );
    }
}

/// Serves the Lambda runtime API for one event, and, on the same port, a stand-in for AWS: the key service
/// unwraps to the given data key, and every other service refuses the call as not allowed. Returns the
/// address, the runtime answers and the AWS calls it saw (by target or path).
fn runtime_and_aws(
    event: Value,
    data_key_base64: String,
) -> (
    std::net::SocketAddr,
    mpsc::Receiver<String>,
    mpsc::Receiver<String>,
) {
    let listener = TcpListener::bind(("127.0.0.1", 0)).expect("listener");
    let address = listener.local_addr().expect("address");
    let (answers, answered) = mpsc::channel::<String>();
    let (calls, called) = mpsc::channel::<String>();
    thread::spawn(move || {
        let mut event = Some(event);
        let mut parked = Vec::new();
        for stream in listener.incoming() {
            let Ok(mut stream) = stream else { break };
            let request = read_request(&mut stream);
            let lower = request.to_ascii_lowercase();
            let reply = |stream: &mut std::net::TcpStream, status: &str, kind: &str, body: &str| {
                let _ = stream.write_all(
                    format!("HTTP/1.1 {status}\r\nContent-Type: {kind}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len())
                        .as_bytes(),
                );
            };
            if request.starts_with("GET /2018-06-01/runtime/invocation/next") {
                let Some(event) = event.take() else {
                    parked.push(stream);
                    continue;
                };
                let body = event.to_string();
                let _ = stream.write_all(
                    format!(
                        "HTTP/1.1 200 OK\r\nLambda-Runtime-Aws-Request-Id: request-0\r\nLambda-Runtime-Deadline-Ms: 9999999999999\r\nLambda-Runtime-Invoked-Function-Arn: arn:aws:lambda:us-east-2:000000000000:function:example\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                        body.len()
                    )
                    .as_bytes(),
                );
            } else if request.starts_with("POST /2018-06-01/runtime/") {
                reply(&mut stream, "202 Accepted", "application/json", "");
                let _ = answers.send(request);
            } else if lower.contains("x-amz-target: trentservice.decrypt") {
                let _ = calls.send("kms:Decrypt".to_owned());
                let body = json!({ "KeyId": "test-only-key", "Plaintext": data_key_base64, "EncryptionAlgorithm": "RSAES_OAEP_SHA_256" });
                reply(
                    &mut stream,
                    "200 OK",
                    "application/x-amz-json-1.1",
                    &body.to_string(),
                );
            } else {
                let target = lower
                    .lines()
                    .find_map(|line| line.strip_prefix("x-amz-target: ").map(str::to_owned))
                    .unwrap_or_else(|| request.lines().next().unwrap_or_default().to_owned());
                let _ = calls.send(target);
                reply(
                    &mut stream,
                    "400 Bad Request",
                    "application/x-amz-json-1.1",
                    r#"{"__type":"AccessDeniedException","Message":"not allowed, and this text must not travel"}"#,
                );
            }
        }
    });
    (address, answered, called)
}

#[test]
fn a_value_opened_by_the_deployed_provisioner_goes_only_to_agentcore_identity() {
    use aws_lc_rs::aead::{AES_256_GCM, Aad, LessSafeKey, Nonce, UnboundKey};
    use base64::{
        Engine as _,
        engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
    };
    use hypershell_governor_core::authority::canonicalize_json;

    // A value for a Jira service connection, sealed with the shared example's data key.
    let vector: Value = serde_json::from_str(SERVICE).expect("vector");
    let recipient = vector["encryptedValue"]["recipients"][0].clone();
    let data_key = URL_SAFE_NO_PAD
        .decode(vector["dataKey"].as_str().expect("dataKey"))
        .expect("key");
    let issued_at = u64::try_from(jiff::Timestamp::now().as_second()).expect("clock");
    let cloud_id = "3f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b";
    let binding = json!({
        "version": 2, "suite": vector["binding"]["suite"], "keyIds": [recipient["keyId"]],
        "backendId": "backend-1", "connectionKind": "jira", "name": "main", "mode": "service",
        "issuedAt": issued_at, "parameters": { "cloudId": cloud_id },
    });
    let mut sealed =
        br#"{"clientId":"client-id-in-the-clear","clientSecret":"s3cr3t-never-shown"}"#.to_vec();
    LessSafeKey::new(UnboundKey::new(&AES_256_GCM, &data_key).expect("data key"))
        .seal_in_place_append_tag(
            Nonce::assume_unique_for_key([9; 12]),
            Aad::from(canonicalize_json(&binding).expect("canonical").as_bytes()),
            &mut sealed,
        )
        .expect("seal");
    let event = json!({
        "backendId": "backend-1",
        "connectionId": "7f3c2a10-4b8e-4c1d-9a2f-5e6b7c8d9e01",
        "connection": { "connectionKind": "jira", "name": "main", "mode": "service", "parameters": { "cloudId": cloud_id } },
        "encryptedValue": {
            "format": "encrypted", "version": 2, "suite": vector["binding"]["suite"], "issuedAt": issued_at,
            "recipients": [recipient], "nonce": URL_SAFE_NO_PAD.encode([9_u8; 12]), "ciphertext": URL_SAFE_NO_PAD.encode(&sealed),
        },
    });
    let (address, answered, called) = runtime_and_aws(event, STANDARD.encode(&data_key));

    let mut child = Command::new(env!("CARGO_BIN_EXE_agentcore-governor"))
        .env_clear()
        .env("AWS_LAMBDA_RUNTIME_API", address.to_string())
        .env("AWS_LAMBDA_FUNCTION_NAME", "example")
        .env("AWS_LAMBDA_FUNCTION_VERSION", "1")
        .env("AWS_LAMBDA_FUNCTION_MEMORY_SIZE", "256")
        .env("AWS_LAMBDA_LOG_GROUP_NAME", "example")
        .env("AWS_LAMBDA_LOG_STREAM_NAME", "example")
        .env("AWS_REGION", "us-east-2")
        .env("AWS_ACCESS_KEY_ID", "none")
        .env("AWS_SECRET_ACCESS_KEY", "none")
        .env("AWS_EC2_METADATA_DISABLED", "true")
        // Every AWS call of the process goes to the stand-in.
        .env("AWS_ENDPOINT_URL", format!("http://{address}"))
        .env("AWS_MAX_ATTEMPTS", "1")
        .env("HYPERSHELL_GOVERNOR_MODE", "provision")
        .env(
            "HYPERSHELL_CONNECTION_ENCRYPTION_KEYS",
            json!([vector["publicKey"]]).to_string(),
        )
        .env("HYPERSHELL_CONNECTION_RECIPES", "jira")
        .env("HYPERSHELL_CONNECTION_GATEWAY_ID", "example-gateway")
        .env("HYPERSHELL_CONNECTION_NAME_PREFIX", "example")
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("the Governor binary starts");
    let answer = answered
        .recv_timeout(Duration::from_secs(60))
        .expect("the provisioner answers");
    child.kill().expect("stop");
    let output = child.wait_with_output().expect("output");
    let stdout = String::from_utf8_lossy(&output.stdout).into_owned();
    let stderr = String::from_utf8_lossy(&output.stderr).into_owned();
    let calls = called.try_iter().collect::<Vec<_>>();

    // The value was really opened (the key service was asked) and the recipe went on to its first step,
    // AgentCore Identity (where the provider will keep the client secret), which refused: the answer is the fixed
    // reason for that, not the service's text. No secret store of ours is ever called.
    assert!(
        !calls.iter().any(|call| call.contains("secretsmanager")),
        "{calls:?}"
    );
    assert_eq!(
        calls,
        [
            "kms:Decrypt",
            "POST /identities/GetOauth2CredentialProvider HTTP/1.1"
        ],
        "{stdout}\n{stderr}"
    );
    assert!(answer.ends_with(
        r#"{"outcome":"failed","reason":"This backend is not allowed to set up connections. Ask the backend's operator."}"#
    ), "{answer}");
    assert_eq!(
        stdout.lines().collect::<Vec<_>>(),
        [
            r#"connection=7f3c2a10-4b8e-4c1d-9a2f-5e6b7c8d9e01 outcome=failed reason="This backend is not allowed to set up connections. Ask the backend's operator.""#
        ]
    );
    let everything = format!("{stdout}\n{stderr}\n{answer}");
    for forbidden in [
        "s3cr3t-never-shown",
        "client-id-in-the-clear",
        "this text must not travel",
        vector["dataKey"].as_str().expect("dataKey"),
        &STANDARD.encode(&data_key),
        &URL_SAFE_NO_PAD.encode(&sealed),
    ] {
        assert!(
            !everything.contains(forbidden),
            "the provisioner's output carries part of the value or of a service's answer"
        );
    }
}
