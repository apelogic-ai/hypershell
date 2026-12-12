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

use crate::connection_recipe::{ConnectionStore, StoreError, TargetGrant};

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

fn target_is_exact(found_ref: Option<&str>, expected_ref: &str) -> bool {
    found_ref == Some(expected_ref)
}

fn provider_belongs_to_install(
    tags: Option<&std::collections::HashMap<String, String>>,
    install: &str,
) -> bool {
    tags.and_then(|tags| tags.get(INSTALL_TAG))
        .map(String::as_str)
        == Some(install)
}

fn secret_belongs_to_install(tags: &[Tag], install: &str) -> bool {
    tags.iter()
        .any(|tag| tag.key() == Some(INSTALL_TAG) && tag.value() == Some(install))
}

#[derive(Clone)]
pub struct AwsConnectionStore {
    secrets: SecretsClient,
    control: ControlClient,
    gateway_id: String,
    install: String,
}

#[derive(Clone)]
pub struct AwsConnectionProviderCleanup {
    control: ControlClient,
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

    /// The IAM actions this type calls or AWS enforces as dependencies. The deployment policy is
    /// tested against this list.
    #[must_use]
    pub const fn required_iam_actions() -> [&'static str; 16] {
        [
            "secretsmanager:CreateSecret",
            "secretsmanager:PutSecretValue",
            "secretsmanager:DescribeSecret",
            "secretsmanager:TagResource",
            "secretsmanager:DeleteSecret",
            // Provider creation reads the client secret through the caller's permission.
            "secretsmanager:GetSecretValue",
            "bedrock-agentcore:CreateOauth2CredentialProvider",
            // AWS enforces this for provider creation although its service-authorization reference omits it.
            "bedrock-agentcore:CreateTokenVault",
            "bedrock-agentcore:GetOauth2CredentialProvider",
            "bedrock-agentcore:DeleteOauth2CredentialProvider",
            "bedrock-agentcore:TagResource",
            "bedrock-agentcore:ListTagsForResource",
            // Not called here: creating a provider reads the token vault it is stored in.
            "bedrock-agentcore:GetTokenVault",
            "bedrock-agentcore:CreateGatewayTarget",
            "bedrock-agentcore:DeleteGatewayTarget",
            "bedrock-agentcore:ListGatewayTargets",
        ]
    }
}

impl AwsConnectionProviderCleanup {
    #[must_use]
    pub fn new(control: ControlClient, install: impl Into<String>) -> Self {
        Self {
            control,
            install: install.into(),
        }
    }

    /// The exact control-plane calls renewal needs to remove a provider after delegated consent is refused.
    #[must_use]
    pub const fn required_iam_actions() -> [&'static str; 3] {
        [
            "bedrock-agentcore:GetOauth2CredentialProvider",
            "bedrock-agentcore:ListTagsForResource",
            "bedrock-agentcore:DeleteOauth2CredentialProvider",
        ]
    }

    /// Removes only the provider named by its exact stored ARN, retaining the same ownership checks as full
    /// connection deletion. The target and write-only app secret stay for an administrator to inspect or retry.
    pub async fn delete_provider(&self, provider_ref: &str) -> Result<(), StoreError> {
        let name = provider_ref
            .rsplit('/')
            .next()
            .filter(|name| !name.is_empty() && !name.contains(':'))
            .ok_or(StoreError::Refused)?;
        delete_owned_provider(&self.control, &self.install, name, provider_ref).await
    }
}

