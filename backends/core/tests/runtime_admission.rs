use aws_lc_rs::signature::{Ed25519KeyPair, KeyPair};
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use hypershell_governor_core::authority::{
    AuthorityKeySet, AuthorityVerifier, BackendClock, canonicalize_json,
};
use serde_json::{Value, json};

const BACKEND_ID: &str = "backend-example";
const KEY_ID: &str = "authority-key";
const RUNTIME_ARN: &str =
    "arn:aws:bedrock-agentcore:us-west-2:123456789012:runtime/runtime-example";
const ROLE_ARN: &str = "arn:aws:iam::123456789012:role/runtime-caller";
const PATHED_ROLE_ARN: &str =
    "arn:aws:iam::123456789012:role/aws-reserved/sso.amazonaws.com/runtime-caller";
const ASSUMED_ROLE_ARN: &str =
    "arn:aws:sts::123456789012:assumed-role/runtime-caller/session-example";
const AGENT_ID: &str = "agent-example";
const HARNESS_ID: &str = "harness-example";

#[derive(Clone, Copy)]
struct FixedClock;

impl BackendClock for FixedClock {
    fn unix_nanoseconds(&self) -> i128 {
        1_800_000_000_000_000_000
    }
}

struct Fixture {
    signer: Ed25519KeyPair,
    verifier: AuthorityVerifier<FixedClock>,
}

impl Fixture {
    fn new() -> Self {
        let signer = Ed25519KeyPair::generate().expect("test signing key");
        let keys = AuthorityKeySet::from_json(
            &json!({
                KEY_ID: {
                    "kty": "OKP",
                    "crv": "Ed25519",
                    "x": URL_SAFE_NO_PAD.encode(signer.public_key().as_ref()),
                }
            })
            .to_string(),
        )
        .expect("test key set");
        let verifier = AuthorityVerifier::new(keys, FixedClock, BACKEND_ID.to_owned())
            .expect("authority verifier");
        Self { signer, verifier }
    }

    fn grant(
        &self,
        id: &str,
        policy_sequence: u64,
        runtime_arn: &str,
        caller_principals: Option<Value>,
        not_after: &str,
    ) -> Value {
        self.grant_with_tools(
            id,
            policy_sequence,
            runtime_arn,
            caller_principals,
            not_after,
            json!({ "step-example": ["tool-one", "tool-two"] }),
        )
    }

    fn grant_with_tools(
        &self,
        id: &str,
        policy_sequence: u64,
        runtime_arn: &str,
        caller_principals: Option<Value>,
        not_after: &str,
        tools_by_step: Value,
    ) -> Value {
        self.grant_with_backend_and_tools(
            id,
            policy_sequence,
            runtime_arn,
            caller_principals,
            not_after,
            (BACKEND_ID, tools_by_step),
        )
    }

    fn grant_for_backend(&self, id: &str, policy_sequence: u64, backend_id: &str) -> Value {
        self.grant_with_backend_and_tools(
            id,
            policy_sequence,
            RUNTIME_ARN,
            Some(json!([ROLE_ARN])),
            "2099-01-01T00:00:00Z",
            (
                backend_id,
                json!({ "step-example": ["tool-one", "tool-two"] }),
            ),
        )
    }

