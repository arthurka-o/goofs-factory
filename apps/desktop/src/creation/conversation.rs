//! Model contributions are proposals. Only the desktop resolves the next step.

mod evidence;
mod plan;
pub(super) use evidence::notification_in;
use evidence::{RECORDING, SYNTHESIS, cited, claimed_input, mentions, source_choice, source_text};

use goofs_protocol::HOST_BINDINGS;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::contract::{NewContractItem, VisualChange, clean_generated_name};
use super::example::{Effect, Example, Input, live_notification};
use super::interpret::{Choice, RevisionChange};
use super::jobs::{CreationJob, CreationMode, JobStage};
use super::service::{assistant_reply, review_messages, review_result};
use crate::goofs::error::{GoofError, GoofResult};

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Selection {
    kind: String,
    #[serde(default)]
    value: String,
    #[serde(default)]
    quote: String,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct FurtherAction {
    #[serde(skip_serializing_if = "Option::is_none")]
    input: Option<Selection>,
    effect: Selection,
    #[serde(skip_serializing_if = "Option::is_none")]
    line: Option<String>,
}

#[derive(Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
struct Contribution {
    reply: String,
    question: String,
    choices: Vec<Choice>,
    limit: String,
    omitted: String,
    alternative: String,
    name: String,
    summary: String,
    viewer_overlay: Option<bool>,
    input: Option<Selection>,
    effect: Option<Selection>,
    line: Option<String>,
    also: Vec<FurtherAction>,
    condition: Option<String>,
    items: Vec<NewContractItem>,
    changes: Vec<RevisionChange>,
    additions: Vec<NewContractItem>,
    removals: Vec<String>,
    visual_change: Option<VisualChange>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Decision<T> {
    value: T,
    quote: String,
    turn: usize,
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Decisions {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    input: Option<Decision<Input>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    effect: Option<Decision<Effect>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    line: Option<Decision<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    viewer_overlay: Option<bool>,
}

fn invalid(field: &'static str, message: &'static str) -> GoofError {
    GoofError::new("invalid_interpret", message).with_path(field)
}

fn short(text: &str, limit: usize) -> bool {
    !text.trim().is_empty() && text.chars().count() <= limit && !text.chars().any(char::is_control)
}

fn evidence<T>(
    review: &[Value],
    value: T,
    quote: &str,
    field: &'static str,
) -> GoofResult<Decision<T>> {
    let quote = quote.trim();
    if short(quote, 240)
        && let Some(turn) = review
            .iter()
            .rposition(|m| evidence::user_sources(m).any(|s| s.contains(quote)))
    {
        return Ok(Decision {
            value,
            quote: quote.to_owned(),
            turn,
        });
    }
    Err(invalid(
        field,
        match field {
            "effect" => {
                "Set effect.quote to the exact words requesting this action in the user message or chosenDetail. Keep the requested operation. For an unresolved choice send only question and choices."
            }
            _ => "Quote the user's exact words or chosenDetail. Ask if undecided.",
        },
    ))
}

impl Decisions {
    fn inherit(&mut self, example: &Example) {
        self.input
            .get_or_insert_with(|| inherited(example.input.clone()));
        self.effect
            .get_or_insert_with(|| inherited(example.effect.clone()));
        if let Effect::Speech(text) = &example.effect
            && !text.is_empty()
        {
            self.line.get_or_insert_with(|| inherited(text.clone()));
        }
    }
}

fn current(job: &CreationJob) -> GoofResult<Decisions> {
    let result = job.result.as_ref().unwrap_or(&Value::Null);
    let mut facts = result
        .get("decisions")
        .cloned()
        .map(serde_json::from_value)
        .transpose()?
        .unwrap_or_else(Decisions::default);
    if let Some(base) = &job.contract {
        let mut examples = base
            .active_items()
            .into_iter()
            .filter_map(|i| i.example.as_ref());
        let Some(first) = examples.next() else {
            facts.viewer_overlay = facts.viewer_overlay.or(base.viewer_overlay);
            return Ok(facts);
        };
        // A mixed goof has no single inherited trigger. Use the named rule once the edit identifies it.
        if examples.next().is_some() && !super::service::requires_answer(result) {
            return Ok(Decisions {
                viewer_overlay: base.viewer_overlay,
                ..Default::default()
            });
        }
        if result.get("decisions").is_none() {
            facts.inherit(first);
            facts.viewer_overlay = base.viewer_overlay;
        }
    }
    Ok(facts)
}

fn inherited<T>(value: T) -> Decision<T> {
    Decision {
        value,
        quote: String::new(),
        turn: 0,
    }
}

fn messages(job: &CreationJob) -> Vec<Value> {
    let mut turns = review_messages(&job.result);
    if turns.is_empty() {
        turns.push(json!({"role":"user","text":job.description}));
    }
    if let Some(answer) = job
        .result
        .as_ref()
        .and_then(|r| r.get("pendingAnswer"))
        .and_then(Value::as_str)
    {
        let mut reply = json!({"role":"user","text":answer});
        if let Some(index) = job
            .result
            .as_ref()
            .and_then(|r| r["pendingChoice"].as_u64())
            && let Some(question) = turns.last()
        {
            reply["choiceIndex"] = json!(index);
            if let Some(detail) = question["choiceDescriptions"][index as usize].as_str() {
                reply["chosenDetail"] = json!(detail);
            }
        }
        turns.push(reply);
    }
    turns
}

fn outward_actions() -> impl Iterator<Item = &'static str> {
    HOST_BINDINGS
        .iter()
        .filter(|b| {
            b.surface
                && b.outward
                && !matches!(
                    b.id,
                    "twitch.chat.read" | "twitch.events.read" | "scene.draw"
                )
        })
        .map(|b| b.id)
}

pub(super) fn context(job: &CreationJob, history: &[Value]) -> GoofResult<(String, String)> {
    let guidance = if job.contract.is_some() {
        include_str!("../../../../packages/harness/prompts/creation/change.md")
    } else {
        include_str!("../../../../packages/harness/prompts/creation/plan.md")
    };
    let actions = outward_actions().collect::<Vec<_>>();
    let policy = include_str!("../../../../packages/harness/prompts/creation/contribution.md");
    let system = format!(
        "{policy}\n{guidance}\nOutward actions: {}.\n{}",
        actions.join(", "),
        super::acceptance::live_input_reference()
    );
    let mut turns = messages(job);
    let latest = turns.pop().unwrap_or_default();
    if latest["choiceIndex"].is_u64()
        && let Some(question) = turns.last_mut()
    {
        // Only the chosen option is evidence. Keep the original question for context.
        *question = json!({"role":"assistant","text":question["text"]});
    }
    let mut prompt = json!({
        "decisions":current(job)?,
        "platforms":job.platforms,
    });
    if !turns.is_empty() {
        prompt["recent"] = json!(&turns[turns.len().saturating_sub(6)..]);
        if turns.len() > 6 {
            prompt["request"] = json!(job.description);
        }
    }
    if let Some(contract) = &job.contract {
        prompt["plan"] = json!({"name":contract.name,"viewerOverlay":contract.viewer_overlay,"items":contract.active_items()});
    }
    if !history.is_empty() {
        prompt["earlierEdits"] = json!(&history[history.len().saturating_sub(4)..]);
    }
    let mut request = format!("{prompt}\nLatest message: {}", latest["text"]);
    if let Some(detail) = latest["chosenDetail"].as_str() {
        request.push_str("\nchosenDetail: ");
        request.push_str(detail);
    }
    Ok((system, request))
}

impl Contribution {
    fn parse(text: &str) -> GoofResult<Self> {
        let body = super::model::strip_fences(text.trim()).trim_start();
        if !body.starts_with('{') {
            return Err(invalid(
                "contribution",
                "Return one JSON object, starting with { and ending with }.",
            ));
        }
        let mut contribution: Self = serde_json::from_str(body)
            .map_err(|_| invalid("contribution", "Return one JSON object with the supplied field types. For a question use question and optional choices."))?;
        // A limitation can offer a separate, opt-in alternative. Its speculative plan is never a user decision.
        if !contribution.limit.trim().is_empty() {
            let alternative = contribution.alternative.trim();
            let omitted = contribution.omitted.trim();
            let narrower = !alternative.is_empty() && !omitted.is_empty();
            contribution = Self {
                limit: contribution.limit.trim().to_owned(),
                alternative: if narrower {
                    alternative.to_owned()
                } else {
                    String::new()
                },
                omitted: if narrower {
                    omitted.to_owned()
                } else {
                    String::new()
                },
                ..Self::default()
            };
        }
        // A question blocks review. Keep decisions, not a speculative set of rules beside it.
        if !contribution.question.is_empty()
            && !contribution.items.is_empty()
            && !contribution.edits()
        {
            contribution.items.clear();
            contribution.also.clear();
            contribution.condition = None;
        }
        let c = &contribution;
        if c.name.chars().count() > 120
            || c.input.iter().chain(c.effect.iter()).any(|s| {
                s.kind.len() > 96 || s.value.chars().count() > 240 || s.quote.chars().count() > 240
            })
        {
            return Err(invalid(
                "contribution",
                "Use a short name and quote only the decision itself.",
            ));
        }
        if (!c.question.is_empty() && !short(&c.question, 1000))
            || c.reply.chars().count() > 1000
            || c.limit.chars().count() > 1000
            || c.summary.chars().count() > 512
        {
            return Err(invalid("reply", "Use one short, plain-language reply."));
        }
        if !c.choices.is_empty()
            && (c.question.is_empty()
                || !(2..=4).contains(&c.choices.len())
                || c.choices.iter().enumerate().any(|(i, option)| {
                    !short(&option.label, 80)
                        || !short(&option.description, 240)
                        || c.choices[..i].iter().any(|other| {
                            other.label.trim().to_lowercase() == option.label.trim().to_lowercase()
                        })
                        || matches!(
                            option.label.trim().to_lowercase().as_str(),
                            "something else" | "другое" | "другой вариант"
                        )
                }))
        {
            return Err(invalid(
                "choices",
                "Give 2–4 distinct options, best first. Limit labels to 80 characters and descriptions to one short sentence. The app supplies Something else.",
            ));
        }
        if c.alternative.is_empty() != c.omitted.is_empty()
            || (!c.alternative.is_empty() && c.limit.is_empty())
            || c.omitted.chars().count() > 512
            || c.alternative.chars().count() > 4000
        {
            return Err(invalid(
                "limit",
                "Pair a limit with both omitted and alternative or neither.",
            ));
        }
        Ok(contribution)
    }

    fn edits(&self) -> bool {
        !self.changes.is_empty()
            || !self.additions.is_empty()
            || !self.removals.is_empty()
            || self.visual_change.is_some()
    }
}

#[derive(Clone, Copy)]
enum Missing {
    Input,
    Voice,
}

impl Missing {
    fn ask(self, ru: bool) -> (&'static str, Vec<Choice>) {
        let (question, options) = match (self, ru) {
            (Self::Input, false) => (
                "How should I know when to start it?",
                [
                    ("I’ll press a button in Studio", "Only you can start it."),
                    (
                        "Use a chat command",
                        "Let a viewer trigger it with a message.",
                    ),
                ],
            ),
            (Self::Input, true) => (
                "Как запускать действие?",
                [
                    (
                        "Нажму кнопку в Студии",
                        "Только вы сможете запустить действие.",
                    ),
                    (
                        "По команде в чате",
                        "Зритель сможет запустить действие сообщением.",
                    ),
                ],
            ),
            (Self::Voice, false) => (
                "How should the line sound?",
                [
                    (
                        "Use text-to-speech",
                        "Read the line with your configured voice.",
                    ),
                    ("Play my recording", "Attach your own clip in Configure."),
                ],
            ),
            (Self::Voice, true) => (
                "Как озвучить реплику?",
                [
                    ("Синтез речи", "Прочитать текст выбранным голосом."),
                    ("Моя запись", "Загрузить аудиофайл в настройках гуфа."),
                ],
            ),
        };
        (
            question,
            options
                .into_iter()
                .map(|(label, description)| Choice {
                    label: label.into(),
                    description: description.into(),
                })
                .collect(),
        )
    }
}

fn update<T: PartialEq>(
    current: &mut Option<Decision<T>>,
    next: Decision<T>,
    field: &'static str,
) -> GoofResult<()> {
    if let Some(old) = current {
        if old.value == next.value {
            return Ok(());
        }
        if !old.quote.is_empty() && next.turn <= old.turn {
            return Err(invalid(
                field,
                "Keep the current decision unless the user corrected it in a later message.",
            ));
        }
    }
    *current = Some(next);
    Ok(())
}

impl Decisions {
    fn update(&mut self, c: &Contribution, turns: &[Value]) -> GoofResult<Option<Missing>> {
        let mut missing = None;
        if let Some(entry) = &c.input {
            if let Some(input) = claimed_input(
                entry,
                turns,
                c.line
                    .as_deref()
                    .or_else(|| self.line.as_ref().map(|d| d.value.as_str())),
            ) {
                if let Input::Clock(ms) = &input
                    && evidence::cited_delay(&entry.quote).is_some_and(|expected| expected != *ms)
                {
                    return Err(invalid(
                        "input",
                        "Use the number of milliseconds in the quoted duration. Quote the requested wake-up interval, not a different time in the request.",
                    ));
                }
                update(
                    &mut self.input,
                    evidence(turns, input, &entry.quote, "input")?,
                    "input",
                )?;
            } else {
                self.input = None;
                missing = Some(Missing::Input);
            }
        }
        let requested = c.effect.as_ref().map(|e| e.kind.as_str());
        let recording = requested == Some("audio.play")
            && c.effect.as_ref().is_some_and(|e| {
                matches!(
                    source_choice(source_text(turns, &e.quote), c.line.as_deref()),
                    Some(evidence::Source::Chosen {
                        value: Effect::Clip,
                        ..
                    })
                )
            });
        let speech =
            recording || matches!(requested, Some("tts" | "tts.speak" | "speech" | "clip"));
        let line = c.line.as_deref().or_else(|| {
            c.effect
                .as_ref()
                .filter(|e| speech && !e.value.is_empty())
                .map(|e| e.value.as_str())
        });
        if speech || (requested.is_none() && (line.is_some() || self.line.is_some())) {
            let from = self.effect.as_ref().map_or(0, |decision| decision.turn);
            let latest = turns
                .iter()
                .enumerate()
                .skip(from)
                .rev()
                .find_map(|(turn, message)| {
                    if message["role"] != "user" {
                        return None;
                    }
                    let source = evidence::user_sources(message).find_map(|s| {
                        source_choice(
                            s,
                            line.or_else(|| self.line.as_ref().map(|l| l.value.as_str())),
                        )
                    })?;
                    Some((turn, source))
                });
            match latest {
                Some((turn, evidence::Source::Chosen { value, quote, .. })) => {
                    update(
                        &mut self.effect,
                        Decision {
                            value,
                            quote: quote.to_owned(),
                            turn,
                        },
                        "effect",
                    )?;
                }
                Some((_, evidence::Source::Undecided)) => self.effect = None,
                None => {}
            }
            if !matches!(
                self.effect.as_ref().map(|d| &d.value),
                Some(Effect::Speech(_) | Effect::Clip)
            ) {
                missing = Some(Missing::Voice);
            }
        } else if let Some(entry) = &c.effect {
            let effect = match entry.kind.as_str() {
                "overlay" => Effect::Overlay,
                "panel" => Effect::Panel,
                "sound" => Effect::Sound,
                "obs.stream.stop" if !evidence::stream_stop(turns, &entry.quote) => {
                    return Err(invalid(
                        "effect",
                        "Include a stream stop only when the streamer explicitly asks for it. Quote the request to end the broadcast, or keep the action local.",
                    ));
                }
                binding @ ("twitch.poll.manage" | "twitch.prediction.manage") => {
                    let allowed: &[&str] = if binding == "twitch.poll.manage" {
                        &["read", "create", "end", "archive"]
                    } else {
                        &["read", "create", "lock", "resolve", "cancel"]
                    };
                    if !allowed.contains(&entry.value.as_str()) {
                        return Err(invalid(
                            "effect",
                            "Set effect.value to the requested poll operation (read, create, end, archive) or prediction operation (read, create, lock, resolve, cancel).",
                        ));
                    }
                    Effect::Activity {
                        binding: binding.into(),
                        operation: entry.value.clone(),
                    }
                }
                id if outward_actions().any(|binding| binding == id) => {
                    Effect::Binding(id.to_owned())
                }
                _ => {
                    return Err(invalid(
                        "effect",
                        "For a requested external action choose one listed binding and quote the user. For local behavior omit effect.",
                    ));
                }
            };
            self.line = None;
            update(
                &mut self.effect,
                evidence(turns, effect, &entry.quote, "effect")?,
                "effect",
            )?;
        }
        if let Some(text) = line {
            update(
                &mut self.line,
                evidence(turns, text.to_owned(), text, "line")?,
                "line",
            )?;
        }
        if c.question.is_empty()
            && matches!(requested, Some("tts" | "speech"))
            && matches!(
                self.effect.as_ref().map(|d| &d.value),
                Some(Effect::Speech(_))
            )
            && self.line.is_none()
        {
            return Err(invalid(
                "line",
                "Supply the exact spoken words in line, even with a timing rule. Use tts.speak without line only for speech composed at runtime.",
            ));
        }
        if c.question.is_empty()
            && let Some(stop) = &self.effect
            && stop.value.binding() == Some("obs.stream.stop")
            && !stop.quote.is_empty()
            && let Some(message) = turns.get(stop.turn).and_then(|turn| turn["text"].as_str())
            && !evidence::check_stop_input(message, self.input.as_ref().map(|d| &d.value))
        {
            return Err(invalid(
                "input",
                "A countdown ends the broadcast at expiry. Set input.kind to clock, value to the initial duration in milliseconds, and quote that duration. Describe buttons or chat that change the remaining time in separate rules.",
            ));
        }
        if let Some(value) = c.viewer_overlay {
            self.viewer_overlay = Some(value);
        }
        Ok(missing)
    }
}

pub(super) struct Step {
    pub job: CreationJob,
    pub kind: &'static str,
    pub payload: Value,
}

fn finish(
    mut job: CreationJob,
    stage: JobStage,
    result: Value,
    kind: &'static str,
    mut data: Value,
) -> GoofResult<Step> {
    job.transition(stage, crate::storage::now_ms())?;
    job.error = None;
    data["revision"] = json!(job.contract_revision);
    data["interface"] = json!(job.conversation);
    data["messages"] = json!(result["review"].as_array().map_or(0, Vec::len));
    job.result = Some(result);
    Ok(Step {
        job,
        kind,
        payload: data,
    })
}

pub(super) fn reviewing(job: &CreationJob) -> bool {
    job.contract.as_ref().is_some_and(|c| !c.is_approved())
}

fn ask(
    job: CreationJob,
    mut review: Vec<Value>,
    decisions: &Decisions,
    c: &Contribution,
    question: &str,
    choices: &[Choice],
) -> GoofResult<Step> {
    let pending = reviewing(&job);
    let mut result = job.result.clone().unwrap_or(json!({}));
    result["decisions"] = json!(decisions);
    let previous = result.get("draftPlan").cloned().unwrap_or(json!({}));
    let mut draft = previous;
    if let Some(name) = clean_generated_name(Some(&c.name)) {
        draft["name"] = json!(name);
    }
    if !c.summary.trim().is_empty() {
        draft["summary"] = json!([c.summary.trim()]);
    }
    if let Some(overlay) = decisions.viewer_overlay {
        draft["viewerOverlay"] = json!(overlay);
    }
    if draft.as_object().is_some_and(|m| !m.is_empty()) {
        result["draftPlan"] = draft;
    }
    review.push(assistant_reply(question, choices));
    let outcome = if pending { "clarify" } else { "brainstorm" };
    let mut next = review_result(Some(result), review, outcome);
    if pending {
        next.insert("requiresAnswer".into(), json!(true));
    }
    let stage = if pending {
        JobStage::AwaitingContract
    } else {
        JobStage::Brainstorming
    };
    finish(
        job,
        stage,
        Value::Object(next),
        if pending {
            "contract_clarified"
        } else {
            "interpreted"
        },
        json!({"outcome":outcome,"choices":choices.len()}),
    )
}

fn compact(mut value: Value) -> Value {
    if let Some(fields) = value.as_object_mut() {
        fields.retain(|_, field| {
            !(field.is_null()
                || field.as_str() == Some("")
                || field.as_array().is_some_and(Vec::is_empty))
        });
    }
    value
}

pub(super) fn propose(
    job: &CreationJob,
    text: &str,
    ru: bool,
    tts_ready: bool,
) -> GoofResult<Step> {
    let mut c = Contribution::parse(text)?;
    let review = messages(job);
    for selection in c.input.iter_mut().chain(c.effect.iter_mut()).chain(
        c.also
            .iter_mut()
            .flat_map(|x| x.input.iter_mut().chain([&mut x.effect])),
    ) {
        if let Some(original) = cited(&review, &selection.quote) {
            selection.quote = original.to_owned();
        }
    }
    if let Some(condition) = &mut c.condition
        && let Some(original) = cited(
            &review,
            condition.trim().trim_matches(['"', '“', '”', '«', '»']),
        )
    {
        *condition = original.to_owned();
    }
    let fields = compact(serde_json::to_value(&c)?);
    let at = review.len() - 1;
    let mut step = apply(job, c, review, ru, tts_ready)?;
    let result = step
        .job
        .result
        .as_mut()
        .expect("a conversation step has a result");
    let mut turns = job
        .result
        .as_ref()
        .and_then(|r| r["briefTurns"].as_array())
        .cloned()
        .unwrap_or_default();
    // Only validated contributions stay with the private thread. Diagnostics get a plan fingerprint.
    let plan = step.job.contract.as_ref().map(|plan| {
        json!({
            "name": plan.name,
            "items": plan.active_items(),
            "viewerOverlay": plan.viewer_overlay,
            "visualChange": plan.visual_change,
            "revision": plan.revision,
            "summary": plan.card_description,
        })
    });
    let digest = crate::contract::fingerprint(&json!({
        "plan": plan,
        "draft": result["draftPlan"],
        "decisions": result["decisions"],
        "review": result["review"],
        "question": result["requiresAnswer"],
        "stage": step.job.stage,
    }));
    turns.push(json!({"at":at,"fields":fields,"ru":ru,"digest":digest}));
    result["briefTurns"] = Value::Array(turns);
    step.payload["planDigest"] = json!(digest);
    Ok(step)
}

fn apply(
    job: &CreationJob,
    c: Contribution,
    mut review: Vec<Value>,
    ru: bool,
    tts_ready: bool,
) -> GoofResult<Step> {
    let prior = job.result.as_ref().unwrap_or(&Value::Null);
    let editing = job.contract.is_some();
    let proposing = !c.items.is_empty() || c.edits();
    let fact_change =
        c.input.is_some() || c.effect.is_some() || c.line.is_some() || c.viewer_overlay.is_some();
    if (!c.question.is_empty() && (proposing || !c.reply.is_empty()))
        || (c.condition.is_some() && !proposing)
        || (!c.also.is_empty()
            && (!proposing
                || c.effect.is_none()
                || c.also.len() >= super::contract::MAX_ACTIVE_ITEMS))
        || (editing && !c.items.is_empty())
        || (!editing && c.edits())
    {
        return Err(invalid(
            "contribution",
            "Choose one: clarify, explain a limit, answer, or propose a change to the current plan.",
        ));
    }
    if !c.limit.trim().is_empty() {
        if reviewing(job) && c.alternative.is_empty() {
            review.push(assistant_reply(c.limit.trim(), &[]));
            let mut next = review_result(job.result.clone(), review, "clarify");
            next.insert(
                "requiresAnswer".into(),
                json!(super::service::requires_answer(prior)),
            );
            return finish(
                job.clone(),
                JobStage::AwaitingContract,
                Value::Object(next),
                "contract_clarified",
                json!({"outcome":"limit"}),
            );
        }
        let outcome = if c.alternative.is_empty() {
            "blocked"
        } else {
            "narrow"
        };
        let result = json!({
            "review": review, "decisions": current(job)?, "outcome": outcome,
            "reason": c.limit, "dropped": c.omitted, "buildable": c.alternative,
        });
        return finish(
            job.clone(),
            JobStage::Blocked,
            result,
            "interpreted",
            json!({"outcome":outcome}),
        );
    }
    let mut decisions = current(job)?;
    if let [change] = c.changes.as_slice()
        && let Some(base) = job.contract.as_ref()
        && let Some(old) = base
            .active_items()
            .into_iter()
            .find(|i| i.id == change.id.trim())
        && let Some(example) = old.example.as_ref()
    {
        decisions.inherit(example);
    }
    let missing = decisions.update(&c, &review)?;
    if !c.question.is_empty() {
        let asks_voice = c
            .choices
            .iter()
            .any(|choice| mentions(&choice.label, SYNTHESIS) || mentions(&choice.label, RECORDING));
        if matches!(missing, Some(Missing::Voice)) && !asks_voice && decisions.line.is_some() {
            let (question, choices) = Missing::Voice.ask(ru);
            return ask(job.clone(), review, &decisions, &c, question, &choices);
        }
        return ask(
            job.clone(),
            review,
            &decisions,
            &c,
            c.question.trim(),
            &c.choices,
        );
    }
    if !proposing && !fact_change && !c.reply.trim().is_empty() {
        if editing && prior["pendingChoice"].is_u64() && super::service::requires_answer(prior) {
            return Err(invalid(
                "reply",
                "Apply the selected answer to the plan, including all affected rules. Use question if another decision is needed, or limit if the change is unsupported.",
            ));
        }
        if job.mode == CreationMode::Revise && !reviewing(job) {
            return finish(
                job.clone(),
                JobStage::Answered,
                json!({"outcome":"answer","reply":c.reply,"review":review}),
                "answered",
                json!({"length":c.reply.chars().count()}),
            );
        }
        if !reviewing(job) || super::service::requires_answer(prior) {
            return ask(job.clone(), review, &decisions, &c, c.reply.trim(), &[]);
        }
        review.push(assistant_reply(c.reply.trim(), &[]));
        let mut next = review_result(job.result.clone(), review, "clarify");
        next.insert("requiresAnswer".into(), json!(false));
        return finish(
            job.clone(),
            JobStage::AwaitingContract,
            Value::Object(next),
            "contract_clarified",
            json!({"outcome":"answer"}),
        );
    }
    if !proposing && !fact_change {
        return Err(invalid(
            "contribution",
            "Give a question, a reply, a limit or the requested plan.",
        ));
    }
    let voice = decisions.effect.as_ref().map(|d| &d.value);
    let wants_line = decisions.line.is_some();
    if !editing && !c.items.is_empty() && decisions.input.is_none() && c.input.is_none() {
        return Err(invalid(
            "input",
            "Your proposal is missing its input object. Start with input: {kind, value, quote}. Choose one trigger even for a game or visual effect; list the rest in items. Use question if the trigger is missing.",
        ));
    }
    let missing = missing.or_else(|| {
        if wants_line && !matches!(voice, Some(Effect::Speech(_) | Effect::Clip)) {
            Some(Missing::Voice)
        } else if decisions.input.is_none() && (!editing || c.input.is_some() || c.line.is_some()) {
            Some(Missing::Input)
        } else {
            None
        }
    });
    if let Some(need) = missing {
        let (question, choices) = need.ask(ru);
        return ask(job.clone(), review, &decisions, &c, question, &choices);
    }
    if wants_line
        && !proposing
        && matches!(decisions.input.as_ref().map(|d| &d.value),Some(Input::Chat(s)) if s.is_empty())
    {
        let question = if ru {
            "Какое точное сообщение в чате запускает реплику?"
        } else {
            "Which exact chat message should trigger the line?"
        };
        return ask(job.clone(), review, &decisions, &c, question, &[]);
    }
    plan::ready(job, c, decisions, review, ru, tts_ready)
}
