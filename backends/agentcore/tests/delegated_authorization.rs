use hypershell_agentcore::{
    connection_recipe::JIRA_DELEGATED,
    connection_store::AwsConnectionProviderCleanup,
    delegated_authorization::{
        AgentCoreAuthorizationVault, AuthorizationError, AuthorizationOutcome, AuthorizationPhase,
        AuthorizationRequest, AuthorizationVault, AuthorizationWork, ConsentStart,
        ConsenterVerifier, DIFFERENT_ACCOUNT_REASON, DelegatedConnection, IdentityChecks,
        MISSING_EMAIL_REASON, advance_authorization,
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
            subject_email: Some(" person@example.com ".to_owned()),
            identity_checks: IdentityChecks::default(),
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
            scopes: None,
            identity_checks: IdentityChecks::default(),
        },
        recipe: JIRA_DELEGATED,
    }
}

#[derive(Default)]
struct FakeVault {
    started: Mutex<usize>,
    asked_scopes: Mutex<Vec<Vec<String>>>,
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
        scopes: &[&str],
        _: &str,
    ) -> Result<ConsentStart, AuthorizationError> {
        *self.started.lock().expect("started") += 1;
        self.asked_scopes
            .lock()
            .expect("scopes")
            .push(scopes.iter().map(|scope| (*scope).to_owned()).collect());
        Ok(ConsentStart {
            authorization_url: "https://id.example.test/authorize".to_owned(),
            session_uri: SESSION.to_owned(),
        })
    }

    async fn access_token(
        &self,
        _: &str,
        _: &str,
        scopes: &[&str],
        _: &str,
        _: &str,
    ) -> Result<SecretString, AuthorizationError> {
        self.asked_scopes
            .lock()
            .expect("scopes")
            .push(scopes.iter().map(|scope| (*scope).to_owned()).collect());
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
async fn consent_asks_for_exactly_the_scopes_the_admin_chose() {
    let chosen = vec!["read:jira-work".to_owned(), "offline_access".to_owned()];
    for (scopes, asked) in [
        (Some(chosen.clone()), chosen.clone()),
        // A connection made before admins chose scopes keeps the recipe's defaults.
        (
            None,
            JIRA_DELEGATED
                .scopes
                .iter()
                .map(|scope| (*scope).to_owned())
                .collect(),
        ),
    ] {
        for phase in [AuthorizationPhase::Pending, AuthorizationPhase::Confirmed] {
            let mut work = work(phase);
            work.connection.scopes.clone_from(&scopes);
            let vault = FakeVault::default();
            advance_authorization(
                &work,
                &vault,
                &FakeVerifier(Some("person@example.com")),
                "https://portal.example.test/connections",
            )
            .await;
            assert_eq!(
                vault.asked_scopes.lock().expect("scopes").first(),
                Some(&asked),
                "{phase:?}"
            );
        }
    }
}

#[test]
fn a_connections_scopes_come_from_its_spec_and_a_malformed_list_is_not_taken() {
    let connection = |scopes: Value| {
        json!({
            "apiVersion": "v0", "kind": "Connection",
            "metadata": { "id": "connection-1", "resourceVersion": "connection-version-1", "generation": 1 },
            "spec": {
                "connectionKind": "jira",
                "parameters": { "cloudId": "3f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b" },
                "authorization": { "mode": "delegated", "subjectRef": "user-1", "requestedScopes": scopes }
            },
            "status": {
                "phase": "AwaitingAuthorization",
                "credentialProviderRef": "provider-ref",
                "targetRef": "target-ref"
            }
        })
    };
    let request = json!({
        "apiVersion": "v0", "kind": "AuthorizationRequest",
        "metadata": { "id": "request-1", "resourceVersion": "request-version-1", "generation": 1 },
        "spec": {
            "connectionRef": { "id": "connection-1", "resourceVersion": "connection-version-1" },
            "subjectRef": "user-1",
            "consentOwner": "backend",
            "subjectEmail": "person@example.com",
        },
        "status": { "phase": "Pending" }
    });
    let works = AuthorizationWork::from_resources(
        &[connection(json!(["read:jira-work"])), request.clone()],
        &[JIRA_DELEGATED],
    );
    assert_eq!(
        works[0].connection.scopes,
        Some(vec!["read:jira-work".to_owned()])
    );
    for malformed in [json!("read:jira-work"), json!([1]), json!(["read jira"])] {
        assert!(
            AuthorizationWork::from_resources(
                &[connection(malformed.clone()), request.clone()],
                &[JIRA_DELEGATED],
            )
            .is_empty(),
            "{malformed}"
        );
    }
}

/// Fails the test if the account's email is read at all.
struct NoEmailRead;

impl ConsenterVerifier for NoEmailRead {
    async fn email(
        &self,
        _: &SecretString,
        _: &hypershell_agentcore::connection_recipe::Recipe,
        _: &BTreeMap<String, String>,
    ) -> Result<Option<String>, AuthorizationError> {
        panic!("the account's email must not be read when no check needs it");
    }
}

#[test]
fn every_identity_check_is_on_unless_the_admin_turned_it_off() {
    assert_eq!(
        IdentityChecks::default(),
        IdentityChecks {
            account_email: true,
            same_as_sign_in: true,
            verified_sign_in_email: true,
        }
    );
}

#[tokio::test]
async fn an_admin_may_let_people_approve_with_another_account() {
    let mut work = work(AuthorizationPhase::Confirmed);
    work.connection.identity_checks.same_as_sign_in = false;
    work.request.subject_email = None;
    // Another account's email is accepted; the account must still show an email while that check is on.
    assert_eq!(
        advance_authorization(
            &work,
            &FakeVault::default(),
            &FakeVerifier(Some("someone-else@example.com")),
            "https://portal.example.test/result",
        )
        .await,
        AuthorizationOutcome::Active
    );
    let vault = FakeVault::default();
    assert_eq!(
        advance_authorization(
            &work,
            &vault,
            &FakeVerifier(None),
            "https://portal.example.test/result",
        )
        .await,
        AuthorizationOutcome::Failed {
            reason: MISSING_EMAIL_REASON.to_owned()
        }
    );
    assert_eq!(*vault.deleted.lock().expect("deleted"), ["provider-ref"]);
}

#[tokio::test]
async fn with_both_account_checks_off_the_accounts_email_is_never_read() {
    let mut work = work(AuthorizationPhase::Confirmed);
    work.connection.identity_checks = IdentityChecks {
        account_email: false,
        same_as_sign_in: false,
        verified_sign_in_email: true,
    };
    work.request.subject_email = None;
    let vault = FakeVault::default();
    assert_eq!(
        advance_authorization(
            &work,
            &vault,
            &NoEmailRead,
            "https://portal.example.test/result"
        )
        .await,
        AuthorizationOutcome::Active
    );
    assert_eq!(
        *vault.issued.lock().expect("issued"),
        1,
        "consent still ends with a token"
    );
}

#[tokio::test]
async fn comparing_with_the_sign_in_email_still_needs_the_accounts_email() {
    // Comparing accounts needs the account's email, even if the admin turned that check off on its own.
    let mut work = work(AuthorizationPhase::Confirmed);
    work.connection.identity_checks.account_email = false;
    assert_eq!(
        advance_authorization(
            &work,
            &FakeVault::default(),
            &FakeVerifier(None),
            "https://portal.example.test/result",
        )
        .await,
        AuthorizationOutcome::Failed {
            reason: MISSING_EMAIL_REASON.to_owned()
        }
    );
    assert_eq!(
        advance_authorization(
            &work,
            &FakeVault::default(),
            &FakeVerifier(Some("other@example.com")),
            "https://portal.example.test/result",
        )
        .await,
        AuthorizationOutcome::Failed {
            reason: DIFFERENT_ACCOUNT_REASON.to_owned()
        }
    );
}

fn checks_connection(checks: Option<Value>) -> Value {
    let mut authorization = json!({ "mode": "delegated", "subjectRef": "user-1" });
    if let Some(checks) = checks {
        authorization["identityChecks"] = checks;
    }
    json!({
        "apiVersion": "v0", "kind": "Connection",
        "metadata": { "id": "connection-1", "resourceVersion": "connection-version-1", "generation": 1 },
        "spec": {
            "connectionKind": "jira",
            "parameters": { "cloudId": "3f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b" },
            "authorization": authorization
        },
        "status": { "phase": "AwaitingAuthorization", "credentialProviderRef": "provider-ref", "targetRef": "target-ref" }
    })
}

fn checks_request(checks: Option<Value>, subject_email: Option<&str>) -> Value {
    let mut spec = json!({
        "connectionRef": { "id": "connection-1", "resourceVersion": "connection-version-1" },
        "subjectRef": "user-1",
        "consentOwner": "backend",
    });
    if let Some(checks) = checks {
        spec["identityChecks"] = checks;
    }
    if let Some(email) = subject_email {
        spec["subjectEmail"] = json!(email);
    }
    json!({
        "apiVersion": "v0", "kind": "AuthorizationRequest",
        "metadata": { "id": "request-1", "resourceVersion": "request-version-1", "generation": 1 },
        "spec": spec,
        "status": { "phase": "Pending" }
    })
}

fn joined_checks(connection: Value, request: Value) -> Option<IdentityChecks> {
    AuthorizationWork::from_resources(&[connection, request], &[JIRA_DELEGATED])
        .first()
        .map(|work| work.connection.identity_checks)
}

const ALL_ON: fn() -> Value =
    || json!({ "accountEmail": true, "sameAsSignIn": true, "verifiedSignInEmail": true });
const ALL_OFF: fn() -> Value =
    || json!({ "accountEmail": false, "sameAsSignIn": false, "verifiedSignInEmail": false });

#[test]
fn a_connections_identity_checks_come_from_its_spec() {
    // Absent on both, or the request naming them all on: every check is on.
    assert_eq!(
        joined_checks(
            checks_connection(None),
            checks_request(None, Some("person@example.com"))
        ),
        Some(IdentityChecks::default())
    );
    assert_eq!(
        joined_checks(
            checks_connection(None),
            checks_request(Some(ALL_ON()), Some("person@example.com"))
        ),
        Some(IdentityChecks::default())
    );
    assert_eq!(
        joined_checks(
            checks_connection(Some(ALL_OFF())),
            checks_request(Some(ALL_OFF()), None)
        ),
        Some(IdentityChecks {
            account_email: false,
            same_as_sign_in: false,
            verified_sign_in_email: false,
        })
    );
    // A check that isn't true or false, or a member that isn't a check: the connection is not taken.
    for malformed in [
        json!({ "sameAsSignIn": "no" }),
        json!({ "skipEverything": true }),
        json!(false),
    ] {
        assert_eq!(
            joined_checks(
                checks_connection(Some(malformed.clone())),
                checks_request(None, Some("person@example.com"))
            ),
            None,
            "{malformed}"
        );
    }
}

#[test]
fn a_connection_that_keeps_matching_without_what_it_needs_is_not_taken() {
    // Matching needs the account's email and a verified sign-in email; turning either off without turning
    // matching off is inconsistent, so the backend refuses it rather than give it another meaning.
    for checks in [
        json!({ "verifiedSignInEmail": false }),
        json!({ "accountEmail": false }),
    ] {
        assert_eq!(
            joined_checks(
                checks_connection(Some(checks.clone())),
                checks_request(Some(checks.clone()), Some("person@example.com"))
            ),
            None,
            "{checks}"
        );
    }
}

#[test]
fn a_request_must_carry_exactly_the_connections_checks() {
    // Each check forged on the request alone: refused before the vault.
    for member in ["accountEmail", "sameAsSignIn", "verifiedSignInEmail"] {
        let mut forged = ALL_OFF();
        forged[member] = json!(true);
        if member == "sameAsSignIn" {
            forged["accountEmail"] = json!(true);
            forged["verifiedSignInEmail"] = json!(true);
        }
        let email = (member == "sameAsSignIn").then_some("person@example.com");
        assert_eq!(
            joined_checks(
                checks_connection(Some(ALL_OFF())),
                checks_request(Some(forged), email)
            ),
            None,
            "{member} forged on"
        );
        let mut relaxed = ALL_ON();
        relaxed[member] = json!(false);
        relaxed["sameAsSignIn"] = json!(false);
        assert_eq!(
            joined_checks(checks_connection(None), checks_request(Some(relaxed), None)),
            None,
            "{member} forged off"
        );
    }
    // A request without checks means every check is on, so it does not match a relaxed connection.
    assert_eq!(
        joined_checks(
            checks_connection(Some(ALL_OFF())),
            checks_request(None, None)
        ),
        None
    );
    // The sign-in email is present exactly while the connection compares accounts: missing while matching, or
    // handed over while not matching, is refused.
    assert_eq!(
        joined_checks(
            checks_connection(None),
            checks_request(Some(ALL_ON()), None)
        ),
        None
    );
    assert_eq!(
        joined_checks(
            checks_connection(Some(ALL_OFF())),
            checks_request(Some(ALL_OFF()), Some("person@example.com"))
        ),
        None
    );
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