    fn grant_with_backend_and_tools(
        &self,
        id: &str,
        policy_sequence: u64,
        runtime_arn: &str,
        caller_principals: Option<Value>,
        not_after: &str,
        backend_and_tools: (&str, Value),
    ) -> Value {
        let (backend_id, tools_by_step) = backend_and_tools;
        let mut principal = json!({ "agentRef": { "id": runtime_arn } });
        if let Some(callers) = caller_principals {
            principal
                .as_object_mut()
                .expect("principal object")
                .insert("callerPrincipals".to_owned(), callers);
        }
        let signed = json!({
            "grantId": id,
            "backendRef": { "id": backend_id },
            "workflowDigest": "sha256:workflow",
            "principal": principal,
            "toolsByStep": tools_by_step,
            "loopBounds": {},
            "spendCap": { "amount": "1.00", "currency": "USD" },
            "policySequence": policy_sequence,
            "notAfter": not_after,
        });
        let canonical = canonicalize_json(&signed).expect("canonical grant");
        let signature = URL_SAFE_NO_PAD.encode(self.signer.sign(canonical.as_bytes()).as_ref());
        json!({
            "apiVersion": "v0",
            "kind": "FlowGrant",
            "metadata": {
                "id": id,
                "generation": 1,
                "resourceVersion": "version-example"
            },
            "spec": {
                "signed": signed,
                "signature": {
                    "algorithm": "Ed25519",
                    "keyId": KEY_ID,
                    "value": signature
                }
            },
            "status": { "observedGeneration": 0, "conditions": [] }
        })
    }

    fn valid_grant(&self, id: &str, policy_sequence: u64) -> Value {
        self.grant(
            id,
            policy_sequence,
            RUNTIME_ARN,
            Some(json!([ROLE_ARN])),
            "2099-01-01T00:00:00Z",
        )
    }

    fn launcher_grant(
        &self,
        id: &str,
        agent_id: &str,
        allowed_harnesses: Value,
        agent_tools: Value,
        launcher_tools: Value,
    ) -> Value {
        let signed = json!({
            "grantId": id,
            "backendRef": { "id": BACKEND_ID },
            "workflowDigest": "sha256:workflow",
            "principal": {
                "agentRef": { "id": agent_id },
                "launcherRef": { "id": RUNTIME_ARN },
                "allowedHarnesses": allowed_harnesses,
                "callerPrincipals": [ROLE_ARN]
            },
            "toolsByStep": agent_tools,
            "launcherToolsByStep": launcher_tools,
            "loopBounds": {},
            "spendCap": { "amount": "1.00", "currency": "USD" },
            "policySequence": 1,
            "notAfter": "2099-01-01T00:00:00Z",
        });
        let canonical = canonicalize_json(&signed).expect("canonical grant");
        let signature = URL_SAFE_NO_PAD.encode(self.signer.sign(canonical.as_bytes()).as_ref());
        json!({
            "apiVersion": "v0",
            "kind": "FlowGrant",
            "metadata": {
                "id": id,
                "generation": 1,
                "resourceVersion": "version-example"
            },
            "spec": {
                "signed": signed,
                "signature": {
                    "algorithm": "Ed25519",
                    "keyId": KEY_ID,
                    "value": signature
                }
            },
            "status": { "observedGeneration": 0, "conditions": [] }
        })
    }
}

#[test]
fn launcher_run_uses_the_overlap_of_launcher_and_agent_tools() {
    let fixture = Fixture::new();
    let grant = fixture.launcher_grant(
        "grant-launcher",
        AGENT_ID,
        json!([HARNESS_ID]),
        json!({ "step-example": ["agent-only", "shared-tool"] }),
        json!({ "step-example": ["launcher-only", "shared-tool"] }),
    );

    let admitted = fixture
        .verifier
        .admit_launcher_run(&[grant], RUNTIME_ARN, ROLE_ARN, AGENT_ID, HARNESS_ID)
        .expect("registered agent and harness are admitted");

    assert_eq!(admitted.allowed_tools(), ["shared-tool"]);
    assert_eq!(admitted.agent_id(), Some(AGENT_ID));
    assert_eq!(admitted.harness_id(), Some(HARNESS_ID));
}

#[test]
fn launcher_run_explains_an_empty_tool_overlap() {
    let fixture = Fixture::new();
    let grant = fixture.launcher_grant(
        "grant-empty-overlap",
        AGENT_ID,
        json!([HARNESS_ID]),
        json!({ "step-example": ["agent-only"] }),
        json!({ "step-example": ["launcher-only"] }),
    );

    let error = fixture
        .verifier
        .admit_launcher_run(&[grant], RUNTIME_ARN, ROLE_ARN, AGENT_ID, HARNESS_ID)
        .expect_err("an empty launcher and agent overlap is refused");

    assert!(error.is_empty_tool_intersection());
    assert_eq!(
        error.to_string(),
        "The launcher and agent have no tools in common."
    );
}

