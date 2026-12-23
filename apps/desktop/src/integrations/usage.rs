//! Usage accounting: reservations before a call, settlement after it, refunds for the difference.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use thiserror::Error;

use crate::integrations::keychain::{SecretStore, secret_key};
use crate::integrations::support::{
    http_client, is_loopback_url, join_url, now_ms, run_blocking, url_host,
};
use crate::storage::{Storage, UsageRecord};

/// Hosts a vendor usage API may be reached on; our own server is never one of them.
pub const VENDOR_USAGE_HOSTS: [&str; 3] = ["api.openai.com", "api.anthropic.com", "openrouter.ai"];

/// The kind of a ledger entry.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum UsageKind {
    Reserve,
    Settle,
    Refund,
}

impl UsageKind {
    /// The wire name of the kind.
    pub fn as_str(&self) -> &'static str {
        match self {
            UsageKind::Reserve => "reserve",
            UsageKind::Settle => "settle",
            UsageKind::Refund => "refund",
        }
    }

    /// The kind of a wire name.
    pub fn from_wire(value: &str) -> Option<Self> {
        match value {
            "reserve" => Some(UsageKind::Reserve),
            "settle" => Some(UsageKind::Settle),
            "refund" => Some(UsageKind::Refund),
            _ => None,
        }
    }
}

/// One ledger entry.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UsageEntry {
    pub vendor: String,
    pub account: String,
    pub operation: String,
    pub units: f64,
    pub kind: UsageKind,
    pub idempotency_key: String,
}

/// Estimated cost of one call.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct UsageEstimate {
    pub input_units: u64,
    pub output_units: u64,
}

impl UsageEstimate {
    /// An estimate of nothing.
    pub fn zero() -> Self {
        Self {
            input_units: 0,
            output_units: 0,
        }
    }

    /// The units already known before the call.
    pub fn total_units(self) -> f64 {
        self.input_units as f64 + self.output_units as f64
    }

    /// The worst case cost of a call, used for the reservation.
    pub fn worst_case(self, max_output_tokens: u32) -> f64 {
        self.input_units as f64 + max_output_tokens as f64
    }

    /// A local estimate from the text a request sends.
    pub fn from_request(prompt: &str, system: Option<&str>) -> Self {
        let mut input = estimate_tokens(prompt);
        if let Some(system) = system {
            input += estimate_tokens(system);
        }
        Self {
            input_units: input,
            output_units: 0,
        }
    }

    /// A local estimate from the text a vendor returned.
    pub fn from_response(text: &str) -> Self {
        Self {
            input_units: 0,
            output_units: estimate_tokens(text),
        }
    }
}

/// Where a usage number came from.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum UsageSource {
    /// The vendor usage API answered.
    VendorApi,
    /// The vendor response carried usage numbers.
    VendorResponse,
    /// Nothing was reported; the host counted locally.
    LocalEstimate,
}

/// One usage reading with its provenance.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct UsageReport {
    pub estimate: UsageEstimate,
    pub source: UsageSource,
    pub requests: u64,
}

impl UsageReport {
    /// A report of locally counted usage.
    pub fn local(estimate: UsageEstimate, requests: u64) -> Self {
        Self {
            estimate,
            source: UsageSource::LocalEstimate,
            requests,
        }
    }

    /// A report of usage the vendor response carried.
    pub fn reported(estimate: UsageEstimate, requests: u64) -> Self {
        Self {
            estimate,
            source: UsageSource::VendorResponse,
            requests,
        }
    }
}

/// A reservation held for one call.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Reservation {
    pub idempotency_key: String,
    pub vendor: String,
    pub account: String,
    pub operation: String,
    pub reserved_units: f64,
}

/// Failures of the usage ledger.
#[derive(Debug, Error)]
pub enum UsageError {
    #[error("usage budget exceeded")]
    BudgetExceeded,
    #[error("usage ledger error: {0}")]
    Ledger(String),
    #[error("no usage credential is stored: {0}")]
    NotConfigured(String),
    #[error("usage vendor failed: {0}")]
    Vendor(String),
}

/// Local budget and run limits; both are optional and enforced before a call.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct UsageBudget {
    pub max_units: Option<f64>,
    pub max_calls_per_run: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub llm_units: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tts_units: Option<f64>,
}

