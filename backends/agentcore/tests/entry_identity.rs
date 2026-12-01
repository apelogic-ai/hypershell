use http::{HeaderMap, HeaderValue};
use hypershell_agentcore::entry_identity::{
    ENTRY_BINDING_HEADER, IDENTITY_REQUEST_HEADER, IamIdentityVerifier, IdentityClock,
    IdentityError, StsIdentityClient,
};
use jiff::Timestamp;
use reqwest::Url;
use std::{future::Future, sync::Arc};
use tokio::sync::Mutex;

const ENTRY_GATEWAY_ARN: &str = "arn:aws:bedrock-agentcore:us-east-2:111122223333:gateway/example";
const CALLER_ARN: &str = "arn:aws:sts::111122223333:assumed-role/example-caller/example-session";

#[derive(Clone)]
struct FixedClock(Timestamp);

impl IdentityClock for FixedClock {
    fn now(&self) -> Timestamp {
        self.0
    }
}

#[derive(Clone)]
struct StubSts {
    result: Result<String, IdentityError>,
    requests: Arc<Mutex<Vec<(String, String)>>>,
}

impl StubSts {
    fn succeeds() -> Self {
        Self {
            result: Ok(CALLER_ARN.to_owned()),
            requests: Arc::new(Mutex::new(Vec::new())),
        }
    }

    fn fails() -> Self {
        Self {
            result: Err(IdentityError::refused()),
            requests: Arc::new(Mutex::new(Vec::new())),
        }
    }
}

impl StsIdentityClient for StubSts {
    fn get_caller_identity(
        &self,
        url: Url,
        entry_binding: &str,
    ) -> impl Future<Output = Result<String, IdentityError>> + Send {
        let result = self.result.clone();
        let requests = Arc::clone(&self.requests);
        let entry_binding = entry_binding.to_owned();
        async move {
            requests.lock().await.push((url.to_string(), entry_binding));
            result
        }
    }
}

fn clock() -> FixedClock {
    FixedClock("2026-12-01T04:22:30Z".parse().expect("fixed timestamp"))
}

fn presigned_url() -> String {
    concat!(
        "https://sts.us-east-2.amazonaws.com/?",
        "Action=GetCallerIdentity&",
        "Version=2011-06-15&",
        "X-Amz-Algorithm=AWS4-HMAC-SHA256&",
        "X-Amz-Credential=example%2F20261201%2Fus-east-2%2Fsts%2Faws4_request&",
        "X-Amz-Date=20261201T042200Z&",
        "X-Amz-Expires=60&",
        "X-Amz-SignedHeaders=host%3Bx-hypershell-entry&",
        "X-Amz-Signature=0123456789abcdef"
    )
    .to_owned()
}

fn headers(url: &str, gateway_arn: Option<&str>) -> HeaderMap {
    let mut headers = HeaderMap::new();
    headers.insert(
        IDENTITY_REQUEST_HEADER,
        HeaderValue::from_str(url).expect("identity request header"),
    );
    if let Some(gateway_arn) = gateway_arn {
        headers.insert(
            ENTRY_BINDING_HEADER,
            HeaderValue::from_str(gateway_arn).expect("entry binding header"),
        );
    }
    headers
}

fn verifier(sts: StubSts) -> IamIdentityVerifier<FixedClock, StubSts> {
    IamIdentityVerifier::new("us-east-2", "amazonaws.com", clock(), sts)
}

async fn assert_refused_without_sts(url: String) {
    let sts = StubSts::succeeds();
    let requests = Arc::clone(&sts.requests);
    assert!(
        verifier(sts)
            .verify(&headers(&url, Some(ENTRY_GATEWAY_ARN)), ENTRY_GATEWAY_ARN)
            .await
            .is_err()
    );
    assert!(requests.lock().await.is_empty());
}

#[tokio::test]
async fn verifies_a_short_lived_request_bound_to_this_entry_gateway() {
    let sts = StubSts::succeeds();
    let requests = Arc::clone(&sts.requests);
    let principal = verifier(sts)
        .verify(
            &headers(&presigned_url(), Some(ENTRY_GATEWAY_ARN)),
            ENTRY_GATEWAY_ARN,
        )
        .await
        .expect("valid identity request");

    assert_eq!(principal, CALLER_ARN);
    assert_eq!(requests.lock().await.len(), 1);
    assert_eq!(requests.lock().await[0].1, ENTRY_GATEWAY_ARN);
}