#[test]
fn launcher_run_admits_a_prompt_only_grant_with_no_tools() {
    let fixture = Fixture::new();
    let grant = fixture.launcher_grant(
        "grant-prompt-only",
        AGENT_ID,
        json!([HARNESS_ID]),
        json!({ "step-example": [] }),
        json!({ "step-example": [] }),
    );

    let admitted = fixture
        .verifier
        .admit_launcher_run(&[grant], RUNTIME_ARN, ROLE_ARN, AGENT_ID, HARNESS_ID)
        .expect("a run granted no tools is admitted");

    assert!(admitted.allowed_tools().is_empty());
}

#[test]
fn launcher_run_still_refuses_tools_the_launcher_does_not_share() {
    // The agent asked for tools; none of them are on the launcher. This is not a prompt-only run.
    let fixture = Fixture::new();
    for launcher_tools in [
        json!({ "step-example": [] }),
        json!({ "step-example": ["launcher-only"] }),
    ] {
        let grant = fixture.launcher_grant(
            "grant-no-shared-tools",
            AGENT_ID,
            json!([HARNESS_ID]),
            json!({ "step-example": ["agent-only"] }),
            launcher_tools,
        );

        let error = fixture
            .verifier
            .admit_launcher_run(&[grant], RUNTIME_ARN, ROLE_ARN, AGENT_ID, HARNESS_ID)
            .expect_err("requested tools with no overlap are refused");

        assert!(error.is_empty_tool_intersection());
    }
}

#[test]
fn direct_run_admits_a_prompt_only_grant_with_no_tools() {
    let fixture = Fixture::new();
    let grant = fixture.grant_with_tools(
        "grant-direct-prompt-only",
        1,
        RUNTIME_ARN,
        Some(json!([ROLE_ARN])),
        "2099-01-01T00:00:00Z",
        json!({ "step-example": [] }),
    );

    let admitted = fixture
        .verifier
        .admit_runtime_run(&[grant], RUNTIME_ARN, ROLE_ARN)
        .expect("a direct run granted no tools is admitted");

    assert!(admitted.allowed_tools().is_empty());
}

#[test]
fn launcher_run_refuses_an_unregistered_agent_or_disallowed_harness() {
    let fixture = Fixture::new();
    for (agent_id, harness_id) in [
        ("unregistered-agent", HARNESS_ID),
        (AGENT_ID, "disallowed-harness"),
    ] {
        let grant = fixture.launcher_grant(
            "grant-launcher",
            AGENT_ID,
            json!([HARNESS_ID]),
            json!({ "step-example": ["shared-tool"] }),
            json!({ "step-example": ["shared-tool"] }),
        );

        let error = fixture
            .verifier
            .admit_launcher_run(&[grant], RUNTIME_ARN, ROLE_ARN, agent_id, harness_id)
            .expect_err("unregistered agents and disallowed harnesses are refused");

        assert!(error.is_binding());
    }
}

#[test]
fn launcher_run_refuses_the_wrong_launcher_caller_or_ambiguous_harness_list() {
    let fixture = Fixture::new();
    for (launcher_arn, caller_principal, allowed_harnesses) in [
        (
            "arn:aws:bedrock-agentcore:us-west-2:123456789012:runtime/other-launcher",
            ROLE_ARN,
            json!([HARNESS_ID]),
        ),
        (
            RUNTIME_ARN,
            "arn:aws:iam::123456789012:role/other-caller",
            json!([HARNESS_ID]),
        ),
        (RUNTIME_ARN, ROLE_ARN, json!([HARNESS_ID, HARNESS_ID])),
    ] {
        let grant = fixture.launcher_grant(
            "grant-launcher",
            AGENT_ID,
            allowed_harnesses,
            json!({ "step-example": ["shared-tool"] }),
            json!({ "step-example": ["shared-tool"] }),
        );

        let error = fixture
            .verifier
            .admit_launcher_run(
                &[grant],
                launcher_arn,
                caller_principal,
                AGENT_ID,
                HARNESS_ID,
            )
            .expect_err("launcher identity and harness registration must match exactly");

        assert!(error.is_binding());
    }
}

