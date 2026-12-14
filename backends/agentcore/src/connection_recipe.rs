//! The fixed recipes a backend sets connections up from, and the first of them: Jira with a service account.
//!
//! A recipe decides everything about what is created: which secret fields and parameters a connection has,
//! the resources' names, the operations a target exposes and the scope it asks for. A request supplies only the
//! connection's identity, its declared parameters and the secret. Names come from the connection's ID alone, so
//! a second attempt finds what the first one made instead of making it twice.

use aws_lc_rs::digest::{SHA256, digest};
use hypershell_governor_core::SecretString;
use serde_json::{Value, json};
use std::{collections::BTreeMap, future::Future};

use crate::connection_value::{Refusal, SecretFields, Template};

/// What a parameter's text must look like. The control plane checks the same named format.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ParameterFormat {
    Uuid,
}

impl ParameterFormat {
    fn name(self) -> &'static str {
        match self {
            Self::Uuid => "uuid",
        }
    }

    fn accepts(self, value: &str) -> bool {
        match self {
            Self::Uuid => {
                value.len() == 36
                    && value.bytes().enumerate().all(|(index, byte)| match index {
                        8 | 13 | 18 | 23 => byte == b'-',
                        _ => byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte),
                    })
            }
        }
    }
}

/// A non-secret value a connection to a system needs, such as which site it reaches.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Parameter {
    pub name: &'static str,
    pub description: &'static str,
    pub format: ParameterFormat,
}

/// The effect a recipe tool can have on its connected system.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ToolAction {
    Read,
    Write,
    Delete,
}

impl ToolAction {
    fn name(self) -> &'static str {
        match self {
            Self::Read => "read",
            Self::Write => "write",
            Self::Delete => "delete",
        }
    }
}

/// One operation exposed by a recipe, classified by its effect.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct RecipeTool {
    pub name: &'static str,
    pub action: ToolAction,
}

/// Builds a recipe's gateway target document from the connection's checked parameters, or `None` when a
/// parameter it needs is missing.
pub type TargetSchema = fn(&BTreeMap<String, String>) -> Option<String>;

/// One system and mode this backend can set up.
#[derive(Clone, Copy, Debug)]
pub struct Recipe {
    pub template: Template,
    pub parameters: &'static [Parameter],
    pub tools: &'static [RecipeTool],
    pub scopes: &'static [&'static str],
    pub grant: TargetGrant,
    pub consenter: Option<ConsenterVerification>,
    pub target_schema: TargetSchema,
}

// Two recipes are the same when they set up the same system and mode.
impl PartialEq for Recipe {
    fn eq(&self, other: &Self) -> bool {
        self.template == other.template
    }
}

impl Eq for Recipe {}

const JIRA_READ_SCOPE: &str = "read:jira-work";
const JIRA_WRITE_SCOPE: &str = "write:jira-work";
const JIRA_USER_SCOPE: &str = "read:jira-user";
// Atlassian issues a refresh token only when the authorization request includes this scope:
// https://developer.atlassian.com/cloud/jira/platform/oauth-2-3lo-apps/#use-a-refresh-token-to-get-another-access-token-and-refresh-token-pair
const OFFLINE_ACCESS_SCOPE: &str = "offline_access";

/// How AgentCore obtains a token for a target made from a recipe.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum TargetGrant {
    ClientCredentials,
    UserFederation,
}

/// The fixed vendor operation that identifies who completed delegated consent.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct ConsenterVerification {
    pub server_prefix: &'static str,
    pub server_parameter: &'static str,
    pub path: &'static str,
    pub operation_id: &'static str,
    pub email_field: &'static str,
}

impl ConsenterVerification {
    /// The verifier URL, built only from a recipe parameter that the recipe already checked.
    #[must_use]
    pub fn url(self, parameters: &BTreeMap<String, String>) -> Option<String> {
        let parameter = parameters.get(self.server_parameter)?;
        Some(format!("{}{parameter}{}", self.server_prefix, self.path))
    }
}

