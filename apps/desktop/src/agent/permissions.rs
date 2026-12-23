//! The permission rules of the agent: ordered action/resource
//! rules, deny over ask over allow.

use crate::runner::{CapabilityGate, GateDecision, GrantSet, PermissionEffect, PermissionRule};

/// Read a workspace file.
pub const ACTION_READ: &str = "workspace.read";
/// List a workspace directory.
pub const ACTION_LIST: &str = "workspace.list";
/// Write a workspace file.
pub const ACTION_WRITE: &str = "workspace.write";
/// Delete a workspace file or directory.
pub const ACTION_DELETE: &str = "workspace.delete";
/// Move or rename a workspace path.
pub const ACTION_MOVE: &str = "workspace.move";
/// Validate a goof.
pub const ACTION_GOOF_VALIDATE: &str = "goof.validate";
/// Run the scenarios of a staged goof.
pub const ACTION_GOOF_TEST: &str = "goof.test";
/// Capture the preview of a staged goof.
pub const ACTION_GOOF_PREVIEW: &str = "goof.preview";
/// Apply a staged goof and repin the live instances.
pub const ACTION_GOOF_APPLY: &str = "goof.apply";
/// Ask the brokered model for a completion.
pub const ACTION_MODEL: &str = "model.complete";
/// Run a shell command; developer mode only.
pub const ACTION_SHELL: &str = "shell.exec";
/// Report that a build session finished its work.
pub const ACTION_FINISH: &str = "build.finish";

/// The ordered rules of the agent.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PermissionPolicy {
    rules: Vec<PermissionRule>,
    developer: bool,
}

impl Default for PermissionPolicy {
    fn default() -> Self {
        Self::standard()
    }
}

impl PermissionPolicy {
    /// The rules a release build runs with: reads and checks are allowed, writes ask, the shell is denied.
    pub fn standard() -> Self {
        let mut policy = Self {
            rules: Vec::new(),
            developer: false,
        };
        policy.push(ACTION_SHELL, "*", PermissionEffect::Deny);
        policy.push(ACTION_WRITE, "*", PermissionEffect::Ask);
        policy.push(ACTION_DELETE, "*", PermissionEffect::Ask);
        policy.push(ACTION_MOVE, "*", PermissionEffect::Ask);
        policy.push(ACTION_GOOF_PREVIEW, "*", PermissionEffect::Ask);
        policy.push(ACTION_GOOF_APPLY, "*", PermissionEffect::Ask);
        policy.push(ACTION_READ, "*", PermissionEffect::Allow);
        policy.push(ACTION_LIST, "*", PermissionEffect::Allow);
        policy.push(ACTION_GOOF_VALIDATE, "*", PermissionEffect::Allow);
        policy.push(ACTION_GOOF_TEST, "*", PermissionEffect::Allow);
        policy.push(ACTION_MODEL, "*", PermissionEffect::Allow);
        policy
    }

    /// The rules of developer mode: the shell asks per command instead of being denied.
    pub fn developer() -> Self {
        let mut policy = Self::standard();
        policy.developer = true;
        policy.rules.retain(|rule| rule.action != ACTION_SHELL);
        policy.push(ACTION_SHELL, "*", PermissionEffect::Ask);
        policy
    }

    /// The rules a creation build session runs with: autonomous candidate edits, no apply, no shell.
    pub fn build(locked_paths: &[String]) -> Self {
        let mut policy = Self {
            rules: Vec::new(),
            developer: false,
        };
        policy.push(ACTION_SHELL, "*", PermissionEffect::Deny);
        policy.push(ACTION_GOOF_APPLY, "*", PermissionEffect::Deny);
        policy.push(ACTION_GOOF_PREVIEW, "*", PermissionEffect::Deny);
        policy.push(ACTION_MODEL, "*", PermissionEffect::Deny);
        for path in locked_paths {
            policy.push(ACTION_WRITE, path.clone(), PermissionEffect::Deny);
            policy.push(ACTION_DELETE, path.clone(), PermissionEffect::Deny);
            policy.push(ACTION_MOVE, path.clone(), PermissionEffect::Deny);
        }
        policy.push(ACTION_WRITE, "*", PermissionEffect::Allow);
        policy.push(ACTION_DELETE, "*", PermissionEffect::Allow);
        policy.push(ACTION_MOVE, "*", PermissionEffect::Allow);
        policy.push(ACTION_READ, "*", PermissionEffect::Allow);
        policy.push(ACTION_LIST, "*", PermissionEffect::Allow);
        policy.push(ACTION_GOOF_VALIDATE, "*", PermissionEffect::Allow);
        policy.push(ACTION_GOOF_TEST, "*", PermissionEffect::Allow);
        policy.push(ACTION_FINISH, "*", PermissionEffect::Allow);
        policy
    }

    /// Adds a rule at the end of the order.
    pub fn push(
        &mut self,
        action: impl Into<String>,
        resource: impl Into<String>,
        effect: PermissionEffect,
    ) {
        self.rules.push(PermissionRule {
            action: action.into(),
            resource: resource.into(),
            effect,
        });
    }

    /// The ordered rules.
    pub fn rules(&self) -> &[PermissionRule] {
        &self.rules
    }

    /// Whether the shell is offered at all.
    pub fn developer_mode(&self) -> bool {
        self.developer
    }

    /// The gate the tools ask; unmatched actions are denied.
    pub fn gate(&self) -> CapabilityGate {
        CapabilityGate::new(self.rules.clone(), GrantSet::empty())
    }

    /// The decision for one action and resource: deny wins over ask, ask over allow, default deny.
    pub fn decide(&self, action: &str, resource: &str) -> GateDecision {
        let mut allowed = false;
        let mut asked = false;
        let mut denied = false;
        for rule in &self.rules {
            if !rule.matches(action, resource) {
                continue;
            }
            match rule.effect {
                PermissionEffect::Deny => denied = true,
                PermissionEffect::Ask => asked = true,
                PermissionEffect::Allow => allowed = true,
            }
        }
        if denied {
            GateDecision::Deny
        } else if asked {
            GateDecision::Ask
        } else if allowed {
            GateDecision::Allow
        } else {
            GateDecision::Deny
        }
    }
}