#[test]
fn launcher_run_refuses_a_missing_or_ambiguous_ceiling() {
    let fixture = Fixture::new();
    for (id, launcher_tools) in [
        ("grant-no-launcher-step", json!({})),
        (
            "grant-several-launcher-steps",
            json!({ "step-one": ["shared-tool"], "step-two": ["shared-tool"] }),
        ),
    ] {
        let grant = fixture.launcher_grant(
            id,
            AGENT_ID,
            json!([HARNESS_ID]),
            json!({ "step-example": ["shared-tool"] }),
            launcher_tools,
        );

        let error = fixture
            .verifier
            .admit_launcher_run(&[grant], RUNTIME_ARN, ROLE_ARN, AGENT_ID, HARNESS_ID)
            .expect_err("a launcher needs exactly one signed ceiling");

        assert!(error.is_binding());
    }
}

#[test]
fn selects_the_newest_matching_grant_then_breaks_ties_by_id() {
    let fixture = Fixture::new();
    let grants = vec![
        fixture.valid_grant("grant-old", 4),
        fixture.valid_grant("grant-a", 5),
        fixture.valid_grant("grant-b", 5),
    ];

    let admitted = fixture
        .verifier
        .admit_runtime_run(&grants, RUNTIME_ARN, ROLE_ARN)
        .expect("matching authority");

    assert_eq!(admitted.grant_id(), "grant-b");
    assert_eq!(admitted.allowed_tools(), ["tool-one", "tool-two"]);
    assert!(admitted.grant_digest().starts_with("sha256:"));
}

#[test]
fn admits_a_direct_role_principal() {
    let fixture = Fixture::new();
    let grant = fixture.valid_grant("grant-direct", 1);

    assert!(
        fixture
            .verifier
            .admit_runtime_run(&[grant], RUNTIME_ARN, ROLE_ARN)
            .is_ok()
    );
}

#[test]
fn admits_an_assumed_role_as_its_iam_role() {
    let fixture = Fixture::new();
    let grant = fixture.valid_grant("grant-assumed", 1);

    assert!(
        fixture
            .verifier
            .admit_runtime_run(&[grant], RUNTIME_ARN, ASSUMED_ROLE_ARN)
            .is_ok()
    );
}

#[test]
fn admits_an_assumed_role_when_the_granted_role_has_an_iam_path() {
    let fixture = Fixture::new();
    let grant = fixture.grant(
        "grant-pathed-role",
        1,
        RUNTIME_ARN,
        Some(json!([PATHED_ROLE_ARN])),
        "2099-01-01T00:00:00Z",
    );

    assert!(
        fixture
            .verifier
            .admit_runtime_run(&[grant], RUNTIME_ARN, ASSUMED_ROLE_ARN)
            .is_ok()
    );
}

#[test]
fn refuses_when_no_grant_exists() {
    let fixture = Fixture::new();

    let error = fixture
        .verifier
        .admit_runtime_run(&[], RUNTIME_ARN, ROLE_ARN)
        .expect_err("missing authority is refused");

    assert!(error.is_binding());
}

