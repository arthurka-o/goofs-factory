pub(super) mod dialog;
use super::model::{BetaStep, Snapshot};
use crate::contract::fingerprint_bytes;
use crate::core::AppState;
use crate::creation::jobs::JobStage;
use crate::goofs::{fsutil, manifest, package};
use crate::instances::ActivityKind;
use crate::instances::rehearsal::Rehearsal;
use crate::storage::Storage;
use goofs_protocol::{
    BetaGoofRating, BetaRatingCall, BetaRatingCheck, BetaRatingFile, BetaRatingTurn,
    BetaReportRequest,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
struct Usage {
    harness: String,
    live: bool,
    interactions: i64,
    failures: i64,
    dismissed: bool,
    verdict: Option<String>,
}

#[derive(Clone, Debug)]
pub struct Target {
    pub job: String,
    pub goof: String,
    pub tree: String,
    pub version: String,
    pub name: String,
    account: String,
    usage: Usage,
}

impl Target {
    pub fn hidden(&self) -> bool {
        self.usage.dismissed
    }

    pub fn verdict(&self) -> Option<&str> {
        self.usage.verdict.as_deref()
    }
}

fn key(account: &str, job: &str) -> String {
    format!(
        "studio.rating.v1.{}.{}",
        fingerprint_bytes(account.as_bytes()),
        job
    )
}

fn store(db: &Storage, account: &str, job: &str, usage: &Usage) {
    if let Ok(value) = serde_json::to_string(usage) {
        let _ = db.set_setting(&key(account, job), &value);
    }
}

fn load(db: &Storage, account: &str, job: &str) -> Option<Usage> {
    serde_json::from_str(&db.setting(&key(account, job)).ok()??).ok()
}

pub fn started(state: &AppState, job: &str) {
    if crate::integrations::server::beta_url().is_none() {
        return;
    }
    let services = state.services();
    let account = services.server.status().account_id;
    if !account.is_empty() {
        store(
            services.core.storage(),
            &account,
            job,
            &Usage {
                harness: format!(
                    "{}:{}",
                    crate::build_info::VERSION,
                    crate::build_info::COMMIT
                ),
                ..Default::default()
            },
        );
    }
}

fn live_use(s: &Snapshot, goof: &super::model::GoofRow) -> Option<(i64, i64)> {
    s.instances
        .iter()
        .filter(|i| {
            i.goof_id == goof.id
                && i.access
                    .as_ref()
                    .is_some_and(|a| a.tree_sha256 == goof.tree_sha256)
        })
        .map(|i| {
            // A chat trigger becomes an Event to hide the original text. Unhandled chat stays Chat.
            i.feedback
                .feed
                .iter()
                .filter(|l| l.replay.is_some() && l.kind != ActivityKind::Chat)
                .fold((0, 0), |(n, failed), l| {
                    (n + 1, failed + i64::from(l.failed))
                })
        })
        .max()
}

pub fn observe(db: &Storage, s: &Snapshot, rehearsal: Option<&Rehearsal>) -> Option<Target> {
    let account = &s.integrations.server.account_id;
    if s.integrations.twitch.beta != BetaStep::Ready
        || account.is_empty()
        || crate::integrations::server::beta_url().is_none()
    {
        return None;
    }
    let mut offer = None;
    for g in &s.goofs {
        let focused = s.focus.goof_id.as_ref() == Some(&g.id);
        let live = live_use(s, g);
        let practice = rehearsal.filter(|r| r.matches_build(&g.id, &g.tree_sha256));
        if !focused && live.is_none() && practice.is_none() {
            continue;
        }
        let Some(job) = s.creation.iter().find(|j| j.matches_installation(g)) else {
            continue;
        };
        let Some(mut usage) = load(db, account, &job.id) else {
            continue;
        };
        let (n, failures) = if let Some(stats) = live {
            if stats.0 >= 2 { stats } else { (0, 0) }
        } else if let Some(r) = practice {
            if r.attempts >= 2 || (r.view.take.is_some() && !r.view.next && !r.view.playing) {
                (r.attempts, r.failed_attempts)
            } else {
                (0, 0)
            }
        } else {
            (0, 0)
        };
        if n > 0
            && ((n > usage.interactions && live.is_some() == usage.live)
                || (live.is_some() && !usage.live))
        {
            usage.live = live.is_some();
            usage.interactions = n;
            usage.failures = failures;
            store(db, account, &job.id, &usage);
        }
        if focused && usage.interactions > 0 {
            offer = Some(Target {
                job: job.id.clone(),
                goof: g.id.clone(),
                tree: g.tree_sha256.clone(),
                version: g.version.clone(),
                name: g.name.clone(),
                account: account.clone(),
                usage,
            });
        }
    }
    offer.filter(|_| {
        !s.integrations.obs.streaming && !s.instances.iter().any(|i| i.status == "running")
    })
}

pub fn dismiss(db: &Storage, t: &Target) {
    if let Some(mut usage) = load(db, &t.account, &t.job) {
        usage.dismissed = true;
        store(db, &t.account, &t.job, &usage);
    }
}

#[derive(Clone)]
pub struct Submission {
    pub id: String,
    pub target: Target,
    pub verdict: String,
    pub note: String,
}

impl std::fmt::Debug for Submission {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Goof rating")
    }
}