impl UsageBudget {
    /// The budget of one integration kind, falling back to the shared limit.
    pub fn max_units_for(&self, kind: &str) -> Option<f64> {
        match kind {
            "llm" => self.llm_units.or(self.max_units),
            "tts" => self.tts_units.or(self.max_units),
            _ => self.max_units,
        }
    }
}

impl Default for UsageBudget {
    fn default() -> Self {
        Self {
            max_units: None,
            max_calls_per_run: 512,
            llm_units: None,
            tts_units: None,
        }
    }
}

/// The state of one run as the UI shows it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct UsageSnapshot {
    pub calls_this_run: u32,
    pub max_calls_per_run: u32,
    pub reserved_units: f64,
    pub settled_units: f64,
    pub budget_units: Option<f64>,
}

impl UsageSnapshot {
    /// Units left before the budget stops the run.
    pub fn remaining_units(&self) -> Option<f64> {
        self.budget_units
            .map(|budget| (budget - self.settled_units - self.reserved_units).max(0.0))
    }
}

/// Where ledger entries are written.
pub trait UsageSink: Send + Sync {
    /// Appends one entry.
    fn record(&self, entry: &UsageEntry) -> Result<(), UsageError>;
    /// The settled total of one vendor account.
    fn settled(&self, vendor: &str, account: &str) -> Result<f64, UsageError>;
}

/// A sink that keeps entries in memory.
#[derive(Debug, Default)]
pub struct MemoryUsageSink {
    entries: Mutex<Vec<UsageEntry>>,
}

impl MemoryUsageSink {
    /// Creates an empty sink.
    pub fn new() -> Self {
        Self::default()
    }

    /// A copy of every recorded entry.
    pub fn entries(&self) -> Vec<UsageEntry> {
        self.lock().clone()
    }

    fn lock(&self) -> MutexGuard<'_, Vec<UsageEntry>> {
        self.entries
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

impl UsageSink for MemoryUsageSink {
    fn record(&self, entry: &UsageEntry) -> Result<(), UsageError> {
        self.lock().push(entry.clone());
        Ok(())
    }

