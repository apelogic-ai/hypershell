// Generated from contract/governor/v0. Do not edit by hand.
#[doc = "`Backend`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct Backend {
    #[serde(rename = "apiVersion")]
    pub api_version: ::serde_json::Value,
    pub kind: ::serde_json::Value,
    pub metadata: Metadata,
    pub spec: BackendSpec,
    pub status: ResourceStatus,
}
#[doc = "`BackendSpec`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct BackendSpec {
    pub capabilities: BackendSpecCapabilities,
    #[serde(rename = "displayName")]
    pub display_name: ::std::string::String,
}
#[doc = "`BackendSpecCapabilities`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct BackendSpecCapabilities {
    #[serde(rename = "modelGateway")]
    pub model_gateway: BackendSpecCapabilitiesModelGateway,
    #[serde(rename = "runtimeContainment")]
    pub runtime_containment: BackendSpecCapabilitiesRuntimeContainment,
    #[serde(rename = "supportedFeatures")]
    pub supported_features: ::std::vec::Vec<::std::string::String>,
}
#[doc = "`BackendSpecCapabilitiesModelGateway`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct BackendSpecCapabilitiesModelGateway {
    pub kind: ::std::string::String,
    #[serde(rename = "spendLevel")]
    pub spend_level: BackendSpecCapabilitiesModelGatewaySpendLevel,
}
#[doc = "`BackendSpecCapabilitiesModelGatewaySpendLevel`"]
#[derive(
    :: serde :: Deserialize,
    :: serde :: Serialize,
    Clone,
    Copy,
    Debug,
    Eq,
    Hash,
    Ord,
    PartialEq,
    PartialOrd,
)]
pub enum BackendSpecCapabilitiesModelGatewaySpendLevel {
    #[serde(rename = "enforced")]
    Enforced,
    #[serde(rename = "observed")]
    Observed,
    #[serde(rename = "none")]
    None,
}
impl ::std::fmt::Display for BackendSpecCapabilitiesModelGatewaySpendLevel {
    fn fmt(&self, f: &mut ::std::fmt::Formatter<'_>) -> ::std::fmt::Result {
        match *self {
            Self::Enforced => f.write_str("enforced"),
            Self::Observed => f.write_str("observed"),
            Self::None => f.write_str("none"),
        }
    }
}
impl ::std::str::FromStr for BackendSpecCapabilitiesModelGatewaySpendLevel {
    type Err = self::error::ConversionError;
    fn from_str(value: &str) -> ::std::result::Result<Self, self::error::ConversionError> {
        match value {
            "enforced" => Ok(Self::Enforced),
            "observed" => Ok(Self::Observed),
            "none" => Ok(Self::None),
            _ => Err("invalid value".into()),
        }
    }
}
impl ::std::convert::TryFrom<&str> for BackendSpecCapabilitiesModelGatewaySpendLevel {
    type Error = self::error::ConversionError;
    fn try_from(value: &str) -> ::std::result::Result<Self, self::error::ConversionError> {
        value.parse()
    }
}
impl ::std::convert::TryFrom<::std::string::String>
    for BackendSpecCapabilitiesModelGatewaySpendLevel
{
    type Error = self::error::ConversionError;
    fn try_from(
        value: ::std::string::String,
    ) -> ::std::result::Result<Self, self::error::ConversionError> {
        value.parse()
    }
}
#[doc = "`BackendSpecCapabilitiesRuntimeContainment`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct BackendSpecCapabilitiesRuntimeContainment {
    pub controls: ::std::vec::Vec<BackendSpecCapabilitiesRuntimeContainmentControlsItem>,
    pub description: ::std::string::String,
}
#[doc = "`BackendSpecCapabilitiesRuntimeContainmentControlsItem`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct BackendSpecCapabilitiesRuntimeContainmentControlsItem {
    pub description: ::std::string::String,
    pub kind: ::std::string::String,
    #[serde(default, skip_serializing_if = "::serde_json::Map::is_empty")]
    pub parameters: ::serde_json::Map<::std::string::String, ::serde_json::Value>,
}
#[doc = "`Condition`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct Condition {
    #[serde(default, skip_serializing_if = "::serde_json::Map::is_empty")]
    pub details: ::serde_json::Map<::std::string::String, ::serde_json::Value>,
    #[serde(rename = "lastTransitionTime")]
    pub last_transition_time: std::string::String,
    pub reason: ::std::string::String,
    pub status: ConditionStatus,
    #[serde(rename = "type")]
    pub type_: ::std::string::String,
}
#[doc = "`ConditionStatus`"]
#[derive(
    :: serde :: Deserialize,
    :: serde :: Serialize,
    Clone,
    Copy,
    Debug,
    Eq,
    Hash,
    Ord,
    PartialEq,
    PartialOrd,
)]
pub enum ConditionStatus {
    True,
    False,
    Unknown,
}
impl ::std::fmt::Display for ConditionStatus {
    fn fmt(&self, f: &mut ::std::fmt::Formatter<'_>) -> ::std::fmt::Result {
        match *self {
            Self::True => f.write_str("True"),
            Self::False => f.write_str("False"),
            Self::Unknown => f.write_str("Unknown"),
        }
    }
}
impl ::std::str::FromStr for ConditionStatus {
    type Err = self::error::ConversionError;
    fn from_str(value: &str) -> ::std::result::Result<Self, self::error::ConversionError> {
        match value {
            "True" => Ok(Self::True),
            "False" => Ok(Self::False),
            "Unknown" => Ok(Self::Unknown),
            _ => Err("invalid value".into()),
        }
    }
}
impl ::std::convert::TryFrom<&str> for ConditionStatus {
    type Error = self::error::ConversionError;
    fn try_from(value: &str) -> ::std::result::Result<Self, self::error::ConversionError> {
        value.parse()
    }
}
impl ::std::convert::TryFrom<::std::string::String> for ConditionStatus {
    type Error = self::error::ConversionError;
    fn try_from(
        value: ::std::string::String,
    ) -> ::std::result::Result<Self, self::error::ConversionError> {
        value.parse()
    }
}
#[doc = "`EncryptedCredential`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug, Default)]
pub struct EncryptedCredential {
    #[serde(
        rename = "credentialId",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub credential_id: ::std::option::Option<::std::string::String>,
    #[serde(
        rename = "expiresAt",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub expires_at: ::std::option::Option<std::string::String>,
    #[serde(skip_serializing_if = "::std::option::Option::is_none")]
    pub material: ::std::option::Option<EncryptedCredentialMaterial>,
}
#[doc = "`EncryptedCredentialMaterial`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug, Default)]
pub struct EncryptedCredentialMaterial {
    #[serde(skip_serializing_if = "::std::option::Option::is_none")]
    pub algorithm: ::std::option::Option<::std::string::String>,
    #[serde(skip_serializing_if = "::std::option::Option::is_none")]
    pub ciphertext: ::std::option::Option<::std::string::String>,
    #[serde(skip_serializing_if = "::std::option::Option::is_none")]
    pub format: ::std::option::Option<::std::string::String>,
    #[serde(
        rename = "keyId",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub key_id: ::std::option::Option<::std::string::String>,
}
#[doc = "`GovernorContract`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(transparent)]
pub struct GovernorContract(pub ::serde_json::Map<::std::string::String, ::serde_json::Value>);
impl ::std::ops::Deref for GovernorContract {
    type Target = ::serde_json::Map<::std::string::String, ::serde_json::Value>;
    fn deref(&self) -> &::serde_json::Map<::std::string::String, ::serde_json::Value> {
        &self.0
    }
}
impl ::std::convert::From<GovernorContract>
    for ::serde_json::Map<::std::string::String, ::serde_json::Value>
{
    fn from(value: GovernorContract) -> Self {
        value.0
    }
}
impl ::std::convert::From<::serde_json::Map<::std::string::String, ::serde_json::Value>>
    for GovernorContract
{
    fn from(value: ::serde_json::Map<::std::string::String, ::serde_json::Value>) -> Self {
        Self(value)
    }
}
#[doc = "`Metadata`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct Metadata {
    #[serde(
        rename = "createdAt",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub created_at: ::std::option::Option<std::string::String>,
    pub generation: ::std::num::NonZeroU64,
    pub id: ::std::string::String,
    #[serde(
        default,
        skip_serializing_if = ":: std :: collections :: HashMap::is_empty"
    )]
    pub labels: ::std::collections::HashMap<::std::string::String, ::std::string::String>,
    #[serde(rename = "resourceVersion")]
    pub resource_version: ::std::string::String,
    #[serde(
        rename = "updatedAt",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub updated_at: ::std::option::Option<std::string::String>,
}
#[doc = "`ProtocolError`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug, Default)]
pub struct ProtocolError {
    #[serde(skip_serializing_if = "::std::option::Option::is_none")]
    pub code: ::std::option::Option<::std::string::String>,
    #[serde(default, skip_serializing_if = "::serde_json::Map::is_empty")]
    pub details: ::serde_json::Map<::std::string::String, ::serde_json::Value>,
    #[serde(skip_serializing_if = "::std::option::Option::is_none")]
    pub reason: ::std::option::Option<::std::string::String>,
    #[serde(
        rename = "requestId",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub request_id: ::std::option::Option<::std::string::String>,
    #[serde(skip_serializing_if = "::std::option::Option::is_none")]
    pub retryable: ::std::option::Option<bool>,
}
#[doc = "`RegistrationRequest`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug, Default)]
pub struct RegistrationRequest {
    #[serde(
        rename = "backendEncryptionKeys",
        default,
        skip_serializing_if = "::std::vec::Vec::is_empty"
    )]
    pub backend_encryption_keys: ::std::vec::Vec<RegistrationRequestBackendEncryptionKeysItem>,
    #[serde(skip_serializing_if = "::std::option::Option::is_none")]
    pub capabilities: ::std::option::Option<RegistrationRequestCapabilities>,
    #[serde(
        rename = "governorVersion",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub governor_version: ::std::option::Option<::std::string::String>,
    #[serde(
        rename = "instanceId",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub instance_id: ::std::option::Option<::std::string::String>,
    #[serde(
        rename = "leaseGeneration",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub lease_generation: ::std::option::Option<::std::string::String>,
    #[serde(
        rename = "supportedProtocolVersions",
        default,
        skip_serializing_if = "::std::vec::Vec::is_empty"
    )]
    pub supported_protocol_versions: ::std::vec::Vec<::std::string::String>,
    #[serde(
        rename = "supportedResourceApiVersions",
        default,
        skip_serializing_if = "::std::vec::Vec::is_empty"
    )]
    pub supported_resource_api_versions: ::std::vec::Vec<::std::string::String>,
}
#[doc = "`RegistrationRequestBackendEncryptionKeysItem`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug, Default)]
pub struct RegistrationRequestBackendEncryptionKeysItem {
    #[serde(skip_serializing_if = "::std::option::Option::is_none")]
    pub algorithm: ::std::option::Option<::std::string::String>,
    #[serde(
        rename = "keyId",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub key_id: ::std::option::Option<::std::string::String>,
    #[serde(
        rename = "publicKeyJwk",
        default,
        skip_serializing_if = "::serde_json::Map::is_empty"
    )]
    pub public_key_jwk: ::serde_json::Map<::std::string::String, ::serde_json::Value>,
}
#[doc = "`RegistrationRequestCapabilities`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug, Default)]
pub struct RegistrationRequestCapabilities {
    #[serde(
        rename = "connectionKinds",
        default,
        skip_serializing_if = "::std::vec::Vec::is_empty"
    )]
    pub connection_kinds: ::std::vec::Vec<::serde_json::Value>,
    #[serde(skip_serializing_if = "::std::option::Option::is_none")]
    pub driver: ::std::option::Option<RegistrationRequestCapabilitiesDriver>,
    #[serde(
        rename = "modelGateway",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub model_gateway: ::std::option::Option<RegistrationRequestCapabilitiesModelGateway>,
    #[serde(
        rename = "runtimeAdapters",
        default,
        skip_serializing_if = "::std::vec::Vec::is_empty"
    )]
    pub runtime_adapters: ::std::vec::Vec<::serde_json::Value>,
    #[serde(
        rename = "runtimeContainment",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub runtime_containment:
        ::std::option::Option<RegistrationRequestCapabilitiesRuntimeContainment>,
    #[serde(
        rename = "supportedFeatures",
        default,
        skip_serializing_if = "::std::vec::Vec::is_empty"
    )]
    pub supported_features: ::std::vec::Vec<::std::string::String>,
    #[serde(
        rename = "toolEnforcement",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub tool_enforcement: ::std::option::Option<RegistrationRequestCapabilitiesToolEnforcement>,
    #[serde(
        rename = "webhookSources",
        default,
        skip_serializing_if = "::std::vec::Vec::is_empty"
    )]
    pub webhook_sources: ::std::vec::Vec<::serde_json::Value>,
}
#[doc = "`RegistrationRequestCapabilitiesDriver`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug, Default)]
pub struct RegistrationRequestCapabilitiesDriver {
    #[serde(
        rename = "interfaceVersion",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub interface_version: ::std::option::Option<::std::string::String>,
    #[serde(skip_serializing_if = "::std::option::Option::is_none")]
    pub kind: ::std::option::Option<::std::string::String>,
    #[serde(skip_serializing_if = "::std::option::Option::is_none")]
    pub version: ::std::option::Option<::std::string::String>,
}
#[doc = "`RegistrationRequestCapabilitiesModelGateway`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug, Default)]
pub struct RegistrationRequestCapabilitiesModelGateway {
    #[serde(skip_serializing_if = "::std::option::Option::is_none")]
    pub kind: ::std::option::Option<::std::string::String>,
    #[serde(
        rename = "spendLevel",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub spend_level: ::std::option::Option<::std::string::String>,
}
#[doc = "`RegistrationRequestCapabilitiesRuntimeContainment`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug, Default)]
pub struct RegistrationRequestCapabilitiesRuntimeContainment {
    #[serde(default, skip_serializing_if = "::std::vec::Vec::is_empty")]
    pub controls: ::std::vec::Vec<::serde_json::Value>,
    #[serde(skip_serializing_if = "::std::option::Option::is_none")]
    pub description: ::std::option::Option<::std::string::String>,
}
#[doc = "`RegistrationRequestCapabilitiesToolEnforcement`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug, Default)]
pub struct RegistrationRequestCapabilitiesToolEnforcement {
    #[serde(skip_serializing_if = "::std::option::Option::is_none")]
    pub kind: ::std::option::Option<::std::string::String>,
}
#[doc = "`RegistrationResponse`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug, Default)]
pub struct RegistrationResponse {
    #[serde(skip_serializing_if = "::std::option::Option::is_none")]
    pub backend: ::std::option::Option<Backend>,
    #[serde(
        rename = "backendCredential",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub backend_credential: ::std::option::Option<EncryptedCredential>,
    #[serde(
        rename = "backendId",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub backend_id: ::std::option::Option<::std::string::String>,
    #[serde(
        rename = "leaseDurationSeconds",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub lease_duration_seconds: ::std::option::Option<::std::num::NonZeroU64>,
    #[serde(
        rename = "leaseGeneration",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub lease_generation: ::std::option::Option<::std::string::String>,
    #[serde(
        rename = "registrationResourceVersion",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub registration_resource_version: ::std::option::Option<::std::string::String>,
    #[serde(
        rename = "selectedProtocolVersion",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub selected_protocol_version: ::std::option::Option<::std::string::String>,
    #[serde(
        rename = "selectedResourceApiVersion",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub selected_resource_api_version: ::std::option::Option<::std::string::String>,
    #[serde(
        rename = "serverTime",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub server_time: ::std::option::Option<std::string::String>,
    #[serde(
        rename = "sessionId",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub session_id: ::std::option::Option<::std::string::String>,
}
#[doc = "`ResourceStatus`"]
#[derive(:: serde :: Deserialize, :: serde :: Serialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct ResourceStatus {
    pub conditions: ::std::vec::Vec<Condition>,
    #[serde(rename = "observedGeneration")]
    pub observed_generation: u64,
}
#[doc = " Error types."]
pub mod error {
    #[doc = r" Error from a `TryFrom` or `FromStr` implementation."]
    pub struct ConversionError(::std::borrow::Cow<'static, str>);
    impl ::std::error::Error for ConversionError {}
    impl ::std::fmt::Display for ConversionError {
        fn fmt(&self, f: &mut ::std::fmt::Formatter<'_>) -> Result<(), ::std::fmt::Error> {
            ::std::fmt::Display::fmt(&self.0, f)
        }
    }
    impl ::std::fmt::Debug for ConversionError {
        fn fmt(&self, f: &mut ::std::fmt::Formatter<'_>) -> Result<(), ::std::fmt::Error> {
            ::std::fmt::Debug::fmt(&self.0, f)
        }
    }
    impl From<&'static str> for ConversionError {
        fn from(value: &'static str) -> Self {
            Self(value.into())
        }
    }
    impl From<String> for ConversionError {
        fn from(value: String) -> Self {
            Self(value.into())
        }
    }
}
