//! The typed chat command parser.
//!
//! Commands are declared as bounded data: a prefix, a name, aliases and typed arguments with
//! explicit bounds. The parser walks the declaration, never a pattern, and emits a structured
//! command event.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// The most commands one set declares.
pub const MAX_COMMANDS: usize = 64;
/// The most aliases one command declares.
pub const MAX_ALIASES: usize = 8;
/// The most arguments one command declares.
pub const MAX_ARGS: usize = 8;
/// The most tokens one message is split into.
pub const MAX_TOKENS: usize = 16;
/// The longest text one command line may carry.
pub const MAX_LINE_LEN: usize = 512;
/// The longest name, alias or argument name.
pub const MAX_NAME_LEN: usize = 32;
/// The most options one choice argument declares.
pub const MAX_OPTIONS: usize = 32;

/// The type of one command argument.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CommandArgKind {
    Word,
    Text,
    Integer,
    Float,
    Boolean,
    Choice,
}

/// One declared argument of a command.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CommandArgDef {
    pub name: String,
    pub kind: CommandArgKind,
    #[serde(default)]
    pub required: bool,
    #[serde(default)]
    pub min: Option<f64>,
    #[serde(default)]
    pub max: Option<f64>,
    #[serde(default = "default_arg_len")]
    pub max_len: usize,
    #[serde(default)]
    pub options: Vec<String>,
    /// Takes the rest of the line as one text value.
    #[serde(default)]
    pub rest: bool,
    #[serde(default)]
    pub default: Option<Value>,
}

fn default_arg_len() -> usize {
    64
}

impl Default for CommandArgDef {
    fn default() -> Self {
        Self {
            name: String::new(),
            kind: CommandArgKind::Word,
            required: false,
            min: None,
            max: None,
            max_len: default_arg_len(),
            options: Vec::new(),
            rest: false,
            default: None,
        }
    }
}

/// One declared command.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CommandDef {
    pub name: String,
    #[serde(default)]
    pub aliases: Vec<String>,
    #[serde(default)]
    pub args: Vec<CommandArgDef>,
    #[serde(default)]
    pub description: Option<String>,
}

/// A refusal of the command parser.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CommandError {
    pub tag: String,
    pub message: String,
}

impl CommandError {
    /// Builds a refusal with a stable tag.
    pub fn new(tag: &str, message: impl Into<String>) -> Self {
        Self {
            tag: tag.to_string(),
            message: message.into(),
        }
    }
}

impl std::fmt::Display for CommandError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.tag, self.message)
    }
}

impl std::error::Error for CommandError {}

/// A parsed command, the structured event the runner delivers.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CommandEvent {
    pub name: String,
    pub alias: Option<String>,
    pub args: BTreeMap<String, Value>,
    pub raw: String,
    pub channel: String,
    pub user: String,
    pub at_ms: i64,
}

/// The declared commands of one goof.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CommandSet {
    prefix: String,
    defs: Vec<CommandDef>,
}

impl Default for CommandSet {
    fn default() -> Self {
        Self {
            prefix: "!".to_string(),
            defs: Vec::new(),
        }
    }
}