#[test]
fn refuses_a_grant_for_another_runtime() {
    let fixture = Fixture::new();
    let grant = fixture.grant(
        "grant-other-runtime",
        1,
        "arn:aws:bedrock-agentcore:us-west-2:123456789012:runtime/other-runtime",
        Some(json!([ROLE_ARN])),
        "2099-01-01T00:00:00Z",
    );

    let error = fixture
        .verifier
        .admit_runtime_run(&[grant], RUNTIME_ARN, ROLE_ARN)
        .expect_err("wrong runtime is refused");

    assert!(error.is_binding());
}

#[test]
fn refuses_role_grant_mismatches_and_non_role_entries() {
    let fixture = Fixture::new();
    for (id, principal) in [
        (
            "grant-other-role-name",
            "arn:aws:iam::123456789012:role/path/other-caller",
        ),
        (
            "grant-other-account",
            "arn:aws:iam::210987654321:role/path/runtime-caller",
        ),
        (
            "grant-other-partition",
            "arn:aws-us-gov:iam::123456789012:role/path/runtime-caller",
        ),
        (
            "grant-non-role-principal",
            "arn:aws:iam::123456789012:user/runtime-caller",
        ),
        (
            "grant-assumed-role-principal",
            "arn:aws:sts::123456789012:assumed-role/runtime-caller/session-example",
        ),
        (
            "grant-caller-name-in-path",
            "arn:aws:iam::123456789012:role/runtime-caller/other-caller",
        ),
    ] {
        let grant = fixture.grant(
            id,
            1,
            RUNTIME_ARN,
            Some(json!([principal])),
            "2099-01-01T00:00:00Z",
        );

        let error = fixture
            .verifier
            .admit_runtime_run(&[grant], RUNTIME_ARN, ASSUMED_ROLE_ARN)
            .expect_err("mismatched or non-role authority is refused");

        assert!(error.is_binding());
    }
}

#[test]
fn refuses_malformed_role_arns_in_grants() {
    let fixture = Fixture::new();
    for (id, principal) in [
        (
            "grant-empty-partition",
            "arn::iam::123456789012:role/runtime-caller",
        ),
        ("grant-empty-account", "arn:aws:iam:::role/runtime-caller"),
        (
            "grant-nonempty-region",
            "arn:aws:iam:us-west-2:123456789012:role/runtime-caller",
        ),
        ("grant-empty-role-name", "arn:aws:iam::123456789012:role/"),
        (
            "grant-empty-path-segment",
            "arn:aws:iam::123456789012:role//runtime-caller",
        ),
    ] {
        let grant = fixture.grant(
            id,
            1,
            RUNTIME_ARN,
            Some(json!([principal])),
            "2099-01-01T00:00:00Z",
        );

        let error = fixture
            .verifier
            .admit_runtime_run(&[grant], RUNTIME_ARN, ASSUMED_ROLE_ARN)
            .expect_err("malformed role authority is refused");

        assert!(error.is_binding());
    }
}

#[test]
fn refuses_role_names_that_only_share_an_exact_name_boundary() {
    let fixture = Fixture::new();
    for (id, granted_role, caller_role) in [
        (
            "grant-admin-for-my-admin",
            "arn:aws:iam::123456789012:role/Admin",
            "arn:aws:sts::123456789012:assumed-role/MyAdmin/session-example",
        ),
        (
            "grant-my-admin-for-admin",
            "arn:aws:iam::123456789012:role/MyAdmin",
            "arn:aws:sts::123456789012:assumed-role/Admin/session-example",
        ),
    ] {
        let grant = fixture.grant(
            id,
            1,
            RUNTIME_ARN,
            Some(json!([granted_role])),
            "2099-01-01T00:00:00Z",
        );

        let error = fixture
            .verifier
            .admit_runtime_run(&[grant], RUNTIME_ARN, caller_role)
            .expect_err("partial role-name matches are refused");

        assert!(error.is_binding());
    }
}