/// Jira with an Atlassian service account's OAuth client: read and edit access to work items.
pub const JIRA_SERVICE: Recipe = Recipe {
    template: Template {
        connection_kind: "jira",
        mode: "service",
        secret_fields: &["clientId", "clientSecret"],
    },
    parameters: &[Parameter {
        name: "cloudId",
        description: "The Jira site's cloud ID.",
        format: ParameterFormat::Uuid,
    }],
    tools: &[
        // Atlassian does not publish tool annotations for this REST recipe. We classify this as read
        // because the vendor documents it as GET /rest/api/3/search/jql:
        // https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issue-search/#api-rest-api-3-search-jql-get
        RecipeTool {
            name: "searchIssues",
            action: ToolAction::Read,
        },
        // Atlassian does not publish tool annotations for this REST recipe. We classify this as read
        // because the vendor documents it as GET /rest/api/3/issue/{issueIdOrKey}:
        // https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issues/#api-rest-api-3-issue-issueidorkey-get
        RecipeTool {
            name: "getIssue",
            action: ToolAction::Read,
        },
        // Atlassian does not publish tool annotations for this REST recipe. We classify this as write
        // because the vendor documents it as PUT /rest/api/3/issue/{issueIdOrKey}:
        // https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issues/#api-rest-api-3-issue-issueidorkey-put
        RecipeTool {
            name: "editIssue",
            action: ToolAction::Write,
        },
    ],
    scopes: &[JIRA_READ_SCOPE, JIRA_WRITE_SCOPE],
    grant: TargetGrant::ClientCredentials,
    consenter: None,
    target_schema: jira_target_schema,
};

/// Jira delegated access. The backend-owned vault holds each person's token, and the fixed current-user
/// operation identifies who completed consent before the connection becomes active.
pub const JIRA_DELEGATED: Recipe = Recipe {
    template: Template {
        connection_kind: "jira",
        mode: "delegated",
        secret_fields: &["clientId", "clientSecret"],
    },
    parameters: JIRA_SERVICE.parameters,
    tools: JIRA_SERVICE.tools,
    scopes: &[
        JIRA_READ_SCOPE,
        JIRA_WRITE_SCOPE,
        JIRA_USER_SCOPE,
        OFFLINE_ACCESS_SCOPE,
    ],
    grant: TargetGrant::UserFederation,
    consenter: Some(ConsenterVerification {
        server_prefix: "https://api.atlassian.com/ex/jira/",
        server_parameter: "cloudId",
        path: "/rest/api/3/myself",
        operation_id: "getCurrentUser",
        email_field: "emailAddress",
    }),
    target_schema: jira_target_schema,
};

/// Every recipe this Governor has.
pub const RECIPES: &[Recipe] = &[JIRA_SERVICE, JIRA_DELEGATED];

/// The recipes an install is set up for: those of this Governor whose system its deployment lists, as
/// comma-separated names. A name this Governor has no recipe for is ignored; no list means none.
#[must_use]
pub fn configured_recipes(listed: Option<&str>) -> Vec<Recipe> {
    let listed = listed
        .unwrap_or_default()
        .split(',')
        .map(str::trim)
        .collect::<Vec<_>>();
    RECIPES
        .iter()
        .filter(|recipe| listed.contains(&recipe.template.connection_kind))
        .copied()
        .collect()
}

/// For a provisioner with nowhere to make resources: nothing is made, and it says it is not allowed to.
#[derive(Clone, Copy, Debug)]
pub struct NoStore;

impl ConnectionStore for NoStore {
    async fn put_secret(&self, _: &str, _: &SecretString) -> Result<String, StoreError> {
        Err(StoreError::NotAllowed)
    }

    async fn find_provider(&self, _: &str) -> Result<Option<ProvisionedProvider>, StoreError> {
        Err(StoreError::NotAllowed)
    }

    async fn create_provider(
        &self,
        _: &str,
        _: &str,
        _: &str,
    ) -> Result<ProvisionedProvider, StoreError> {
        Err(StoreError::NotAllowed)
    }

    async fn find_target(&self, _: &str) -> Result<Option<String>, StoreError> {
        Err(StoreError::NotAllowed)
    }

    async fn create_target(
        &self,
        _: &str,
        _: &str,
        _: &str,
        _: &[&str],
        _: TargetGrant,
    ) -> Result<String, StoreError> {
        Err(StoreError::NotAllowed)
    }