impl CommandSet {
    /// Validates a declaration and builds the set.
    pub fn new(prefix: impl Into<String>, defs: Vec<CommandDef>) -> Result<Self, CommandError> {
        let prefix = prefix.into();
        if prefix.is_empty() || prefix.chars().count() > 4 {
            return Err(CommandError::new(
                "goofs_command_prefix",
                "the command prefix must be one to four characters",
            ));
        }
        if !prefix.chars().all(is_prefix_char) {
            return Err(CommandError::new(
                "goofs_command_prefix",
                "the command prefix may only use ! ? / . $ : -",
            ));
        }
        if defs.len() > MAX_COMMANDS {
            return Err(CommandError::new(
                "goofs_command_declaration",
                format!("a command set declares at most {MAX_COMMANDS} commands"),
            ));
        }

        let mut seen: BTreeMap<String, String> = BTreeMap::new();
        for def in &defs {
            check_name(&def.name, "command name")?;
            if def.aliases.len() > MAX_ALIASES {
                return Err(CommandError::new(
                    "goofs_command_declaration",
                    format!("a command declares at most {MAX_ALIASES} aliases"),
                ));
            }
            for alias in &def.aliases {
                check_name(alias, "command alias")?;
                if let Some(owner) = seen.insert(alias.clone(), def.name.clone()) {
                    return Err(CommandError::new(
                        "goofs_command_duplicate",
                        format!("alias {alias} is already used by {owner}"),
                    ));
                }
            }
            if seen.insert(def.name.clone(), def.name.clone()).is_some() {
                return Err(CommandError::new(
                    "goofs_command_duplicate",
                    format!("command {} is declared twice", def.name),
                ));
            }
            if def.args.len() > MAX_ARGS {
                return Err(CommandError::new(
                    "goofs_command_declaration",
                    format!("a command declares at most {MAX_ARGS} arguments"),
                ));
            }
            let mut arg_names: BTreeMap<String, ()> = BTreeMap::new();
            for (index, arg) in def.args.iter().enumerate() {
                check_name(&arg.name, "argument name")?;
                if arg_names.insert(arg.name.clone(), ()).is_some() {
                    return Err(CommandError::new(
                        "goofs_command_duplicate",
                        format!("argument {} is declared twice", arg.name),
                    ));
                }
                if arg.max_len == 0 || arg.max_len > MAX_LINE_LEN {
                    return Err(CommandError::new(
                        "goofs_command_declaration",
                        format!("an argument length bound must be 1..={MAX_LINE_LEN}"),
                    ));
                }
                if arg.rest && index + 1 != def.args.len() {
                    return Err(CommandError::new(
                        "goofs_command_declaration",
                        "a rest argument must be the last one",
                    ));
                }
                if let (Some(min), Some(max)) = (arg.min, arg.max)
                    && min > max
                {
                    return Err(CommandError::new(
                        "goofs_command_declaration",
                        "an argument minimum must not exceed its maximum",
                    ));
                }
                if arg.kind == CommandArgKind::Choice {
                    if arg.options.is_empty() || arg.options.len() > MAX_OPTIONS {
                        return Err(CommandError::new(
                            "goofs_command_declaration",
                            format!("a choice argument declares 1..={MAX_OPTIONS} options"),
                        ));
                    }
                    for option in &arg.options {
                        if option.is_empty() || option.chars().count() > 64 {
                            return Err(CommandError::new(
                                "goofs_command_declaration",
                                "a choice option must be 1..=64 characters",
                            ));
                        }
                    }
                }
            }
        }

        Ok(Self { prefix, defs })
    }

    /// The prefix that opens a command line.
    pub fn prefix(&self) -> &str {
        &self.prefix
    }

    /// The declared commands.
    pub fn defs(&self) -> &[CommandDef] {
        &self.defs
    }

    /// The command a name or alias resolves to.
    pub fn lookup(&self, name: &str) -> Option<&CommandDef> {
        let lowered = name.to_ascii_lowercase();
        self.defs
            .iter()
            .find(|def| def.name == lowered || def.aliases.contains(&lowered))
    }