    fn settled(&self, vendor: &str, account: &str) -> Result<f64, UsageError> {
        Ok(self
            .lock()
            .iter()
            .filter(|entry| {
                entry.vendor == vendor
                    && entry.account == account
                    && entry.kind == UsageKind::Settle
            })
            .map(|entry| entry.units)
            .sum())
    }
}

/// A sink that appends JSON lines to a file inside the profile.
#[derive(Debug)]
pub struct FileUsageSink {
    path: PathBuf,
    entries: Mutex<Vec<UsageEntry>>,
}

impl FileUsageSink {
    /// Opens the ledger file and loads the entries already in it.
    pub fn open(path: PathBuf) -> Self {
        let entries = std::fs::read_to_string(&path)
            .ok()
            .map(|raw| {
                raw.lines()
                    .filter_map(|line| serde_json::from_str::<UsageEntry>(line).ok())
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();
        Self {
            path,
            entries: Mutex::new(entries),
        }
    }

    /// Path of the ledger file.
    pub fn path(&self) -> &Path {
        &self.path
    }

    fn lock(&self) -> MutexGuard<'_, Vec<UsageEntry>> {
        self.entries
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

impl UsageSink for FileUsageSink {
    fn record(&self, entry: &UsageEntry) -> Result<(), UsageError> {
        let mut entries = self.lock();
        entries.push(entry.clone());
        let line = serde_json::to_string(entry).map_err(|error| {
            UsageError::Ledger(format!("encoding a usage entry failed: {error}"))
        })?;
        if let Some(parent) = self.path.parent() {
            std::fs::create_dir_all(parent).map_err(|error| {
                UsageError::Ledger(format!("creating the usage dir failed: {error}"))
            })?;
        }
        use std::io::Write;
        let mut file = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&self.path)
            .map_err(|error| {
                UsageError::Ledger(format!("opening the usage ledger failed: {error}"))
            })?;
        writeln!(file, "{line}").map_err(|error| {
            UsageError::Ledger(format!("writing the usage ledger failed: {error}"))
        })
    }

    fn settled(&self, vendor: &str, account: &str) -> Result<f64, UsageError> {
        Ok(self
            .lock()
            .iter()
            .filter(|entry| {
                entry.vendor == vendor
                    && entry.account == account
                    && entry.kind == UsageKind::Settle
            })
            .map(|entry| entry.units)
            .sum())
    }
}

/// A sink backed by the local database table `usage_local`.
#[derive(Debug, Clone)]
pub struct StorageUsageSink {
    storage: Arc<Storage>,
}

impl StorageUsageSink {
    /// Wraps the opened database.
    pub fn new(storage: Arc<Storage>) -> Self {
        Self { storage }
    }
}

impl UsageSink for StorageUsageSink {
    fn record(&self, entry: &UsageEntry) -> Result<(), UsageError> {
        self.storage
            .record_usage(&UsageRecord {
                id: uuid::Uuid::new_v4().to_string(),
                vendor: entry.vendor.clone(),
                account: entry.account.clone(),
                operation: entry.operation.clone(),
                units: entry.units,
                kind: entry.kind.as_str().to_string(),
                idempotency_key: entry.idempotency_key.clone(),
                created_at: now_ms(),
            })
            .map_err(|error| UsageError::Ledger(format!("recording usage failed: {error}")))
    }

    fn settled(&self, vendor: &str, account: &str) -> Result<f64, UsageError> {
        self.storage
            .settled_usage(vendor, account)
            .map_err(|error| UsageError::Ledger(format!("reading usage failed: {error}")))
    }
}

/// Accounting for one vendor.
pub trait UsageAdapter: Send + Sync {
    /// The settled total of one vendor account in the durable ledger.
    fn settled(&self, _vendor: &str, _account: &str) -> Result<f64, UsageError> {
        Ok(0.0)
    }
    /// Reserves the worst case before the call.
    fn reserve(
        &self,
        vendor: &str,
        account: &str,
        operation: &str,
        worst_case_units: f64,
        idempotency_key: &str,
    ) -> Result<Reservation, UsageError>;
    /// Settles the reserved amount with the reported usage.
    fn settle(&self, reservation: &Reservation, actual_units: f64) -> Result<(), UsageError>;
    /// Refunds the difference between the reservation and the actual usage.
    fn refund(&self, reservation: &Reservation, actual_units: f64) -> Result<(), UsageError>;
}

/// Local counting fallback for vendors without a usage API.
#[derive(Debug, Default)]
pub struct LocalUsageCounter {
    entries: Mutex<Vec<UsageEntry>>,
}

impl LocalUsageCounter {
    /// Creates an empty counter.
    pub fn new() -> Self {
        Self::default()
    }

    /// The settled total of one account.
    pub fn settled(&self, vendor: &str, account: &str) -> f64 {
        let entries = self.lock();
        entries
            .iter()
            .filter(|entry| entry.vendor == vendor && entry.account == account)
            .filter(|entry| entry.kind == UsageKind::Settle)
            .map(|entry| entry.units)
            .sum()
    }

    /// A copy of every entry.
    pub fn entries(&self) -> Vec<UsageEntry> {
        self.lock().clone()
    }

    fn lock(&self) -> MutexGuard<'_, Vec<UsageEntry>> {
        self.entries
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn push(&self, entry: UsageEntry) {
        self.lock().push(entry);
    }
}

impl UsageAdapter for LocalUsageCounter {
    fn settled(&self, vendor: &str, account: &str) -> Result<f64, UsageError> {
        Ok(LocalUsageCounter::settled(self, vendor, account))
    }

    fn reserve(
        &self,
        vendor: &str,
        account: &str,
        operation: &str,
        worst_case_units: f64,
        idempotency_key: &str,
    ) -> Result<Reservation, UsageError> {
        self.push(UsageEntry {
            vendor: vendor.to_string(),
            account: account.to_string(),
            operation: operation.to_string(),
            units: worst_case_units,
            kind: UsageKind::Reserve,
            idempotency_key: idempotency_key.to_string(),
        });
        Ok(Reservation {
            idempotency_key: idempotency_key.to_string(),
            vendor: vendor.to_string(),
            account: account.to_string(),
            operation: operation.to_string(),
            reserved_units: worst_case_units,
        })
    }

    fn settle(&self, reservation: &Reservation, actual_units: f64) -> Result<(), UsageError> {
        self.push(UsageEntry {
            vendor: reservation.vendor.clone(),
            account: reservation.account.clone(),
            operation: reservation.operation.clone(),
            units: actual_units,
            kind: UsageKind::Settle,
            idempotency_key: reservation.idempotency_key.clone(),
        });
        Ok(())
    }

    fn refund(&self, reservation: &Reservation, actual_units: f64) -> Result<(), UsageError> {
        self.push(UsageEntry {
            vendor: reservation.vendor.clone(),
            account: reservation.account.clone(),
            operation: reservation.operation.clone(),
            units: (reservation.reserved_units - actual_units).max(0.0),
            kind: UsageKind::Refund,
            idempotency_key: reservation.idempotency_key.clone(),
        });
        Ok(())
    }
}

/// A counter that writes every entry through a sink, so the totals survive a restart.
pub struct PersistedUsageCounter {
    sink: Arc<dyn UsageSink>,
}

impl std::fmt::Debug for PersistedUsageCounter {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("PersistedUsageCounter").finish()
    }
}

impl PersistedUsageCounter {
    /// Wraps a sink.
    pub fn new(sink: Arc<dyn UsageSink>) -> Self {
        Self { sink }
    }