    async fn delete_target(&self, _: &str, _: &str) -> Result<(), StoreError> {
        Err(StoreError::NotAllowed)
    }

    async fn delete_provider(&self, _: &str, _: &str) -> Result<(), StoreError> {
        Err(StoreError::NotAllowed)
    }

    async fn delete_secret(&self, _: &str) -> Result<(), StoreError> {
        Err(StoreError::NotAllowed)
    }
}

impl Recipe {
    /// How the heartbeat declares this recipe: the system, its mode, its tools, and the names of what a
    /// connection to it needs. Names only, never a value.
    #[must_use]
    pub fn declaration(&self) -> Value {
        json!({
            "kind": self.template.connection_kind,
            "modes": [self.template.mode],
            "secretFields": self.template.secret_fields,
            "parameters": self.parameters.iter().map(|parameter| json!({
                "name": parameter.name,
                "description": parameter.description,
                "format": parameter.format.name(),
            })).collect::<Vec<_>>(),
            "tools": self.tools.iter().map(|tool| json!({
                "name": tool.name,
                "action": tool.action.name(),
            })).collect::<Vec<_>>(),
        })
    }

    /// Whether the connection carries exactly this recipe's parameters, each in its format. The control plane
    /// checked this too; the recipe does not rely on that, because these are the only texts from a request
    /// that reach a resource it creates.
    #[must_use]
    pub fn accepts_parameters(&self, given: &BTreeMap<String, String>) -> bool {
        given.len() == self.parameters.len()
            && self.parameters.iter().all(|parameter| {
                given
                    .get(parameter.name)
                    .is_some_and(|value| parameter.format.accepts(value))
            })
    }
}

/// Whether a list of scopes is scope text: each printable ASCII without spaces (an OAuth scope token, RFC 6749
/// section 3.3), each listed once. Only the
/// syntax is checked; which scopes a system grants is the system's call.
#[must_use]
pub fn valid_scopes(scopes: &[String]) -> bool {
    scopes.iter().enumerate().all(|(index, scope)| {
        !scope.is_empty()
            && scope.bytes().all(|byte| byte.is_ascii_graphic())
            && !scopes[..index].contains(scope)
    })
}

/// The scopes a connection's credential asks for: the admin's list, or the recipe's defaults for a connection
/// made before admins chose scopes.
#[must_use]
pub fn connection_scopes<'a>(chosen: Option<&'a [String]>, recipe: &Recipe) -> Vec<&'a str> {
    chosen.map_or_else(
        || recipe.scopes.to_vec(),
        |scopes| scopes.iter().map(String::as_str).collect(),
    )
}

/// Heartbeat declarations grouped by system. A system is one declaration even when recipes give it several
/// modes, so the control plane cannot select one mode from a duplicate entry that omits its authorization rule.
/// Each mode's recipe scopes are published as defaultScopes, which only prefill the admin's choice.
#[must_use]
pub fn connection_declarations(recipes: &[Recipe]) -> Vec<Value> {
    let mut declarations: Vec<Value> = Vec::new();
    for recipe in recipes {
        let existing = declarations.iter_mut().find(|declaration| {
            declaration.get("kind").and_then(Value::as_str) == Some(recipe.template.connection_kind)
        });
        if let Some(declaration) = existing {
            let modes = declaration["modes"].as_array_mut().expect("recipe modes");
            if !modes.iter().any(|mode| mode == recipe.template.mode) {
                modes.push(json!(recipe.template.mode));
            }
            let fields = declaration["secretFields"]
                .as_array_mut()
                .expect("recipe secret fields");
            for field in recipe.template.secret_fields {
                if !fields.iter().any(|existing| existing == field) {
                    fields.push(json!(field));
                }
            }
            declaration["defaultScopes"][recipe.template.mode] = json!(recipe.scopes);
            if recipe.grant == TargetGrant::UserFederation {
                declaration["delegatedAuthorization"] = json!({
                    "owner": "backend",
                    "scopes": recipe.scopes,
                });
            }
        } else {
            let mut declaration = recipe.declaration();
            declaration["defaultScopes"] = json!({ recipe.template.mode: recipe.scopes });
            if recipe.grant == TargetGrant::UserFederation {
                declaration["delegatedAuthorization"] = json!({
                    "owner": "backend",
                    "scopes": recipe.scopes,
                });
            }
            declarations.push(declaration);
        }
    }
    declarations
}