    /// Parses one chat line; `Ok(None)` when the line is not a declared command.
    pub fn parse(
        &self,
        channel: &str,
        user: &str,
        text: &str,
        at_ms: i64,
    ) -> Result<Option<CommandEvent>, CommandError> {
        if text.chars().count() > MAX_LINE_LEN {
            return Err(CommandError::new(
                "goofs_command_too_long",
                format!("a command line is at most {MAX_LINE_LEN} characters"),
            ));
        }
        let Some(rest) = text.strip_prefix(self.prefix.as_str()) else {
            return Ok(None);
        };
        let tokens = tokenize(rest)?;
        let Some(head) = tokens.first() else {
            return Ok(None);
        };
        let Some(def) = self.lookup(head) else {
            return Ok(None);
        };
        let alias = if def.name == head.to_ascii_lowercase() {
            None
        } else {
            Some(head.to_ascii_lowercase())
        };

        let mut args: BTreeMap<String, Value> = BTreeMap::new();
        let mut index = 1usize;
        for arg in &def.args {
            if arg.rest {
                let remaining = tokens[index.min(tokens.len())..].join(" ");
                if remaining.is_empty() {
                    if arg.required {
                        return Err(CommandError::new(
                            "goofs_command_missing_arg",
                            format!("command {} needs {}", def.name, arg.name),
                        ));
                    }
                    if let Some(default) = &arg.default {
                        args.insert(arg.name.clone(), default.clone());
                    }
                } else {
                    if remaining.chars().count() > arg.max_len {
                        return Err(CommandError::new(
                            "goofs_command_arg_too_long",
                            format!("argument {} is longer than {}", arg.name, arg.max_len),
                        ));
                    }
                    args.insert(arg.name.clone(), Value::String(remaining));
                }
                index = tokens.len();
                continue;
            }
            if index >= tokens.len() {
                if arg.required {
                    return Err(CommandError::new(
                        "goofs_command_missing_arg",
                        format!("command {} needs {}", def.name, arg.name),
                    ));
                }
                if let Some(default) = &arg.default {
                    args.insert(arg.name.clone(), default.clone());
                }
                continue;
            }
            let token = tokens[index].clone();
            index += 1;
            args.insert(arg.name.clone(), parse_arg(arg, &token)?);
        }
        if index < tokens.len() {
            return Err(CommandError::new(
                "goofs_command_too_many_args",
                format!("command {} takes no more arguments", def.name),
            ));
        }

        Ok(Some(CommandEvent {
            name: def.name.clone(),
            alias,
            args,
            raw: text.to_string(),
            channel: channel.to_string(),
            user: user.to_string(),
            at_ms,
        }))
    }
}

fn is_prefix_char(ch: char) -> bool {
    matches!(ch, '!' | '?' | '/' | '.' | '$' | ':' | '-')
}

fn check_name(name: &str, what: &str) -> Result<(), CommandError> {
    if name.is_empty() || name.chars().count() > MAX_NAME_LEN {
        return Err(CommandError::new(
            "goofs_command_declaration",
            format!("a {what} must be 1..={MAX_NAME_LEN} characters"),
        ));
    }
    if !name
        .chars()
        .all(|ch| ch.is_ascii_lowercase() || ch.is_ascii_digit() || ch == '_' || ch == '-')
    {
        return Err(CommandError::new(
            "goofs_command_declaration",
            format!("a {what} may only use lowercase letters, digits, _ and -"),
        ));
    }
    Ok(())
}

fn tokenize(text: &str) -> Result<Vec<String>, CommandError> {
    let mut tokens: Vec<String> = Vec::new();
    let mut current = String::new();
    let mut in_quotes = false;
    let mut quoted = false;
    let mut chars = text.chars().peekable();

    while let Some(ch) = chars.next() {
        if in_quotes {
            if ch == '\\' {
                match chars.next() {
                    Some(next) => current.push(next),
                    None => {
                        return Err(CommandError::new(
                            "goofs_command_bad_quote",
                            "a command line ends inside an escape",
                        ));
                    }
                }
                continue;
            }
            if ch == '"' {
                in_quotes = false;
                continue;
            }
            current.push(ch);
            continue;
        }
        if ch == '"' {
            in_quotes = true;
            quoted = true;
            continue;
        }
        if ch.is_whitespace() {
            if !current.is_empty() || quoted {
                tokens.push(std::mem::take(&mut current));
                quoted = false;
            }
            continue;
        }
        current.push(ch);
        if current.chars().count() > MAX_LINE_LEN {
            return Err(CommandError::new(
                "goofs_command_too_long",
                "a command token is too long",
            ));
        }
    }
    if in_quotes {
        return Err(CommandError::new(
            "goofs_command_bad_quote",
            "a command line ends inside a quoted value",
        ));
    }
    if !current.is_empty() || quoted {
        tokens.push(current);
    }
    if tokens.len() > MAX_TOKENS {
        return Err(CommandError::new(
            "goofs_command_too_many_args",
            format!("a command line carries at most {MAX_TOKENS} tokens"),
        ));
    }
    Ok(tokens)
}

