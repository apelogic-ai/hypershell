use hypershell_agentcore::{
    connection_recipe::JIRA_DELEGATED,
    connection_store::AwsConnectionProviderCleanup,
    delegated_authorization::{
        AgentCoreAuthorizationVault, AuthorizationError, AuthorizationOutcome, AuthorizationPhase,
        AuthorizationRequest, AuthorizationVault, AuthorizationWork, ConsentStart,
        ConsenterVerifier, DIFFERENT_ACCOUNT_REASON, DelegatedConnection, MISSING_EMAIL_REASON,
        advance_authorization,
    },
};
use hypershell_governor_core::SecretString;
use serde_json::{Value, json};
use std::{collections::BTreeMap, sync::Mutex};

const TOKEN: &str = "provider-token-must-never-escape";
const SESSION: &str = "urn:example:consent-session";

fn work(phase: AuthorizationPhase) -> AuthorizationWork {
    AuthorizationWork {
        request: AuthorizationRequest {
            id: "request-1".to_owned(),
            resource_version: "request-version-1".to_owned(),
            generation: 1,
            connection_id: "connection-1".to_owned(),
            connection_resource_version: "connection-version-1".to_owned(),
            subject_ref: "user-1".to_owned(),
            subject_email: " person@example.com ".to_owned(),
            phase,
            session_uri: (phase == AuthorizationPhase::Confirmed).then(|| SESSION.to_owned()),
        },
        connection: DelegatedConnection {
            id: "connection-1".to_owned(),
            resource_version: "connection-version-1".to_owned(),
            generation: 1,
            connection_kind: "jira".to_owned(),
            subject_ref: "user-1".to_owned(),
            credential_provider_ref: "provider-ref".to_owned(),
            authorization_callback_url: Some(
                "https://identity.example.test/callback/provider".to_owned(),
            ),
            target_ref: "target-ref".to_owned(),
            parameters: BTreeMap::from([(
                "cloudId".to_owned(),
                "3f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b".to_owned(),
            )]),
        },
        recipe: JIRA_DELEGATED,
    }
}

#[derive(Default)]
struct FakeVault {
    started: Mutex<usize>,
    issued: Mutex<usize>,
    completed: Mutex<Vec<(String, String)>>,
    deleted: Mutex<Vec<String>>,
    delete_fail: bool,
}

impl AuthorizationVault for FakeVault {
    async fn start(
        &self,
        _: &str,
        _: &str,
        _: &[&str],
        _: &str,
    ) -> Result<ConsentStart, AuthorizationError> {
        *self.started.lock().expect("started") += 1;
        Ok(ConsentStart {
            authorization_url: "https://id.example.test/authorize".to_owned(),
            session_uri: SESSION.to_owned(),
        })
    }

    async fn access_token(
        &self,
        _: &str,
        _: &str,
        _: &[&str],
        _: &str,
        _: &str,
    ) -> Result<SecretString, AuthorizationError> {
        assert!(
            !self.completed.lock().expect("completed").is_empty(),
            "the consent session must be completed before its token is requested"
        );
        *self.issued.lock().expect("issued") += 1;
        Ok(SecretString::new(TOKEN.to_owned()))
    }

    async fn complete(
        &self,
        subject_ref: &str,
        session_uri: &str,
    ) -> Result<(), AuthorizationError> {
        self.completed
            .lock()
            .expect("completed")
            .push((subject_ref.to_owned(), session_uri.to_owned()));
        Ok(())
    }

    async fn delete_provider(
        &self,
        credential_provider_ref: &str,
    ) -> Result<(), AuthorizationError> {
        if self.delete_fail {
            return Err(AuthorizationError::Unavailable);
        }
        self.deleted
            .lock()
            .expect("deleted")
            .push(credential_provider_ref.to_owned());
        Ok(())
    }
}