/// The names of a connection's resources, derived from its ID and the install's prefix and from nothing else.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ResourceNames {
    pub secret: String,
    pub provider: String,
    pub target: String,
}

impl ResourceNames {
    #[must_use]
    pub fn for_connection(prefix: &str, connection_id: &str) -> Self {
        let hash = digest(&SHA256, connection_id.as_bytes());
        let short = hash.as_ref()[..8]
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect::<String>();
        Self {
            secret: format!("{prefix}/connections/{short}"),
            provider: format!("{prefix}-connection-{short}"),
            target: format!("connection-{short}"),
        }
    }
}

/// Why a step could not be done.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum StoreError {
    /// Throttling, a timeout or a fault: the same request may work on the next pass.
    Unavailable,
    /// The backend's own role is not allowed to do this: the operator's to fix.
    NotAllowed,
    /// The service refused the request itself: repeating it will not help.
    Refused,
}

/// Where a recipe's resources are made. Each call names the resource; none takes a name from a request.
pub trait ConnectionStore: Send + Sync {
    /// Stores the secret under the name, replacing the value when the name exists. Returns its reference.
    fn put_secret(
        &self,
        name: &str,
        value: &SecretString,
    ) -> impl Future<Output = Result<String, StoreError>> + Send;

    fn find_provider(
        &self,
        name: &str,
    ) -> impl Future<Output = Result<Option<ProvisionedProvider>, StoreError>> + Send;

    fn create_provider(
        &self,
        name: &str,
        client_id: &str,
        secret_ref: &str,
    ) -> impl Future<Output = Result<ProvisionedProvider, StoreError>> + Send;

    fn find_target(
        &self,
        name: &str,
    ) -> impl Future<Output = Result<Option<String>, StoreError>> + Send;

    fn create_target(
        &self,
        name: &str,
        provider_ref: &str,
        schema: &str,
        scopes: &[&str],
        grant: TargetGrant,
    ) -> impl Future<Output = Result<String, StoreError>> + Send;

    /// Deletes the exact target found under the derived name. The reference is what this store just found,
    /// never one supplied by a request.
    fn delete_target(
        &self,
        name: &str,
        target_ref: &str,
    ) -> impl Future<Output = Result<(), StoreError>> + Send;

    /// Deletes the exact tagged provider found under the derived name.
    fn delete_provider(
        &self,
        name: &str,
        provider_ref: &str,
    ) -> impl Future<Output = Result<(), StoreError>> + Send;

    /// Deletes the tagged secret under the derived name; an absent secret is already deleted.
    fn delete_secret(&self, name: &str) -> impl Future<Output = Result<(), StoreError>> + Send;
}

/// The opaque references a provisioned connection reports.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Provisioned {
    pub credential_provider_ref: String,
    pub authorization_callback_url: Option<String>,
    pub target_ref: String,
}

/// The public fields AgentCore returns for an OAuth application provider. The callback is configuration,
/// not credential material; the client secret and every person token stay in their stores.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ProvisionedProvider {
    pub reference: String,
    pub authorization_callback_url: Option<String>,
}

/// How setting a connection up ended when it did not finish.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum SetupError {
    Refused(Refusal),
    TryAgain,
}

impl From<StoreError> for SetupError {
    fn from(error: StoreError) -> Self {
        match error {
            StoreError::Unavailable => Self::TryAgain,
            StoreError::NotAllowed => Self::Refused(Refusal::NotAllowed),
            StoreError::Refused => Self::Refused(Refusal::CannotSetUp),
        }
    }
}