    /// The settled total of one account.
    pub fn settled(&self, vendor: &str, account: &str) -> Result<f64, UsageError> {
        self.sink.settled(vendor, account)
    }
}

impl UsageAdapter for PersistedUsageCounter {
    fn settled(&self, vendor: &str, account: &str) -> Result<f64, UsageError> {
        self.sink.settled(vendor, account)
    }

    fn reserve(
        &self,
        vendor: &str,
        account: &str,
        operation: &str,
        worst_case_units: f64,
        idempotency_key: &str,
    ) -> Result<Reservation, UsageError> {
        self.sink.record(&UsageEntry {
            vendor: vendor.to_string(),
            account: account.to_string(),
            operation: operation.to_string(),
            units: worst_case_units,
            kind: UsageKind::Reserve,
            idempotency_key: idempotency_key.to_string(),
        })?;
        Ok(Reservation {
            idempotency_key: idempotency_key.to_string(),
            vendor: vendor.to_string(),
            account: account.to_string(),
            operation: operation.to_string(),
            reserved_units: worst_case_units,
        })
    }

    fn settle(&self, reservation: &Reservation, actual_units: f64) -> Result<(), UsageError> {
        self.sink.record(&UsageEntry {
            vendor: reservation.vendor.clone(),
            account: reservation.account.clone(),
            operation: reservation.operation.clone(),
            units: actual_units,
            kind: UsageKind::Settle,
            idempotency_key: reservation.idempotency_key.clone(),
        })
    }

    fn refund(&self, reservation: &Reservation, actual_units: f64) -> Result<(), UsageError> {
        self.sink.record(&UsageEntry {
            vendor: reservation.vendor.clone(),
            account: reservation.account.clone(),
            operation: reservation.operation.clone(),
            units: (reservation.reserved_units - actual_units).max(0.0),
            kind: UsageKind::Refund,
            idempotency_key: reservation.idempotency_key.clone(),
        })
    }
}

/// A deterministic adapter for test mode; it never touches a file or a network.
#[derive(Debug, Default)]
pub struct FakeUsageAdapter {
    entries: Mutex<Vec<UsageEntry>>,
}

impl FakeUsageAdapter {
    /// Creates an empty adapter.
    pub fn new() -> Self {
        Self::default()
    }

    /// A copy of every entry.
    pub fn entries(&self) -> Vec<UsageEntry> {
        self.entries
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone()
    }
}

impl UsageAdapter for FakeUsageAdapter {
    fn settled(&self, vendor: &str, account: &str) -> Result<f64, UsageError> {
        Ok(self
            .entries
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .iter()
            .filter(|entry| {
                entry.vendor == vendor
                    && entry.account == account
                    && entry.kind == UsageKind::Settle
            })
            .map(|entry| entry.units)
            .sum())
    }

    fn reserve(
        &self,
        vendor: &str,
        account: &str,
        operation: &str,
        worst_case_units: f64,
        idempotency_key: &str,
    ) -> Result<Reservation, UsageError> {
        let reservation = Reservation {
            idempotency_key: idempotency_key.to_string(),
            vendor: vendor.to_string(),
            account: account.to_string(),
            operation: operation.to_string(),
            reserved_units: worst_case_units,
        };
        self.entries
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .push(UsageEntry {
                vendor: reservation.vendor.clone(),
                account: reservation.account.clone(),
                operation: reservation.operation.clone(),
                units: worst_case_units,
                kind: UsageKind::Reserve,
                idempotency_key: reservation.idempotency_key.clone(),
            });
        Ok(reservation)
    }