struct FakeVerifier(Option<&'static str>);

impl ConsenterVerifier for FakeVerifier {
    async fn email(
        &self,
        access_token: &SecretString,
        recipe: &hypershell_agentcore::connection_recipe::Recipe,
        _: &BTreeMap<String, String>,
    ) -> Result<Option<String>, AuthorizationError> {
        assert_eq!(access_token.expose(), TOKEN);
        let verifier = recipe.consenter.expect("fixed verifier");
        assert_eq!(verifier.operation_id, "getCurrentUser");
        assert_eq!(verifier.email_field, "emailAddress");
        Ok(self.0.map(str::to_owned))
    }
}

#[tokio::test]
async fn pending_consent_publishes_only_the_url_and_session_reference() {
    let vault = FakeVault::default();
    let outcome = advance_authorization(
        &work(AuthorizationPhase::Pending),
        &vault,
        &FakeVerifier(None),
        "https://portal.example.test/result",
    )
    .await;
    assert_eq!(
        outcome,
        AuthorizationOutcome::AwaitingConfirmation(ConsentStart {
            authorization_url: "https://id.example.test/authorize".to_owned(),
            session_uri: SESSION.to_owned(),
        })
    );
    assert_eq!(*vault.issued.lock().expect("issued"), 0);
    assert!(vault.completed.lock().expect("completed").is_empty());
}

#[tokio::test]
async fn consent_is_completed_before_a_trimmed_case_insensitive_email_match_activates() {
    let vault = FakeVault::default();
    let outcome = advance_authorization(
        &work(AuthorizationPhase::Confirmed),
        &vault,
        &FakeVerifier(Some("PERSON@EXAMPLE.COM")),
        "https://portal.example.test/result",
    )
    .await;
    assert_eq!(outcome, AuthorizationOutcome::Active);
    assert_eq!(
        *vault.completed.lock().expect("completed"),
        [("user-1".to_owned(), SESSION.to_owned())]
    );
    assert!(vault.deleted.lock().expect("deleted").is_empty());
}

#[tokio::test]
async fn a_different_or_missing_vendor_email_deletes_the_provider_before_failure() {
    for (vendor_email, reason) in [
        (Some("other@example.com"), DIFFERENT_ACCOUNT_REASON),
        (None, MISSING_EMAIL_REASON),
    ] {
        let vault = FakeVault::default();
        let outcome = advance_authorization(
            &work(AuthorizationPhase::Confirmed),
            &vault,
            &FakeVerifier(vendor_email),
            "https://portal.example.test/result",
        )
        .await;
        assert_eq!(
            outcome,
            AuthorizationOutcome::Failed {
                reason: reason.to_owned()
            }
        );
        assert_eq!(
            *vault.completed.lock().expect("completed"),
            [("user-1".to_owned(), SESSION.to_owned())]
        );
        assert_eq!(
            *vault.deleted.lock().expect("deleted"),
            ["provider-ref".to_owned()]
        );
        let logged = outcome.log_line("request-1");
        for private in [
            TOKEN,
            SESSION,
            "person@example.com",
            vendor_email.unwrap_or_default(),
        ] {
            if !private.is_empty() {
                assert!(
                    !logged.contains(private),
                    "private value reached log: {private}"
                );
            }
        }
    }
}

#[tokio::test]
async fn a_provider_delete_failure_retries_without_activating_or_failing() {
    let vault = FakeVault {
        delete_fail: true,
        ..FakeVault::default()
    };
    let outcome = advance_authorization(
        &work(AuthorizationPhase::Confirmed),
        &vault,
        &FakeVerifier(Some("other@example.com")),
        "https://portal.example.test/result",
    )
    .await;

    assert_eq!(outcome, AuthorizationOutcome::Retry);
    assert_eq!(
        *vault.completed.lock().expect("completed"),
        [("user-1".to_owned(), SESSION.to_owned())]
    );
}

#[test]
fn terminal_or_malformed_requests_are_not_replayed() {
    let connection = json!({
        "apiVersion": "v0", "kind": "Connection",
        "metadata": { "id": "connection-1", "resourceVersion": "connection-version-1", "generation": 1 },
        "spec": {
            "connectionKind": "jira",
            "parameters": { "cloudId": "3f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b" },
            "authorization": { "mode": "delegated", "subjectRef": "user-1" }
        },
        "status": {
            "phase": "AwaitingAuthorization",
            "credentialProviderRef": "provider-ref",
            "authorizationCallbackUrl": "https://identity.example.test/callback/provider",
            "targetRef": "target-ref"
        }
    });
    let request = |phase: &str, subject_email: Option<&str>| {
        json!({
            "apiVersion": "v0", "kind": "AuthorizationRequest",
            "metadata": { "id": "request-1", "resourceVersion": "request-version-1", "generation": 1 },
            "spec": {
                "connectionRef": { "id": "connection-1", "resourceVersion": "connection-version-1" },
                "subjectRef": "user-1",
                "consentOwner": "backend",
                "subjectEmail": subject_email,
            },
            "status": { "phase": phase, "sessionUri": SESSION }
        })
    };
    assert!(
        AuthorizationWork::from_resources(
            &[
                connection.clone(),
                request("Completed", Some("person@example.com"))
            ],
            &[JIRA_DELEGATED],
        )
        .is_empty(),
        "a terminal request cannot replay"
    );
    assert!(
        AuthorizationWork::from_resources(
            &[connection.clone(), request("Confirmed", None)],
            &[JIRA_DELEGATED],
        )
        .is_empty(),
        "a request without a verified subject email is refused before the vault"
    );

    let mut stale_request = request("Confirmed", Some("person@example.com"));
    stale_request["spec"]["connectionRef"]["resourceVersion"] = json!("stale-version");
    assert!(
        AuthorizationWork::from_resources(&[connection.clone(), stale_request], &[JIRA_DELEGATED],)
            .is_empty(),
        "a request for an old connection version is refused before the vault"
    );

    let mut wrong_subject = request("Confirmed", Some("person@example.com"));
    wrong_subject["spec"]["subjectRef"] = json!("user-2");
    assert!(
        AuthorizationWork::from_resources(&[connection.clone(), wrong_subject], &[JIRA_DELEGATED],)
            .is_empty(),
        "a request for a different subject is refused before the vault"
    );

    let mut legacy_connection = connection.clone();
    legacy_connection["status"]
        .as_object_mut()
        .expect("connection status")
        .remove("authorizationCallbackUrl");
    let legacy_work = AuthorizationWork::from_resources(
        &[
            legacy_connection,
            request("Confirmed", Some("person@example.com")),
        ],
        &[JIRA_DELEGATED],
    );
    assert_eq!(
        legacy_work.len(),
        1,
        "an existing delegated account is still picked up"
    );
    assert_eq!(legacy_work[0].connection.authorization_callback_url, None);

    let mut inactive_connection = connection;
    inactive_connection["status"]["phase"] = json!("Failed");
    assert!(
        AuthorizationWork::from_resources(
            &[
                inactive_connection,
                request("Confirmed", Some("person@example.com"))
            ],
            &[JIRA_DELEGATED],
        )
        .is_empty(),
        "a terminal connection cannot request or complete vault work"
    );
}

#[test]
fn authorization_and_cleanup_share_the_deployments_exact_action_sets() {
    let manifest: Value = serde_json::from_str(include_str!(
        "../../../deploy/agentcore/connection-authorization-actions.json"
    ))
    .expect("connection authorization action manifest");
    assert_eq!(
        manifest["vault"],
        json!(AgentCoreAuthorizationVault::required_iam_actions())
    );
    assert_eq!(
        manifest["cleanup"],
        json!(AwsConnectionProviderCleanup::required_iam_actions())
    );
}
