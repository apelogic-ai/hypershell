//! Where a recipe's resources are made on AWS: the secret in Secrets Manager, the credential provider in
//! AgentCore Identity, and the target on the install's one tool gateway. Every name comes from the caller, which
//! derives it from the connection's ID; the gateway and the tag come from the install's configuration.

use aws_sdk_bedrockagentcorecontrol::{
    Client as ControlClient,
    types::{
        ApiSchemaConfiguration, AtlassianOauth2ProviderConfigInput, CredentialProvider,
        CredentialProviderConfiguration, CredentialProviderType, CredentialProviderVendorType,
        McpTargetConfiguration, OAuthCredentialProvider, OAuthGrantType, Oauth2ProviderConfigInput,
        SecretReference, SecretSourceType, TargetConfiguration,
    },
};
use aws_sdk_secretsmanager::{Client as SecretsClient, types::Tag};
use aws_smithy_types::error::metadata::ProvideErrorMetadata;
use hypershell_governor_core::SecretString;

use crate::connection_recipe::{ConnectionStore, StoreError};

/// The tag every resource of a connection carries, with the install's name prefix as its value. The
/// provisioner's permissions to create are conditioned on it.
pub const INSTALL_TAG: &str = "hypershell-install";
const SECRET_JSON_KEY: &str = "client_secret";

/// Sorts an AWS failure by its error code alone; the message is never read.
#[must_use]
pub fn store_error_for(code: Option<&str>) -> StoreError {
    match code {
        Some(
            "AccessDeniedException"
            | "AccessDenied"
            | "UnauthorizedException"
            | "UnrecognizedClientException",
        ) => StoreError::NotAllowed,
        Some(
            "ValidationException"
            | "InvalidParameterException"
            | "InvalidRequestException"
            | "MalformedPolicyDocumentException"
            | "ServiceQuotaExceededException"
            | "LimitExceededException"
            | "ResourceLimitExceededException"
            | "ResourceNotFoundException"
            | "EncryptionFailure"
            | "DecryptionFailure",
        ) => StoreError::Refused,
        // Throttling, faults, a conflict with a concurrent attempt, an unknown code, no answer at all.
        _ => StoreError::Unavailable,
    }
}

fn failed<E: ProvideErrorMetadata>(error: &E) -> StoreError {
    store_error_for(error.code())
}

#[derive(Clone)]
pub struct AwsConnectionStore {
    secrets: SecretsClient,
    control: ControlClient,
    gateway_id: String,
    install: String,
}

impl AwsConnectionStore {
    #[must_use]
    pub fn new(
        secrets: SecretsClient,
        control: ControlClient,
        gateway_id: String,
        install: String,
    ) -> Self {
        Self {
            secrets,
            control,
            gateway_id,
            install,
        }
    }

    /// The IAM actions this type calls. The deployment policy is tested against this list.
    #[must_use]
    pub const fn required_iam_actions() -> [&'static str; 10] {
        [
            "secretsmanager:CreateSecret",
            "secretsmanager:PutSecretValue",
            "secretsmanager:DescribeSecret",
            "secretsmanager:TagResource",
            "bedrock-agentcore:CreateOauth2CredentialProvider",
            "bedrock-agentcore:GetOauth2CredentialProvider",
            "bedrock-agentcore:TagResource",
            // Not called here: creating a provider reads the token vault it is stored in.
            "bedrock-agentcore:GetTokenVault",
            "bedrock-agentcore:CreateGatewayTarget",
            "bedrock-agentcore:ListGatewayTargets",
        ]
    }
}