    fn settle(&self, reservation: &Reservation, actual_units: f64) -> Result<(), UsageError> {
        self.entries
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .push(UsageEntry {
                vendor: reservation.vendor.clone(),
                account: reservation.account.clone(),
                operation: reservation.operation.clone(),
                units: actual_units,
                kind: UsageKind::Settle,
                idempotency_key: reservation.idempotency_key.clone(),
            });
        Ok(())
    }

    fn refund(&self, reservation: &Reservation, actual_units: f64) -> Result<(), UsageError> {
        self.entries
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .push(UsageEntry {
                vendor: reservation.vendor.clone(),
                account: reservation.account.clone(),
                operation: reservation.operation.clone(),
                units: (reservation.reserved_units - actual_units).max(0.0),
                kind: UsageKind::Refund,
                idempotency_key: reservation.idempotency_key.clone(),
            });
        Ok(())
    }
}

#[derive(Debug, Default)]
struct LedgerState {
    calls: u32,
    reserved_units: f64,
    settled_units: f64,
}

/// The accounting facade the integrations call: budget, run limits and the adapter behind them.
#[derive(Clone)]
pub struct UsageLedger {
    adapter: Arc<dyn UsageAdapter>,
    budget: Arc<Mutex<UsageBudget>>,
    state: Arc<Mutex<LedgerState>>,
}

impl std::fmt::Debug for UsageLedger {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("UsageLedger")
            .field("budget", &self.budget())
            .field("state", &self.snapshot())
            .finish()
    }
}

impl UsageLedger {
    /// Builds a ledger over one adapter.
    pub fn new(adapter: Arc<dyn UsageAdapter>, budget: UsageBudget) -> Self {
        Self {
            adapter,
            budget: Arc::new(Mutex::new(budget)),
            state: Arc::new(Mutex::new(LedgerState::default())),
        }
    }

    /// A ledger that counts locally in memory.
    pub fn local() -> Self {
        Self::new(Arc::new(LocalUsageCounter::new()), UsageBudget::default())
    }

    /// The configured budget.
    pub fn budget(&self) -> UsageBudget {
        *self
            .budget
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Replaces the configured budget after the settings change.
    pub fn set_budget(&self, budget: UsageBudget) {
        *self
            .budget
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = budget;
    }

    /// The settled total of one vendor account, persisted across runs.
    pub fn settled_total(&self, vendor: &str, account: &str) -> Result<f64, UsageError> {
        self.adapter.settled(vendor, account)
    }

    /// Starts a new run; the call counter goes back to zero.
    pub fn begin_run(&self) {
        let mut state = self.lock();
        state.calls = 0;
        state.reserved_units = 0.0;
    }

    /// Reserves the worst case of one call and counts it against the run.
    pub fn reserve(
        &self,
        vendor: &str,
        account: &str,
        operation: &str,
        estimate: UsageEstimate,
        max_output_units: u32,
        idempotency_key: &str,
    ) -> Result<Reservation, UsageError> {
        let worst_case = estimate.worst_case(max_output_units);
        let budget = self.budget();
        {
            let mut state = self.lock();
            if state.calls >= budget.max_calls_per_run {
                return Err(UsageError::BudgetExceeded);
            }
            if let Some(limit) = budget.max_units
                && state.settled_units + state.reserved_units + worst_case > limit
            {
                return Err(UsageError::BudgetExceeded);
            }
            state.calls += 1;
            state.reserved_units += worst_case;
        }
        let reservation =
            self.adapter
                .reserve(vendor, account, operation, worst_case, idempotency_key)?;
        Ok(reservation)
    }

    /// Settles the reported usage of a reserved call.
    pub fn settle(&self, reservation: &Reservation, actual_units: f64) -> Result<(), UsageError> {
        self.adapter.settle(reservation, actual_units)?;
        let mut state = self.lock();
        state.reserved_units = (state.reserved_units - reservation.reserved_units).max(0.0);
        state.settled_units += actual_units.max(0.0);
        Ok(())
    }

    /// Refunds the difference between the reservation and the reported usage.
    pub fn refund(&self, reservation: &Reservation, actual_units: f64) -> Result<(), UsageError> {
        self.adapter.refund(reservation, actual_units)
    }

    /// Settles a call and refunds what it did not use.
    pub fn settle_and_refund(
        &self,
        reservation: &Reservation,
        actual_units: f64,
    ) -> Result<(), UsageError> {
        self.settle(reservation, actual_units)?;
        self.refund(reservation, actual_units)
    }

    /// Gives a whole reservation back after a failed call.
    pub fn release(&self, reservation: &Reservation) -> Result<(), UsageError> {
        self.settle(reservation, 0.0)?;
        self.refund(reservation, 0.0)
    }

    /// Calls counted in the current run.
    pub fn calls_this_run(&self) -> u32 {
        self.lock().calls
    }

    /// The state of the current run.
    pub fn snapshot(&self) -> UsageSnapshot {
        let state = self.lock();
        let budget = self.budget();
        UsageSnapshot {
            calls_this_run: state.calls,
            max_calls_per_run: budget.max_calls_per_run,
            reserved_units: state.reserved_units,
            settled_units: state.settled_units,
            budget_units: budget.max_units,
        }
    }

    fn lock(&self) -> MutexGuard<'_, LedgerState> {
        self.state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

/// The window a vendor usage query covers.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct UsageWindow {
    pub start_ms: i64,
    pub end_ms: i64,
}

impl UsageWindow {
    /// The last `hours` hours.
    pub fn last_hours(hours: i64) -> Self {
        let end = now_ms();
        Self {
            start_ms: end - hours.max(1) * 3_600_000,
            end_ms: end,
        }
    }
}

/// Usage a vendor usage API reported.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct VendorUsageReport {
    pub vendor: String,
    pub account: String,
    pub input_units: u64,
    pub output_units: u64,
    pub requests: u64,
    pub source: UsageSource,
}

impl VendorUsageReport {
    /// Every unit of the report.
    pub fn total_units(&self) -> f64 {
        self.input_units as f64 + self.output_units as f64
    }
}

/// Which stored credential a vendor usage call uses.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum UsageCredential {
    /// The BYOK key the user already stored for calls.
    LocalKey,
    /// An optional admin or usage credential the user stored separately.
    AdminKey,
}