fn sensitive(text: &str) -> bool {
    static PRIVATE: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
        regex::Regex::new(concat!(
            r"(?i)bearer\s+|oauth:|-----BEGIN [\w ]*PRIVATE KEY|(?:sk-|gh[pousr]_|github_pat_)[a-z0-9_-]{10,}|",
            r#"(?:(?:api[_ -]?key|password|secret|token|authorization|credential)s?['"]?\s*[:=])|"#,
            r"(?i)(?:https?|wss?|rtmps?|file)://|/home/|/Users/|[A-Z]:\\|[\w.+-]+@[\w.-]+\.[a-z]{2,}|",
            r"[\w-]{60,}|\x00"
        )).expect("rating filter")
    });
    PRIVATE.is_match(text)
}

fn clean(s: &str, max: usize, partial: &mut bool) -> String {
    if sensitive(s) || s.is_empty() || s.len() > max {
        *partial = true;
        return "[omitted]".into();
    }
    s.to_owned()
}

fn source(files: Vec<(String, Vec<u8>)>, partial: &mut bool) -> Vec<BetaRatingFile> {
    let mut left = 1_000_000;
    let mut out = Vec::new();
    for (path, bytes) in files {
        if path.len() > 256
            || package::is_excluded(&path)
            || path.starts_with("assets/")
            || sensitive(&path)
            || !path.split('/').all(|s| {
                !s.starts_with('.')
                    && s.bytes()
                        .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'.' | b'-' | b'_'))
            })
            || !(path.ends_with(".ts")
                || path.ends_with(".tsx")
                || matches!(path.as_str(), "goof.json" | "sounds.json"))
            || out.len() >= 96
            || bytes.len() > left
        {
            *partial = true;
            continue;
        }
        let Ok(text) = std::str::from_utf8(&bytes) else {
            *partial = true;
            continue;
        };
        if sensitive(text) {
            *partial = true;
            continue;
        }
        left -= bytes.len();
        let mut content = Vec::new();
        let mut rest = text;
        while !rest.is_empty() {
            let (chunk, next) = rest.split_at(rest.floor_char_boundary(65_536.min(rest.len())));
            content.push(chunk.to_string());
            rest = next;
        }
        out.push(BetaRatingFile { path, content });
    }
    out
}