fn parse_arg(arg: &CommandArgDef, token: &str) -> Result<Value, CommandError> {
    match arg.kind {
        CommandArgKind::Word | CommandArgKind::Text => {
            if token.is_empty() && arg.kind == CommandArgKind::Word {
                return Err(CommandError::new(
                    "goofs_command_bad_arg",
                    format!("argument {} must not be empty", arg.name),
                ));
            }
            if token.chars().count() > arg.max_len {
                return Err(CommandError::new(
                    "goofs_command_arg_too_long",
                    format!("argument {} is longer than {}", arg.name, arg.max_len),
                ));
            }
            Ok(Value::String(token.to_string()))
        }
        CommandArgKind::Integer => {
            let parsed = parse_integer(token).ok_or_else(|| {
                CommandError::new(
                    "goofs_command_bad_arg",
                    format!("argument {} must be an integer", arg.name),
                )
            })?;
            let value = parsed as f64;
            check_bounds(arg, value)?;
            Ok(Value::Number(parsed.into()))
        }
        CommandArgKind::Float => {
            let parsed: f64 = token.parse().map_err(|_| {
                CommandError::new(
                    "goofs_command_bad_arg",
                    format!("argument {} must be a number", arg.name),
                )
            })?;
            if !parsed.is_finite() {
                return Err(CommandError::new(
                    "goofs_command_bad_arg",
                    format!("argument {} must be a finite number", arg.name),
                ));
            }
            check_bounds(arg, parsed)?;
            serde_json::Number::from_f64(parsed)
                .map(Value::Number)
                .ok_or_else(|| {
                    CommandError::new(
                        "goofs_command_bad_arg",
                        format!("argument {} is out of range", arg.name),
                    )
                })
        }
        CommandArgKind::Boolean => {
            let lowered = token.to_ascii_lowercase();
            match lowered.as_str() {
                "true" | "yes" | "on" | "1" => Ok(Value::Bool(true)),
                "false" | "no" | "off" | "0" => Ok(Value::Bool(false)),
                _ => Err(CommandError::new(
                    "goofs_command_bad_arg",
                    format!("argument {} must be a boolean", arg.name),
                )),
            }
        }
        CommandArgKind::Choice => {
            if arg.options.iter().any(|option| option == token) {
                return Ok(Value::String(token.to_string()));
            }
            let lowered = token.to_ascii_lowercase();
            match arg
                .options
                .iter()
                .find(|option| option.to_ascii_lowercase() == lowered)
            {
                Some(option) => Ok(Value::String(option.clone())),
                None => Err(CommandError::new(
                    "goofs_command_bad_arg",
                    format!("argument {} is not one of its options", arg.name),
                )),
            }
        }
    }
}

fn parse_integer(token: &str) -> Option<i64> {
    let body = token
        .strip_prefix('-')
        .or_else(|| token.strip_prefix('+'))
        .unwrap_or(token);
    if body.is_empty() || body.len() > 18 || !body.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    token.parse::<i64>().ok()
}

fn check_bounds(arg: &CommandArgDef, value: f64) -> Result<(), CommandError> {
    if let Some(min) = arg.min
        && value < min
    {
        return Err(CommandError::new(
            "goofs_command_arg_range",
            format!("argument {} is below its minimum", arg.name),
        ));
    }
    if let Some(max) = arg.max
        && value > max
    {
        return Err(CommandError::new(
            "goofs_command_arg_range",
            format!("argument {} is above its maximum", arg.name),
        ));
    }
    Ok(())
}