impl UsageCredential {
    /// The secret store key of the credential.
    pub fn secret_key(&self, vendor: &str, account: &str) -> String {
        match self {
            UsageCredential::LocalKey => {
                secret_key("goofs/byok", &format!("{vendor}/{account}"), "key")
            }
            UsageCredential::AdminKey => {
                secret_key("goofs/usage", &format!("{vendor}/{account}"), "admin")
            }
        }
    }
}

/// Reads usage from a vendor usage API.
pub trait VendorUsageClient: Send + Sync {
    /// The vendor this client reads.
    fn vendor(&self) -> &str;
    /// Reads one window.
    fn fetch_usage(&self, window: UsageWindow) -> Result<VendorUsageReport, UsageError>;
}

/// The request shape of a vendor usage API.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UsageApiStyle {
    OpenAi,
    Anthropic,
    OpenRouter,
}

/// A vendor usage client over HTTP; it only ever talks to the vendor or a loopback fake.
pub struct HttpVendorUsageClient {
    vendor: String,
    account: String,
    base_url: String,
    path: String,
    style: UsageApiStyle,
    credential: UsageCredential,
    secrets: Arc<dyn SecretStore>,
    http: reqwest::Client,
    allow_loopback: bool,
}

impl std::fmt::Debug for HttpVendorUsageClient {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("HttpVendorUsageClient")
            .field("vendor", &self.vendor)
            .field("account", &self.account)
            .field("base_url", &self.base_url)
            .field("style", &self.style)
            .field("credential", &self.credential)
            .finish()
    }
}

impl HttpVendorUsageClient {
    /// Builds a client for one vendor usage API.
    pub fn new(
        vendor: impl Into<String>,
        account: impl Into<String>,
        base_url: impl Into<String>,
        path: impl Into<String>,
        style: UsageApiStyle,
        credential: UsageCredential,
        secrets: Arc<dyn SecretStore>,
    ) -> Result<Self, UsageError> {
        let http = http_client(Duration::from_secs(20)).map_err(UsageError::Vendor)?;
        Ok(Self {
            vendor: vendor.into(),
            account: account.into(),
            base_url: base_url.into(),
            path: path.into(),
            style,
            credential,
            secrets,
            http,
            allow_loopback: false,
        })
    }

    /// The OpenAI organization usage API.
    pub fn openai(
        account: impl Into<String>,
        base_url: impl Into<String>,
        credential: UsageCredential,
        secrets: Arc<dyn SecretStore>,
    ) -> Result<Self, UsageError> {
        Self::new(
            "openai",
            account,
            base_url,
            "v1/organization/usage/completions",
            UsageApiStyle::OpenAi,
            credential,
            secrets,
        )
    }