/// Sets a connection up from its recipe: the secret, then the credential provider, then the gateway target
/// with the document the recipe builds. Each step adopts what an earlier attempt left, so a retry after a
/// failure half way finishes the job.
///
/// # Errors
/// A refusal that will not change, or [`SetupError::TryAgain`].
pub async fn set_up(
    store: &impl ConnectionStore,
    names: &ResourceNames,
    parameters: &BTreeMap<String, String>,
    scopes: &[&str],
    fields: SecretFields,
    recipe: &Recipe,
) -> Result<Provisioned, SetupError> {
    let target_schema =
        (recipe.target_schema)(parameters).ok_or(SetupError::Refused(Refusal::WrongFields))?;
    let client_id = fields
        .get("clientId")
        .ok_or(SetupError::Refused(Refusal::WrongFields))?
        .expose()
        .to_owned();
    let client_secret = fields
        .get("clientSecret")
        .ok_or(SetupError::Refused(Refusal::WrongFields))?;
    // The secret store holds the secret from here on; nothing below this line needs it.
    let stored = SecretString::new(json!({ "client_secret": client_secret.expose() }).to_string());
    let secret_ref = store.put_secret(&names.secret, &stored).await?;
    drop(stored);
    drop(fields);

    let provider = match store.find_provider(&names.provider).await? {
        Some(existing) => existing,
        None => {
            store
                .create_provider(&names.provider, &client_id, &secret_ref)
                .await?
        }
    };
    let target_ref = match store.find_target(&names.target).await? {
        Some(existing) => existing,
        None => {
            store
                .create_target(
                    &names.target,
                    &provider.reference,
                    &target_schema,
                    scopes,
                    recipe.grant,
                )
                .await?
        }
    };
    Ok(Provisioned {
        credential_provider_ref: provider.reference,
        authorization_callback_url: provider.authorization_callback_url,
        target_ref,
    })
}

/// The Jira recipes' target document, for the site the connection's `cloudId` names.
fn jira_target_schema(parameters: &BTreeMap<String, String>) -> Option<String> {
    parameters
        .get("cloudId")
        .map(|cloud_id| jira_read_schema(cloud_id))
}

/// The OpenAPI document of a Jira work-item target: search, read and edit, and nothing else. `cloud_id` is a
/// UUID the recipe has checked; it is the only request text in the document.
#[must_use]
pub fn jira_read_schema(cloud_id: &str) -> String {
    json!({
        "openapi": "3.0.1",
        "info": { "title": "Jira work items", "version": "1" },
        "servers": [{ "url": format!("https://api.atlassian.com/ex/jira/{cloud_id}") }],
        "paths": {
            "/rest/api/3/search/jql": {
                "get": {
                    "operationId": "searchIssues",
                    "summary": "Search work items with JQL.",
                    "parameters": [
                        { "name": "jql", "in": "query", "required": true, "schema": { "type": "string" },
                          "description": "The JQL query." },
                        { "name": "maxResults", "in": "query", "schema": { "type": "integer", "minimum": 1, "maximum": 100 } },
                        { "name": "nextPageToken", "in": "query", "schema": { "type": "string" } },
                        { "name": "fields", "in": "query", "schema": { "type": "array", "items": { "type": "string" } },
                          "description": "The fields to return for each work item." }
                    ],
                    "responses": { "200": { "description": "The matching work items.",
                        "content": { "application/json": { "schema": { "type": "object" } } } } }
                }
            },
            "/rest/api/3/issue/{issueIdOrKey}": {
                "get": {
                    "operationId": "getIssue",
                    "summary": "Read one work item.",
                    "parameters": [
                        { "name": "issueIdOrKey", "in": "path", "required": true, "schema": { "type": "string" } },
                        { "name": "fields", "in": "query", "schema": { "type": "array", "items": { "type": "string" } } }
                    ],
                    "responses": { "200": { "description": "The work item.",
                        "content": { "application/json": { "schema": { "type": "object" } } } } }
                },
                "put": {
                    "operationId": "editIssue",
                    "summary": "Edit one work item.",
                    "parameters": [
                        { "name": "issueIdOrKey", "in": "path", "required": true, "schema": { "type": "string" } }
                    ],
                    "requestBody": {
                        "required": true,
                        "content": { "application/json": { "schema": {
                            "type": "object",
                            "additionalProperties": false,
                            "required": ["fields"],
                            "properties": { "fields": { "type": "object", "additionalProperties": true } }
                        } } }
                    },
                    "responses": { "204": { "description": "The work item was updated." } }
                }
            }
        }
    })
    .to_string()
}
