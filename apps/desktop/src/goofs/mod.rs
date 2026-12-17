//! Goof artifacts: the workspace, manifests, fingerprints, staged regeneration,
//! sharing, extensions, panels and generation jobs.

pub mod candidate;
pub mod error;
pub mod extensions;
pub mod fingerprint;
pub mod fsutil;
pub mod hooks;
pub mod jobs;
pub mod library;
pub mod literal;
pub mod locks;
pub mod manifest;
pub mod package;
pub mod panel;
#[allow(clippy::disallowed_types)]
pub mod preview;
pub mod records;
pub mod runtime;
pub mod service;
#[allow(unsafe_code)]
pub mod sidecar_job;
pub mod state;
pub mod workspace;

pub use candidate::{
    Candidate, CandidateKind, CandidateReport, CandidateStatus, Pipeline, StageOptions,
};
pub use error::{GoofError, GoofResult};
pub use extensions::{ExtensionStatus, ExtensionStore, ExtensionVersion};
pub use hooks::{GoofTestHost, Hooks, ModelBroker, PanelScriptValidator};
pub use jobs::{GenerateRequest, JobRequest, JobRunner, JobStatus, RegenerateRequest};
pub use manifest::{AuthoringManifest, GoofOrigin, GoofRecord, Lineage};
pub use package::{ExportResult, ImportLimits};
pub use panel::{PanelOffer, PanelOutcome, PanelStatus, PanelStore};
pub use records::{
    ImportDecisionRequest, ImportOutcome, ImportSession, ImportStatus, InstallState,
};
pub use service::{
    AcceptOptions, AcceptOutcome, GoofService, InstanceReadiness, ResetOutcome, ValidationReport,
};
pub use workspace::{ForkOutcome, Workspace, WorkspaceLayout};