async fn delete_owned_provider(
    control: &ControlClient,
    install: &str,
    name: &str,
    provider_ref: &str,
) -> Result<(), StoreError> {
    let found = match control
        .get_oauth2_credential_provider()
        .name(name)
        .send()
        .await
    {
        Ok(found) => found,
        Err(error) if error.code() == Some("ResourceNotFoundException") => return Ok(()),
        Err(error) => return Err(failed(&error)),
    };
    if found.credential_provider_arn != provider_ref {
        return Err(StoreError::Refused);
    }
    let tags = control
        .list_tags_for_resource()
        .resource_arn(provider_ref)
        .send()
        .await
        .map_err(|error| failed(&error))?;
    if !provider_belongs_to_install(tags.tags(), install) {
        return Err(StoreError::Refused);
    }
    match control
        .delete_oauth2_credential_provider()
        .name(name)
        .send()
        .await
    {
        Ok(_) => Ok(()),
        Err(error) if error.code() == Some("ResourceNotFoundException") => Ok(()),
        Err(error) => Err(failed(&error)),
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

    async fn find_provider(
        &self,
        name: &str,
    ) -> Result<Option<crate::connection_recipe::ProvisionedProvider>, StoreError> {
        match self
            .control
            .get_oauth2_credential_provider()
            .name(name)
            .send()
            .await
        {
            Ok(found) => Ok(Some(crate::connection_recipe::ProvisionedProvider {
                reference: found.credential_provider_arn,
                authorization_callback_url: found.callback_url,
            })),
            Err(error) if error.code() == Some("ResourceNotFoundException") => Ok(None),
            Err(error) => Err(failed(&error)),
        }
    }

    async fn create_provider(
        &self,
        name: &str,
        client_id: &str,
        secret_ref: &str,
    ) -> Result<crate::connection_recipe::ProvisionedProvider, StoreError> {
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
        let created = self
            .control
            .create_oauth2_credential_provider()
            .name(name)
            .credential_provider_vendor(CredentialProviderVendorType::AtlassianOauth2)
            .oauth2_provider_config_input(Oauth2ProviderConfigInput::AtlassianOauth2ProviderConfig(
                config,
            ))
            .tags(INSTALL_TAG, &self.install)
            .send()
            .await
            .map_err(|error| failed(&error))?;
        Ok(crate::connection_recipe::ProvisionedProvider {
            reference: created.credential_provider_arn,
            authorization_callback_url: created.callback_url,
        })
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
        grant: TargetGrant,
    ) -> Result<String, StoreError> {
        let oauth = OAuthCredentialProvider::builder()
            .provider_arn(provider_ref)
            .set_scopes(Some(
                scopes.iter().map(|scope| (*scope).to_owned()).collect(),
            ))
            .grant_type(match grant {
                TargetGrant::ClientCredentials => OAuthGrantType::ClientCredentials,
                // Gateway targets call the interactive vendor flow an authorization-code grant. The runtime
                // token-vault request for this target uses Oauth2FlowType::UserFederation.
                TargetGrant::UserFederation => OAuthGrantType::AuthorizationCode,
            })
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

    async fn delete_target(&self, name: &str, target_ref: &str) -> Result<(), StoreError> {
        // The target API has no install tag. Its ownership boundary is the deterministic name inside
        // this install's configured gateway, so confirm the reference again before deleting it.
        if !target_is_exact(self.find_target(name).await?.as_deref(), target_ref) {
            return Err(StoreError::Refused);
        }
        match self
            .control
            .delete_gateway_target()
            .gateway_identifier(&self.gateway_id)
            .target_id(target_ref)
            .send()
            .await
        {
            Ok(_) => Ok(()),
            Err(error) if error.code() == Some("ResourceNotFoundException") => Ok(()),
            Err(error) => Err(failed(&error)),
        }
    }

    async fn delete_provider(&self, name: &str, provider_ref: &str) -> Result<(), StoreError> {
        delete_owned_provider(&self.control, &self.install, name, provider_ref).await
    }

    async fn delete_secret(&self, name: &str) -> Result<(), StoreError> {
        let found = match self.secrets.describe_secret().secret_id(name).send().await {
            Ok(found) => found,
            Err(error) if error.code() == Some("ResourceNotFoundException") => return Ok(()),
            Err(error) => return Err(failed(&error)),
        };
        if !secret_belongs_to_install(found.tags(), &self.install) {
            return Err(StoreError::Refused);
        }
        match self
            .secrets
            .delete_secret()
            .secret_id(name)
            .force_delete_without_recovery(true)
            .send()
            .await
        {
            Ok(_) => Ok(()),
            Err(error) if error.code() == Some("ResourceNotFoundException") => Ok(()),
            Err(error) => Err(failed(&error)),
        }
    }
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use aws_sdk_secretsmanager::types::Tag;

    use super::{
        INSTALL_TAG, provider_belongs_to_install, secret_belongs_to_install, target_is_exact,
    };

    #[test]
    fn target_deletion_requires_the_reference_found_under_the_derived_name_in_this_gateway() {
        assert!(target_is_exact(Some("target-1"), "target-1"));
        assert!(!target_is_exact(Some("another-target"), "target-1"));
        assert!(!target_is_exact(None, "target-1"));
    }

    #[test]
    fn provider_deletion_refuses_a_missing_or_different_install_tag() {
        let mut tags = HashMap::from([(INSTALL_TAG.to_owned(), "this-install".to_owned())]);
        assert!(provider_belongs_to_install(Some(&tags), "this-install"));
        assert!(!provider_belongs_to_install(Some(&tags), "another-install"));
        tags.clear();
        assert!(!provider_belongs_to_install(Some(&tags), "this-install"));
        assert!(!provider_belongs_to_install(None, "this-install"));
    }

    #[test]
    fn secret_deletion_refuses_a_missing_or_different_install_tag() {
        let tags = [Tag::builder()
            .key(INSTALL_TAG)
            .value("this-install")
            .build()];
        assert!(secret_belongs_to_install(&tags, "this-install"));
        assert!(!secret_belongs_to_install(&tags, "another-install"));
        assert!(!secret_belongs_to_install(&[], "this-install"));
    }
}