impl ConnectionStore for AwsConnectionStore {
    async fn put_secret(&self, name: &str, value: &SecretString) -> Result<String, StoreError> {
        let tag = Tag::builder().key(INSTALL_TAG).value(&self.install).build();
        match self
            .secrets
            .create_secret()
            .name(name)
            .secret_string(value.expose())
            .tags(tag)
            .send()
            .await
        {
            Ok(created) => created.arn.ok_or(StoreError::Unavailable),
            Err(error) if error.code() == Some("ResourceExistsException") => {
                // An earlier attempt made it: the value is replaced, and its reference read back.
                self.secrets
                    .put_secret_value()
                    .secret_id(name)
                    .secret_string(value.expose())
                    .send()
                    .await
                    .map_err(|error| failed(&error))?;
                self.secrets
                    .describe_secret()
                    .secret_id(name)
                    .send()
                    .await
                    .map_err(|error| failed(&error))?
                    .arn
                    .ok_or(StoreError::Unavailable)
            }
            Err(error) => Err(failed(&error)),
        }
    }

    async fn find_provider(&self, name: &str) -> Result<Option<String>, StoreError> {
        match self
            .control
            .get_oauth2_credential_provider()
            .name(name)
            .send()
            .await
        {
            Ok(found) => Ok(Some(found.credential_provider_arn)),
            Err(error) if error.code() == Some("ResourceNotFoundException") => Ok(None),
            Err(error) => Err(failed(&error)),
        }
    }

    async fn create_provider(
        &self,
        name: &str,
        client_id: &str,
        secret_ref: &str,
    ) -> Result<String, StoreError> {
        let secret = SecretReference::builder()
            .secret_id(secret_ref)
            .json_key(SECRET_JSON_KEY)
            .build()
            .map_err(|_| StoreError::Refused)?;
        // The client secret is read by AgentCore from the secret store; it is not sent here.
        let config = AtlassianOauth2ProviderConfigInput::builder()
            .client_id(client_id)
            .client_secret_source(SecretSourceType::External)
            .client_secret_config(secret)
            .build()
            .map_err(|_| StoreError::Refused)?;
        self.control
            .create_oauth2_credential_provider()
            .name(name)
            .credential_provider_vendor(CredentialProviderVendorType::AtlassianOauth2)
            .oauth2_provider_config_input(Oauth2ProviderConfigInput::AtlassianOauth2ProviderConfig(
                config,
            ))
            .tags(INSTALL_TAG, &self.install)
            .send()
            .await
            .map(|created| created.credential_provider_arn)
            .map_err(|error| failed(&error))
    }

    async fn find_target(&self, name: &str) -> Result<Option<String>, StoreError> {
        let mut pages = self
            .control
            .list_gateway_targets()
            .gateway_identifier(&self.gateway_id)
            .into_paginator()
            .send();
        while let Some(page) = pages.next().await {
            let page = page.map_err(|error| failed(&error))?;
            if let Some(found) = page.items.iter().find(|target| target.name == name) {
                return Ok(Some(found.target_id.clone()));
            }
        }
        Ok(None)
    }

    async fn create_target(
        &self,
        name: &str,
        provider_ref: &str,
        schema: &str,
        scopes: &[&str],
    ) -> Result<String, StoreError> {
        let oauth = OAuthCredentialProvider::builder()
            .provider_arn(provider_ref)
            .set_scopes(Some(
                scopes.iter().map(|scope| (*scope).to_owned()).collect(),
            ))
            .grant_type(OAuthGrantType::ClientCredentials)
            .build()
            .map_err(|_| StoreError::Refused)?;
        let credentials = CredentialProviderConfiguration::builder()
            .credential_provider_type(CredentialProviderType::Oauth)
            .credential_provider(CredentialProvider::OauthCredentialProvider(oauth))
            .build()
            .map_err(|_| StoreError::Refused)?;
        self.control
            .create_gateway_target()
            .gateway_identifier(&self.gateway_id)
            .name(name)
            .description("A connection set up from a submitted value.")
            .target_configuration(TargetConfiguration::Mcp(
                McpTargetConfiguration::OpenApiSchema(ApiSchemaConfiguration::InlinePayload(
                    schema.to_owned(),
                )),
            ))
            .credential_provider_configurations(credentials)
            .send()
            .await
            .map(|created| created.target_id)
            .map_err(|error| failed(&error))
    }
}
