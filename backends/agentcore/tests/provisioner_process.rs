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
    let events = vec![request("connection-1"), request(FORGED_ID), overreaching];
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

    // The answers: a plain outcome for the two well-formed requests, a rejected payload for the third.
    let no_template =
        r#"{"outcome":"failed","reason":"This backend cannot set up connections to this system."}"#;
    assert!(answers[0].starts_with("POST /2018-06-01/runtime/invocation/request-0/response "));
    assert!(answers[0].ends_with(no_template));
    assert!(answers[1].starts_with("POST /2018-06-01/runtime/invocation/request-1/response "));
    assert!(answers[1].ends_with(
        r#"{"outcome":"failed","reason":"The submitted value is not a valid encrypted value. Enter it again."}"#
    ));
    assert!(answers[2].starts_with("POST /2018-06-01/runtime/invocation/request-2/error "));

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
    assert_eq!(lines.len(), 3);
    assert!(lines[2].contains("unknown field `gatewayId`"));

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
