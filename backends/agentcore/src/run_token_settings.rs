#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RunTokenSettings {
    pub issuer: String,
    pub audiences: Vec<String>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum RunTokenSettingsError {
    Missing,
    Invalid,
    Conflict,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum RunTokenAudienceCardinality {
    Single,
    OneOrMore,
}

impl RunTokenSettingsError {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Missing => "missing",
            Self::Invalid => "invalid",
            Self::Conflict => "conflict",
        }
    }
}

pub const RUN_TOKEN_ISSUER_ENV: &str = "HYPERSHELL_RUN_TOKEN_ISSUER";
pub const RUN_TOKEN_AUDIENCE_ENV: &str = "HYPERSHELL_RUN_TOKEN_AUDIENCE";
pub const RUN_TOKEN_AUDIENCES_ENV: &str = "HYPERSHELL_RUN_TOKEN_AUDIENCES";

pub fn parse_run_token_settings(
    cardinality: RunTokenAudienceCardinality,
    mut value: impl FnMut(&str) -> Option<String>,
) -> Result<RunTokenSettings, RunTokenSettingsError> {
    let issuer = value(RUN_TOKEN_ISSUER_ENV)
        .filter(|issuer| !issuer.is_empty())
        .ok_or(RunTokenSettingsError::Missing)?;
    let singular = value(RUN_TOKEN_AUDIENCE_ENV);
    if singular.as_ref().is_some_and(String::is_empty) {
        return Err(RunTokenSettingsError::Invalid);
    }
    let plural = value(RUN_TOKEN_AUDIENCES_ENV)
        .map(|raw| {
            serde_json::from_str::<Vec<String>>(&raw)
                .map_err(|_| RunTokenSettingsError::Invalid)
                .and_then(|values| {
                    if values.is_empty() || values.iter().any(String::is_empty) {
                        Err(RunTokenSettingsError::Invalid)
                    } else {
                        Ok(values)
                    }
                })
        })
        .transpose()?;
    let audiences = match (singular, plural) {
        (Some(singular), Some(plural))
            if plural.len() == 1 && plural.first() == Some(&singular) =>
        {
            plural
        }
        (Some(_), Some(_)) => return Err(RunTokenSettingsError::Conflict),
        (Some(singular), None) => vec![singular],
        (None, Some(plural)) => plural,
        (None, None) => return Err(RunTokenSettingsError::Missing),
    };
    if cardinality == RunTokenAudienceCardinality::Single && audiences.len() != 1 {
        return Err(RunTokenSettingsError::Invalid);
    }

    Ok(RunTokenSettings { issuer, audiences })
}
