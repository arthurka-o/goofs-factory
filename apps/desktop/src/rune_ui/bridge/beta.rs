use super::super::model::BetaStep;
use super::{Notice, TwitchError, Worker, all_scopes, now_ms, open_browser};
use crate::integrations::server::BetaError;

#[derive(Clone, Default)]
pub struct Invite(pub String);

impl std::fmt::Debug for Invite {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("[redacted]")
    }
}

pub(super) struct Device {
    code: String,
    next: i64,
    interval: i64,
    expires: i64,
}

impl Worker {
    fn beta_step(&mut self, step: BetaStep, error: Option<&'static str>) -> Vec<Notice> {
        if step == BetaStep::Ready {
            crate::telemetry::connect(&self.state);
        } else {
            crate::telemetry::disconnect();
            self.probe.daily_tokens = None;
        }
        self.probe.beta = step;
        self.probe.beta_error = error;
        if step != BetaStep::Device {
            self.beta_device = None;
            self.probe.twitch_user_code = None;
        }
        Vec::new()
    }

    pub(super) fn beta_connect(&mut self) -> Vec<Notice> {
        if self.probe.beta != BetaStep::Connect {
            return vec![];
        }
        self.beta_step(BetaStep::Browser, None);
        self.twitch_begin("");
        vec![]
    }

    pub(super) fn beta_browser_failed(&mut self) -> Vec<Notice> {
        self.beta_step(
            BetaStep::Connect,
            Some("Browser sign-in failed. Try again or use a code."),
        )
    }

    fn cancel_browser(&mut self) {
        if let Some(super::PendingTwitch::Loopback { authorization, .. }) = self.pending.take() {
            authorization.cancel();
        }
        self.probe.twitch_verification_uri = None;
    }

    pub(super) fn beta_device_login(&mut self) -> Vec<Notice> {
        if !matches!(self.probe.beta, BetaStep::Connect | BetaStep::Browser) {
            return vec![];
        }
        self.cancel_browser();
        let auth = self
            .oauth()
            .ok()
            .and_then(|oauth| oauth.begin_device_code(&all_scopes()).ok());
        let Some(auth) = auth.filter(|a| !a.user_code.is_empty() && !a.device_code.is_empty())
        else {
            return self.beta_step(
                BetaStep::Connect,
                Some("Could not start Twitch sign-in. Try again."),
            );
        };
        let interval = auth.interval.clamp(1, 1800) * 1000;
        self.beta_device = Some(Device {
            code: auth.device_code,
            next: now_ms() + interval,
            interval,
            expires: now_ms() + auth.expires_in.clamp(1, 3600) * 1000,
        });
        self.probe.twitch_user_code = Some(auth.user_code);
        self.beta_step(BetaStep::Device, None)
    }

    pub(super) fn beta_open(&mut self) -> Vec<Notice> {
        if self.beta_device.is_some() && !open_browser("https://www.twitch.tv/activate") {
            self.probe.beta_error = Some("Open twitch.tv/activate in your browser.");
        }
        vec![]
    }

    pub(super) fn beta_tick(&mut self) {
        if self.probe.beta == BetaStep::Checking
            || (self.probe.beta == BetaStep::Ready && !self.state.services().server.has_session())
        {
            self.beta_exchange(Invite::default());
            return;
        }
        let Some(device) = &mut self.beta_device else {
            return;
        };
        if now_ms() >= device.expires {
            self.beta_step(
                BetaStep::Connect,
                Some("The Twitch code expired. Connect again."),
            );
            return;
        }
        if now_ms() < device.next {
            return;
        }
        device.next = now_ms() + device.interval;
        let code = device.code.clone();
        let Ok(oauth) = self.oauth() else {
            self.beta_step(
                BetaStep::Connect,
                Some("Could not start Twitch sign-in. Try again."),
            );
            return;
        };
        match oauth.poll_device_code(&code) {
            Err(TwitchError::Pending) => {}
            Err(TwitchError::Transport(_)) => {
                self.probe.beta_error = Some("Could not reach Twitch. Retrying…");
            }
            Err(_) => {
                self.beta_step(
                    BetaStep::Connect,
                    Some("Twitch did not approve the code. Connect again."),
                );
            }
            Ok(token) => {
                self.beta_token(token);
            }
        }
    }

    pub(super) fn beta_token(&mut self, token: super::TwitchToken) -> Vec<Notice> {
        let identity = self.twitch_identity("");
        self.probe.twitch_error = None;
        self.probe.twitch_verification_uri = None;
        let notices = self.finish_twitch_token(&identity, token);
        if self.probe.twitch_error.is_none()
            && notices.iter().any(|n| n.level == super::Level::Error)
        {
            return self.beta_step(
                BetaStep::Connect,
                Some("Could not save your sign-in on this device."),
            );
        }
        self.beta_exchange(Invite::default())
    }

    pub(super) fn beta_exchange(&mut self, invite: Invite) -> Vec<Notice> {
        let access = match self.state.services().twitch.beta_access() {
            Ok(token) => token,
            Err(TwitchError::NotConnected) => return self.beta_step(BetaStep::Connect, None),
            Err(TwitchError::Rejected(_)) => return self.beta_reconnect(),
            Err(_) => {
                return self.beta_step(BetaStep::Retry, Some("Could not reach Twitch. Try again."));
            }
        };
        let submitted = !invite.0.trim().is_empty();
        match self.state.services().server.exchange_beta(access, invite.0) {
            Ok(()) => {
                if submitted {
                    super::super::changelog::baseline(&self.ctx);
                }
                self.beta_step(BetaStep::Ready, None)
            }
            Err(BetaError::Invite) => self.beta_step(
                BetaStep::Invite,
                submitted
                    .then_some("Code not accepted. Check the code or contact the beta organizer."),
            ),
            Err(BetaError::Unauthorized) => self.beta_reconnect(),
            Err(BetaError::Disabled) => self.beta_step(
                BetaStep::Retry,
                Some("Beta access is currently disabled. Try again later."),
            ),
            Err(BetaError::Storage) => self.beta_step(
                BetaStep::Retry,
                Some("Could not save your sign-in on this device."),
            ),
            Err(BetaError::Unavailable) => self.beta_step(
                BetaStep::Retry,
                Some("Could not verify beta access. Try again."),
            ),
        }
    }

    fn beta_reconnect(&mut self) -> Vec<Notice> {
        self.beta_logout();
        if self.probe.beta == BetaStep::Connect {
            self.probe.beta_error = Some("Your Twitch session is no longer valid. Connect again.");
        }
        vec![]
    }

    pub(super) fn beta_logout(&mut self) -> Vec<Notice> {
        crate::telemetry::disconnect();
        self.cancel_browser();
        if self.state.services().server_logout().is_err() {
            return self.beta_step(
                BetaStep::Retry,
                Some("Could not sign out. Try signing out again."),
            );
        }
        self.probe.twitch_error = None;
        self.beta_step(BetaStep::Connect, None)
    }
}