fn evidence(state: &AppState, form: &Submission) -> Option<BetaGoofRating> {
    let services = state.services();
    let t = &form.target;
    let job = services.creation.job(&t.job).ok()?;
    let result = job.result.as_ref()?;
    if job.stage != JobStage::Done
        || job.goof_id.as_ref() != Some(&t.goof)
        || result["treeSha256"] != t.tree
        || result["version"] != t.version
    {
        return None;
    }
    let record = services.goofs.record(&t.goof).ok()?;
    if record.stale() || record.tree_sha256 != t.tree || record.version() != t.version {
        return None;
    }
    let files = fsutil::read_tree(&record.path, manifest::tree_skip()).ok()?;
    if fsutil::tree_sha256(&files) != t.tree {
        return None;
    }
    let mut partial = false;
    let mut conversation = Vec::new();
    let mut remaining = 100_000usize;
    for entry in result["review"].as_array().into_iter().flatten() {
        let Some(role @ ("assistant" | "user")) = entry["role"].as_str() else {
            partial = true;
            continue;
        };
        if conversation.len() >= 128 {
            partial = true;
            break;
        }
        let text = clean(
            entry["text"].as_str().unwrap_or_default(),
            remaining.min(16_384),
            &mut partial,
        );
        remaining = remaining.saturating_sub(text.len());
        conversation.push(BetaRatingTurn {
            role: role.to_owned(),
            text,
        });
    }
    let approved = job
        .contract
        .as_ref()?
        .active_items()
        .iter()
        .map(|item| clean(&item.text, 4096, &mut partial))
        .collect();
    let mut checks = Vec::new();
    let mut calls = Vec::new();
    let mut stages = Vec::new();
    let mut add = |kind: &str, data: &Value, builder: bool| {
        if stages.len() < 256 && kind.bytes().all(|b| b.is_ascii_lowercase() || b == b'_') {
            stages.push(kind.to_owned());
        } else {
            partial = true;
        }
        let count = |k: &str| data[k].as_i64().filter(|n| (0..=1_000_000_000).contains(n));
        if matches!(kind, "verification" | "tool_call") {
            if checks.len() >= 128 {
                partial = true;
                return;
            }
            let action = if kind == "verification" {
                "verification"
            } else {
                data["tool"].as_str().unwrap_or("tool")
            };
            checks.push(BetaRatingCheck {
                kind: clean(action, 64, &mut partial),
                ok: data["ok"].as_bool().unwrap_or(false),
                duration_ms: count("durationMs"),
                failures: count("failureCount").or_else(|| count("errorCount")),
                tests_ok: data["testsOk"].as_bool(),
                checks_ok: data["checksOk"]
                    .as_bool()
                    .or_else(|| data["validateOk"].as_bool()),
                digest_matches: data["digestMatches"].as_bool(),
            });
        }
        if kind != "model_call" {
            return;
        }
        if calls.len() >= 96 {
            partial = true;
            return;
        }
        let stage = if builder {
            "builder"
        } else {
            data["stage"].as_str().unwrap_or("creation")
        };

        calls.push(BetaRatingCall {
            stage: clean(stage, 64, &mut partial),
            model: data["model"].as_str().map(|m| clean(m, 128, &mut partial)),
            input_tokens: count("inputTokens"),
            output_tokens: count("outputTokens"),
            cached_input_tokens: count("cachedInputTokens").filter(|cached| {
                let valid = count("inputTokens").is_none_or(|input| *cached <= input);
                partial |= !valid;
                valid
            }),
            duration_ms: count("durationMs"),
            estimated: data["estimated"].as_bool(),
        });
    };
    for event in services.creation.events(&job.id).ok()? {
        add(&event.kind, &event.payload, false);
    }
    if let Some(id) = result["sessionId"].as_str() {
        for step in services.core.storage().agent_steps(id).ok()? {
            let data = if matches!(step.kind.as_str(), "model_call" | "tool_call") {
                serde_json::from_str(&step.payload_json).ok()?
            } else {
                Value::Null
            };
            add(&step.kind, &data, true);
        }
    }
    Some(BetaGoofRating {
        job_id: t.job.clone(),
        goof_id: t.goof.clone(),
        version: t.version.clone(),
        tree_sha256: t.tree.clone(),
        verdict: form.verdict.clone(),
        context: if t.usage.live { "live" } else { "rehearsal" }.into(),
        interactions: t.usage.interactions,
        failures: t.usage.failures,
        request: clean(&job.description, 16_384, &mut partial),
        conversation,
        approved,
        source: source(files, &mut partial),
        harness: t.usage.harness.clone(),
        is_revision: job.mode == crate::creation::jobs::CreationMode::Revise,
        contract_revision: i64::from(job.contract_revision),
        viewer_overlay: job.contract.as_ref()?.viewer_overlay,
        checks,
        calls,
        stages,
        partial,
    })
}

pub fn send(state: &AppState, form: &Submission) -> bool {
    let services = state.services();
    let t = &form.target;
    let db = services.core.storage();
    let Some(mut usage) = load(db, &t.account, &t.job) else {
        return false;
    };
    if usage.interactions == 0 || services.server.status().account_id != t.account {
        return false;
    }
    let Some(rating) = evidence(state, form) else {
        return false;
    };
    let mut report = BetaReportRequest {
        report_id: form.id.clone(),
        kind: "feedback".into(),
        message: Some(if form.note.is_empty() {
            format!("Goof rating: {}", form.verdict)
        } else {
            form.note.clone()
        }),
        screenshot_png: None,
        diagnostics: Some(goofs_protocol::BetaDiagnostics {
            version: crate::build_info::VERSION.into(),
            platform: std::env::consts::OS.into(),
            screen: "studio".into(),
            events: vec!["goof_rating".into()],
        }),
        rating: Some(rating),
    };
    if serde_json::to_vec(&report).is_ok_and(|s| s.len() > 2_800_000)
        && let Some(r) = &mut report.rating
    {
        r.source.clear();
        r.partial = true;
    }
    if !services.server.submit_report(&report, &t.account) {
        return false;
    }
    usage.verdict = Some(form.verdict.clone());
    usage.dismissed = true;
    store(db, &t.account, &t.job, &usage);
    true
}