#[test]
fn refuses_assumed_roles_with_slashed_sessions() {
    let fixture = Fixture::new();
    for (id, granted_role, caller_role) in [
        (
            "grant-slashed-session",
            ROLE_ARN,
            "arn:aws:sts::123456789012:assumed-role/runtime-caller/session/extra",
        ),
        (
            "grant-role-like-session",
            "arn:aws:iam::123456789012:role/Admin",
            "arn:aws:sts::123456789012:assumed-role/runtime-caller/Admin/x",
        ),
    ] {
        let grant = fixture.grant(
            id,
            1,
            RUNTIME_ARN,
            Some(json!([granted_role])),
            "2099-01-01T00:00:00Z",
        );

        let error = fixture
            .verifier
            .admit_runtime_run(&[grant], RUNTIME_ARN, caller_role)
            .expect_err("assumed-role sessions containing slashes are refused");

        assert!(error.is_binding());
    }
}

#[test]
fn refuses_a_grant_without_allowed_callers() {
    let fixture = Fixture::new();
    let grant = fixture.grant(
        "grant-no-callers",
        1,
        RUNTIME_ARN,
        None,
        "2099-01-01T00:00:00Z",
    );

    let error = fixture
        .verifier
        .admit_runtime_run(&[grant], RUNTIME_ARN, ROLE_ARN)
        .expect_err("missing caller list is refused");

    assert!(error.is_binding());
}

#[test]
fn refuses_empty_wildcard_and_prefix_caller_entries() {
    let fixture = Fixture::new();
    for (id, callers) in [
        ("grant-empty-callers", json!([])),
        ("grant-wildcard-caller", json!(["*"])),
        (
            "grant-prefix-caller",
            json!(["arn:aws:iam::123456789012:role/runtime-*"]),
        ),
    ] {
        let grant = fixture.grant(id, 1, RUNTIME_ARN, Some(callers), "2099-01-01T00:00:00Z");

        let error = fixture
            .verifier
            .admit_runtime_run(&[grant], RUNTIME_ARN, ROLE_ARN)
            .expect_err("caller entries match exact role ARNs only");

        assert!(error.is_binding());
    }
}

#[test]
fn ignores_untrusted_higher_sequence_grants() {
    let fixture = Fixture::new();
    let valid = fixture.valid_grant("grant-valid", 1);
    let mut unsigned = fixture.valid_grant("grant-unsigned", 999);
    *unsigned
        .pointer_mut("/spec/signature/value")
        .expect("signature value") = json!("");
    let wrong_backend = fixture.grant_for_backend("grant-wrong-backend", 1_000, "other-backend");

    let admitted = fixture
        .verifier
        .admit_runtime_run(&[valid, unsigned, wrong_backend], RUNTIME_ARN, ROLE_ARN)
        .expect("valid lower-sequence authority wins");

    assert_eq!(admitted.grant_id(), "grant-valid");
}

#[test]
fn refuses_a_grant_without_exactly_one_tool_list() {
    let fixture = Fixture::new();
    for (id, tools_by_step) in [
        ("grant-no-steps", json!({})),
        (
            "grant-several-steps",
            json!({ "step-one": ["tool-one"], "step-two": ["tool-two"] }),
        ),
    ] {
        let grant = fixture.grant_with_tools(
            id,
            1,
            RUNTIME_ARN,
            Some(json!([ROLE_ARN])),
            "2099-01-01T00:00:00Z",
            tools_by_step,
        );

        let error = fixture
            .verifier
            .admit_runtime_run(&[grant], RUNTIME_ARN, ROLE_ARN)
            .expect_err("zero or several tool lists are refused");

        assert!(error.is_binding());
    }
}

#[test]
fn refuses_an_expired_matching_grant() {
    let fixture = Fixture::new();
    let grant = fixture.grant(
        "grant-expired",
        1,
        RUNTIME_ARN,
        Some(json!([ROLE_ARN])),
        "2026-01-01T00:00:00Z",
    );

    let error = fixture
        .verifier
        .admit_runtime_run(&[grant], RUNTIME_ARN, ROLE_ARN)
        .expect_err("expired authority is refused");

    assert!(error.is_expired());
}