#[tokio::test]
async fn refuses_a_request_for_the_wrong_sts_host() {
    let url = presigned_url().replace("sts.us-east-2.amazonaws.com", "sts.us-west-2.amazonaws.com");
    assert!(
        verifier(StubSts::succeeds())
            .verify(&headers(&url, Some(ENTRY_GATEWAY_ARN)), ENTRY_GATEWAY_ARN)
            .await
            .is_err()
    );
}

#[tokio::test]
async fn refuses_a_request_for_another_sts_action() {
    let url = presigned_url().replace("Action=GetCallerIdentity", "Action=GetSessionToken");
    assert!(
        verifier(StubSts::succeeds())
            .verify(&headers(&url, Some(ENTRY_GATEWAY_ARN)), ENTRY_GATEWAY_ARN)
            .await
            .is_err()
    );
}

#[tokio::test]
async fn refuses_an_expired_presigned_request() {
    let url = presigned_url().replace("20261201T042200Z", "20261201T042000Z");
    assert!(
        verifier(StubSts::succeeds())
            .verify(&headers(&url, Some(ENTRY_GATEWAY_ARN)), ENTRY_GATEWAY_ARN)
            .await
            .is_err()
    );
}

#[tokio::test]
async fn refuses_a_presigned_request_valid_for_more_than_sixty_seconds_without_calling_sts() {
    assert_refused_without_sts(presigned_url().replace("X-Amz-Expires=60", "X-Amz-Expires=61"))
        .await;
}

#[tokio::test]
async fn refuses_an_sts_host_suffix_trick_without_calling_sts() {
    assert_refused_without_sts(
        presigned_url().replace(
            "sts.us-east-2.amazonaws.com",
            "sts.us-east-2.amazonaws.com.example",
        ),
    )
    .await;
}

#[tokio::test]
async fn refuses_an_sts_userinfo_trick_without_calling_sts() {
    assert_refused_without_sts(presigned_url().replace(
        "https://sts.us-east-2.amazonaws.com",
        "https://example@sts.us-east-2.amazonaws.com",
    ))
    .await;
}

#[tokio::test]
async fn refuses_an_sts_url_with_a_port_without_calling_sts() {
    assert_refused_without_sts(presigned_url().replace(
        "sts.us-east-2.amazonaws.com/",
        "sts.us-east-2.amazonaws.com:444/",
    ))
    .await;
}

#[tokio::test]
async fn refuses_a_missing_entry_binding_header() {
    assert!(
        verifier(StubSts::succeeds())
            .verify(&headers(&presigned_url(), None), ENTRY_GATEWAY_ARN)
            .await
            .is_err()
    );
}

#[tokio::test]
async fn refuses_an_unsigned_entry_binding_header() {
    let url = presigned_url().replace(
        "X-Amz-SignedHeaders=host%3Bx-hypershell-entry",
        "X-Amz-SignedHeaders=host",
    );
    assert!(
        verifier(StubSts::succeeds())
            .verify(&headers(&url, Some(ENTRY_GATEWAY_ARN)), ENTRY_GATEWAY_ARN)
            .await
            .is_err()
    );
}

#[tokio::test]
async fn refuses_a_request_bound_to_another_entry_gateway() {
    assert!(
        verifier(StubSts::succeeds())
            .verify(
                &headers(
                    &presigned_url(),
                    Some("arn:aws:bedrock-agentcore:us-east-2:111122223333:gateway/other"),
                ),
                ENTRY_GATEWAY_ARN
            )
            .await
            .is_err()
    );
}

#[tokio::test]
async fn refuses_an_sts_error() {
    assert!(
        verifier(StubSts::fails())
            .verify(
                &headers(&presigned_url(), Some(ENTRY_GATEWAY_ARN)),
                ENTRY_GATEWAY_ARN,
            )
            .await
            .is_err()
    );
}