    /// The Anthropic organization usage report.
    pub fn anthropic(
        account: impl Into<String>,
        base_url: impl Into<String>,
        credential: UsageCredential,
        secrets: Arc<dyn SecretStore>,
    ) -> Result<Self, UsageError> {
        Self::new(
            "anthropic",
            account,
            base_url,
            "v1/organizations/usage_report/messages",
            UsageApiStyle::Anthropic,
            credential,
            secrets,
        )
    }

    /// The OpenRouter usage endpoint.
    pub fn openrouter(
        account: impl Into<String>,
        base_url: impl Into<String>,
        credential: UsageCredential,
        secrets: Arc<dyn SecretStore>,
    ) -> Result<Self, UsageError> {
        Self::new(
            "openrouter",
            account,
            base_url,
            "api/v1/usage",
            UsageApiStyle::OpenRouter,
            credential,
            secrets,
        )
    }

    /// Allows a loopback base URL; only a test mode build passes this.
    pub fn allow_loopback(mut self, allow: bool) -> Self {
        self.allow_loopback = allow;
        self
    }

    fn check_base_url(&self) -> Result<(), UsageError> {
        let host = url_host(&self.base_url)
            .ok_or_else(|| UsageError::Vendor("the usage base url is not a url".to_string()))?;
        if VENDOR_USAGE_HOSTS.contains(&host.as_str()) {
            return Ok(());
        }
        if self.allow_loopback && is_loopback_url(&self.base_url) {
            return Ok(());
        }
        Err(UsageError::Vendor(format!(
            "usage host {host} is not an allowed vendor"
        )))
    }

    fn request_url(&self, window: UsageWindow) -> String {
        let base = join_url(&self.base_url, &self.path);
        let start = window.start_ms / 1000;
        let end = window.end_ms / 1000;
        match self.style {
            UsageApiStyle::OpenAi => {
                format!("{base}?start_time={start}&end_time={end}&bucket_width=1d")
            }
            UsageApiStyle::Anthropic => {
                format!("{base}?starting_at={start}&ending_at={end}&limit=31")
            }
            UsageApiStyle::OpenRouter => base,
        }
    }
}

impl VendorUsageClient for HttpVendorUsageClient {
    fn vendor(&self) -> &str {
        &self.vendor
    }

    fn fetch_usage(&self, window: UsageWindow) -> Result<VendorUsageReport, UsageError> {
        self.check_base_url()?;
        let key = self
            .secrets
            .get(&self.credential.secret_key(&self.vendor, &self.account))
            .map_err(|error| UsageError::NotConfigured(error.to_string()))?
            .ok_or_else(|| {
                UsageError::NotConfigured(format!(
                    "no {} usage credential is stored for {}",
                    self.vendor, self.account
                ))
            })?;
        let url = self.request_url(window);
        let client = self.http.clone();
        let style = self.style;
        let vendor = self.vendor.clone();
        let account = self.account.clone();
        run_blocking(async move {
            let mut request = client.get(&url);
            request = match style {
                UsageApiStyle::Anthropic => request
                    .header("x-api-key", key.as_str())
                    .header("anthropic-version", "2023-06-01"),
                _ => request.bearer_auth(key.as_str()),
            };
            let response = request
                .send()
                .await
                .map_err(|error| UsageError::Vendor(format!("usage request failed: {error}")))?;
            let status = response.status();
            if !status.is_success() {
                return Err(UsageError::Vendor(format!(
                    "usage api returned status {}",
                    status.as_u16()
                )));
            }
            let body: serde_json::Value = response.json().await.map_err(|error| {
                UsageError::Vendor(format!("usage response is not json: {error}"))
            })?;
            Ok(parse_usage(&body, style, &vendor, &account))
        })
        .map_err(UsageError::Vendor)?
    }
}

