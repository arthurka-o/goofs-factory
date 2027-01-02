use super::*;
use crate::creation::example::live_notification;
use crate::goofs::panel::bindings::resolve_event;
use crate::runner::{Scenario, ScenarioRunner, ScenarioStep};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Probe {
    goof_id: String,
    seed: u32,
    #[serde(default)]
    setup: BTreeMap<String, Value>,
    #[serde(default)]
    resolve_buttons: bool,
    #[serde(default)]
    live_workers: bool,
    #[serde(default)]
    clock_origin_ms: u64,
    steps: Vec<Step>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Step {
    at_ms: u32,
    event: Option<Value>,
}

// Scenario files can inject timers and arbitrary notifications that the Live host cannot send.
fn prepare_event(event: &mut HostEvent, defs: &Value, grants: &GrantSet) -> Result<(), String> {
    match event {
        HostEvent::Chat {
            badges,
            is_mod,
            is_subscriber,
            ..
        } => {
            (*is_mod, *is_subscriber) = chat_roles(badges);
            Ok(())
        }
        HostEvent::Control { id, value } => {
            validate_runtime_update(defs, id, value).map_err(|e| e.message.to_string())
        }
        HostEvent::Twitch { kind, payload } if can_receive_twitch_activity(grants) => {
            crate::creation::acceptance::check_activity(kind, payload)
        }
        HostEvent::Custom { name, .. }
            if name.starts_with("obs.")
                && live_notification(name)
                && grants.covers("obs.state.read", "obs") =>
        {
            Ok(())
        }
        _ => Err("This goof cannot receive the event in Live.".into()),
    }
}

impl InstanceManager {
    pub(crate) fn probe(&self, params: Value) -> GoofResult<Value> {
        let input: Probe = serde_json::from_value(params)
            .map_err(|_| GoofError::new("invalid_request", "Expected a seeded probe."))?;
        if input.clock_origin_ms > 253_402_300_799_999 {
            return Err(GoofError::new(
                "invalid_request",
                "Choose a clock origin in 1970–9999.",
            ));
        }
        let origin = input.clock_origin_ms as i64;
        if !(1..=128).contains(&input.steps.len())
            || input.steps.windows(2).any(|p| p[0].at_ms > p[1].at_ms)
        {
            return Err(GoofError::new(
                "invalid_request",
                "Provide 1 to 128 steps in clock order.",
            ));
        }
        let scenario = Scenario {
            id: "probe".into(),
            description: None,
            seed: Some(input.seed.into()),
            steps: input
                .steps
                .into_iter()
                .map(|s| ScenarioStep {
                    at_ms: Some(origin + i64::from(s.at_ms)),
                    event: s.event,
                    expect: vec![],
                    expect_speech: None,
                })
                .collect(),
        };
        let record = self.goofs.record(&input.goof_id)?;
        let (build, grants) = self.studio_build(&record)?;
        let defs = &build.defs;
        let mut setup = self.load_setup(&record.id)?;
        if setup.tree != record.tree_sha256 {
            return Err(GoofError::new("tree_changed", "Reload the goof."));
        }
        for (id, value) in input.setup {
            self.assign(&mut setup, &id, value)?;
        }
        let defaults = setup.simulation_controls()?;
        let mut config =
            RunnerConfig::for_test("bench", &record.id, &record.tree_sha256, input.seed.into());
        config.clock_seed = input.clock_origin_ms;
        if input.live_workers {
            config.concurrency = LIVE_WORKERS;
        }
        let workers = config.concurrency;
        let runner = ScenarioRunner::configured(config, defs, defaults).with_grants(grants.clone());
        let mut steps = vec![];
        let run = runner.run_traced(
            &build.logic,
            &scenario,
            |runner, mut event| {
                prepare_event(&mut event, defs, &grants)?;
                if input.resolve_buttons {
                    resolve_event(build.probe_panel.as_ref(), defs, || runner.state(), event)
                } else {
                    Ok(event)
                }
            },
            |_, step, state, host| {
                steps.push(json!({
                    "atMs":step.at_ms - origin, "input":step.input, "state":state, "controls":host.controls(),
                    "lastWakeup":step.last_wakeup.map(|at| at - origin), "triggerOff":step.trigger_off,
                    "callStart":step.calls.start, "afterClock":step.after_clock, "callEnd":step.calls.end,
                }));
            },
        );
        Ok(json!({
            "treeSha256":record.tree_sha256, "seed":run.seed, "workerDefault":workers, "clockOriginMs":origin,
            "steps":steps, "calls":run.calls,
            "ok":run.ok && run.errors.is_empty() && steps.len() == scenario.steps.len(),
            "failures":run.failures, "errors":run.errors,
        }))
    }
}
