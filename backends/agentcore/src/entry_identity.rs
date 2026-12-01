use http::HeaderMap;
use jiff::{Timestamp, civil::DateTime, tz::TimeZone};
use reqwest::{Client, Url, redirect::Policy};
use std::{error::Error, fmt, future::Future};

pub const IDENTITY_REQUEST_HEADER: &str = "x-hypershell-aws-identity";
pub const ENTRY_BINDING_HEADER: &str = "x-hypershell-entry";
const MAX_PRESIGN_SECONDS: u64 = 60;

pub trait IdentityClock: Clone + Send + Sync {
    fn now(&self) -> Timestamp;
}

#[derive(Clone)]
pub struct SystemIdentityClock;

impl IdentityClock for SystemIdentityClock {
    fn now(&self) -> Timestamp {
        Timestamp::now()
    }
}

pub trait StsIdentityClient: Clone + Send + Sync {
    fn get_caller_identity(
        &self,
        url: Url,
        entry_binding: &str,
    ) -> impl Future<Output = Result<String, IdentityError>> + Send;
}

#[derive(Clone)]
pub struct ReqwestStsIdentityClient {
    client: Client,
}

impl ReqwestStsIdentityClient {
    pub fn new() -> Result<Self, IdentityError> {
        let client = Client::builder()
            .redirect(Policy::none())
            .build()
            .map_err(|_| IdentityError::refused())?;
        Ok(Self { client })
    }
}

impl StsIdentityClient for ReqwestStsIdentityClient {
    fn get_caller_identity(
        &self,
        url: Url,
        entry_binding: &str,
    ) -> impl Future<Output = Result<String, IdentityError>> + Send {
        let client = self.client.clone();
        let entry_binding = entry_binding.to_owned();
        async move {
            let response = client
                .get(url)
                .header(ENTRY_BINDING_HEADER, entry_binding)
                .send()
                .await
                .map_err(|_| IdentityError::refused())?;
            if !response.status().is_success() {
                return Err(IdentityError::refused());
            }
            let body = response
                .text()
                .await
                .map_err(|_| IdentityError::refused())?;
            caller_arn(&body).ok_or_else(IdentityError::refused)
        }
    }
}

pub struct IamIdentityVerifier<C, S> {
    expected_host: String,
    expected_gateway_arn: String,
    clock: C,
    sts: S,
}

impl<C, S> IamIdentityVerifier<C, S>
where
    C: IdentityClock,
    S: StsIdentityClient,
{
    #[must_use]
    pub fn new(
        region: &str,
        dns_suffix: &str,
        expected_gateway_arn: impl Into<String>,
        clock: C,
        sts: S,
    ) -> Self {
        Self {
            expected_host: format!("sts.{region}.{dns_suffix}"),
            expected_gateway_arn: expected_gateway_arn.into(),
            clock,
            sts,
        }
    }

    pub async fn verify(&self, headers: &HeaderMap) -> Result<String, IdentityError> {
        let entry_binding = header(headers, ENTRY_BINDING_HEADER)?;
        if entry_binding != self.expected_gateway_arn {
            return Err(IdentityError::refused());
        }
        let url = Url::parse(header(headers, IDENTITY_REQUEST_HEADER)?)
            .map_err(|_| IdentityError::refused())?;
        validate_presigned_request(&url, &self.expected_host, self.clock.now())?;
        self.sts.get_caller_identity(url, entry_binding).await
    }
}

#[derive(Clone, Debug)]
pub struct IdentityError;

impl IdentityError {
    #[must_use]
    pub fn refused() -> Self {
        Self
    }
}

impl fmt::Display for IdentityError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("The caller identity could not be verified.")
    }
}

impl Error for IdentityError {}

fn header<'a>(headers: &'a HeaderMap, name: &str) -> Result<&'a str, IdentityError> {
    headers
        .get(name)
        .and_then(|value| value.to_str().ok())
        .filter(|value| !value.is_empty())
        .ok_or_else(IdentityError::refused)
}

fn validate_presigned_request(
    url: &Url,
    expected_host: &str,
    now: Timestamp,
) -> Result<(), IdentityError> {
    if url.scheme() != "https"
        || url.host_str() != Some(expected_host)
        || url.port().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.path() != "/"
        || url.fragment().is_some()
    {
        return Err(IdentityError::refused());
    }

    let query = url.query_pairs().collect::<Vec<_>>();
    if single_query_value(&query, "Action")? != "GetCallerIdentity"
        || single_query_value(&query, "X-Amz-Algorithm")? != "AWS4-HMAC-SHA256"
        || single_query_value(&query, "X-Amz-Credential")?.is_empty()
        || single_query_value(&query, "X-Amz-Signature")?.is_empty()
    {
        return Err(IdentityError::refused());
    }

    let signed_headers = single_query_value(&query, "X-Amz-SignedHeaders")?;
    let signed_headers = signed_headers.split(';').collect::<Vec<_>>();
    if !signed_headers.contains(&"host") || !signed_headers.contains(&ENTRY_BINDING_HEADER) {
        return Err(IdentityError::refused());
    }

    let expires = single_query_value(&query, "X-Amz-Expires")?
        .parse::<u64>()
        .ok()
        .filter(|expires| (1..=MAX_PRESIGN_SECONDS).contains(expires))
        .ok_or_else(IdentityError::refused)?;
    let signed_at = DateTime::strptime("%Y%m%dT%H%M%SZ", single_query_value(&query, "X-Amz-Date")?)
        .and_then(|datetime| datetime.to_zoned_datetime(TimeZone::UTC))
        .map_err(|_| IdentityError::refused())?
        .timestamp();
    let signed_second = signed_at.as_second();
    let expires = i64::try_from(expires).map_err(|_| IdentityError::refused())?;
    let expires_at = signed_second
        .checked_add(expires)
        .ok_or_else(IdentityError::refused)?;
    if now.as_second() < signed_second || now.as_second() > expires_at {
        return Err(IdentityError::refused());
    }
    Ok(())
}

fn single_query_value<'a>(
    query: &'a [(std::borrow::Cow<'a, str>, std::borrow::Cow<'a, str>)],
    name: &str,
) -> Result<&'a str, IdentityError> {
    let mut values = query
        .iter()
        .filter_map(|(key, value)| (key.as_ref() == name).then_some(value.as_ref()));
    let value = values.next().ok_or_else(IdentityError::refused)?;
    if values.next().is_some() {
        return Err(IdentityError::refused());
    }
    Ok(value)
}

fn caller_arn(body: &str) -> Option<String> {
    let start = body.find("<Arn>")?.checked_add("<Arn>".len())?;
    let end = body[start..].find("</Arn>")?.checked_add(start)?;
    let arn = body[start..end].trim();
    (!arn.is_empty() && !body[end + "</Arn>".len()..].contains("<Arn>")).then(|| arn.to_owned())
}