/// Reads the units of one vendor usage response.
pub fn parse_usage(
    body: &serde_json::Value,
    style: UsageApiStyle,
    vendor: &str,
    account: &str,
) -> VendorUsageReport {
    let mut input = 0u64;
    let mut output = 0u64;
    let mut requests = 0u64;
    match style {
        UsageApiStyle::OpenAi => {
            for bucket in body
                .get("data")
                .and_then(|data| data.as_array())
                .into_iter()
                .flatten()
            {
                for result in bucket
                    .get("results")
                    .and_then(|results| results.as_array())
                    .into_iter()
                    .flatten()
                {
                    input += result
                        .get("input_tokens")
                        .and_then(|v| v.as_u64())
                        .unwrap_or(0);
                    output += result
                        .get("output_tokens")
                        .and_then(|v| v.as_u64())
                        .unwrap_or(0);
                    requests += result
                        .get("num_model_requests")
                        .and_then(|v| v.as_u64())
                        .unwrap_or(0);
                }
            }
        }
        UsageApiStyle::Anthropic => {
            for row in body
                .get("data")
                .and_then(|data| data.as_array())
                .into_iter()
                .flatten()
            {
                input += row
                    .get("input_tokens")
                    .and_then(|v| v.as_u64())
                    .unwrap_or(0);
                output += row
                    .get("output_tokens")
                    .and_then(|v| v.as_u64())
                    .unwrap_or(0);
                requests += row
                    .get("request_count")
                    .and_then(|v| v.as_u64())
                    .unwrap_or(0);
            }
        }
        UsageApiStyle::OpenRouter => {
            let data = body.get("data").cloned().unwrap_or(serde_json::Value::Null);
            output += data
                .get("total_usage")
                .and_then(|v| v.as_f64())
                .unwrap_or(0.0) as u64;
            requests += data.get("requests").and_then(|v| v.as_u64()).unwrap_or(0);
        }
    }
    VendorUsageReport {
        vendor: vendor.to_string(),
        account: account.to_string(),
        input_units: input,
        output_units: output,
        requests,
        source: UsageSource::VendorApi,
    }
}

/// A deterministic vendor usage client for test mode.
#[derive(Debug, Clone)]
pub struct FakeVendorUsageClient {
    vendor: String,
    account: String,
    units_per_hour: u64,
}

impl FakeVendorUsageClient {
    /// Creates a client that reports `units_per_hour` units for every hour of the window.
    pub fn new(vendor: impl Into<String>, account: impl Into<String>, units_per_hour: u64) -> Self {
        Self {
            vendor: vendor.into(),
            account: account.into(),
            units_per_hour,
        }
    }
}

impl VendorUsageClient for FakeVendorUsageClient {
    fn vendor(&self) -> &str {
        &self.vendor
    }

    fn fetch_usage(&self, window: UsageWindow) -> Result<VendorUsageReport, UsageError> {
        let hours = ((window.end_ms - window.start_ms).max(0) / 3_600_000) as u64;
        let total = self.units_per_hour * hours.max(1);
        Ok(VendorUsageReport {
            vendor: self.vendor.clone(),
            account: self.account.clone(),
            input_units: total / 2,
            output_units: total - total / 2,
            requests: hours.max(1),
            source: UsageSource::VendorApi,
        })
    }
}

/// Reads vendor usage and falls back to the local count when the vendor cannot answer.
pub struct VendorUsageReader {
    client: Arc<dyn VendorUsageClient>,
    local: Arc<dyn UsageSink>,
}

impl std::fmt::Debug for VendorUsageReader {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("VendorUsageReader")
            .field("vendor", &self.client.vendor())
            .finish()
    }
}

impl VendorUsageReader {
    /// Builds a reader over one vendor client and the local ledger.
    pub fn new(client: Arc<dyn VendorUsageClient>, local: Arc<dyn UsageSink>) -> Self {
        Self { client, local }
    }

    /// The vendor usage of a window, or the local count when the vendor API is unavailable.
    pub fn report(&self, vendor: &str, account: &str, window: UsageWindow) -> VendorUsageReport {
        match self.client.fetch_usage(window) {
            Ok(report) => report,
            Err(error) => {
                tracing::warn!(vendor, account, %error, "vendor usage api unavailable; using the local count");
                let settled = self.local.settled(vendor, account).unwrap_or(0.0);
                VendorUsageReport {
                    vendor: vendor.to_string(),
                    account: account.to_string(),
                    input_units: 0,
                    output_units: settled.max(0.0) as u64,
                    requests: 0,
                    source: UsageSource::LocalEstimate,
                }
            }
        }
    }
}

/// Counts the characters of a text; TTS vendors meter characters.
pub fn count_chars(text: &str) -> u64 {
    text.chars().count() as u64
}

/// A local token estimate; four characters make one token, never fewer than one for a text.
pub fn estimate_tokens(text: &str) -> u64 {
    let chars = count_chars(text);
    if chars == 0 {
        return 0;
    }
    chars.div_ceil(4).max(1)
}
