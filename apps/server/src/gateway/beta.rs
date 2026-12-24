use super::{
    ApiError, AppState, Config, GatewayInput, GatewayRequest, GatewayUsage, LedgerMeta,
    Reservation, ReserveOutcome, insert_entry, llm_body, new_id,
};

// Go Flash: $100/month, $0.15/$0.60 per million tokens. Always budget the 2x peak rate.
pub(crate) const RELEASE_NOTES: &str = "service:release-notes";
const USER_LIMIT: i64 = 100_000_000;
const SHARED_LIMIT: i64 = 3 * USER_LIMIT;
const INPUT_PRICE: i64 = 30;
const OUTPUT_PRICE: i64 = 120;

pub(crate) fn account(id: &str) -> bool {
    id == RELEASE_NOTES
        || id
            .strip_prefix("twitch:")
            .is_some_and(|s| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit()))
}

pub(super) fn monthly_limit(id: &str) -> i64 {
    if id == RELEASE_NOTES {
        20_000_000
    } else {
        USER_LIMIT
    }
}

pub(super) fn release_request(request: &GatewayRequest) -> bool {
    use goofs_protocol::GatewayMessageRole::{System, User};

    let GatewayInput::LlmComplete {
        messages,
        tools: None,
    } = &request.input
    else {
        return false;
    };
    matches!(request.max_tokens, Some(1..=4096))
        && matches!(messages.as_slice(), [system, user] if system.role == System && user.role == User)
        && messages.iter().all(|m| {
            m.tool_calls.is_none() && m.tool_call_id.is_none() && !m.content.trim().is_empty()
        })
}

const DAY_MS: i64 = 86_400_000;

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DailyTokens {
    used: i64,
    limit: i64,
    shared_used: i64,
    shared_limit: i64,
    resets_at_ms: i64,
}

pub(crate) async fn daily_tokens(
    client: &impl tokio_postgres::GenericClient,
    id: &str,
    now: i64,
) -> Result<DailyTokens, ApiError> {
    let start = now - now.rem_euclid(DAY_MS);
    let end = start + DAY_MS;
    // A settlement replaces its reservation on the UTC day the call started, even across midnight.
    let row = client
        .query_one(
            "WITH charges AS (
            SELECT r.account_id, coalesce(s.units, r.units) AS tokens
            FROM usage_ledger r LEFT JOIN usage_ledger s
              ON s.reservation_id = r.reservation_id AND s.kind = 'settle'
            WHERE r.kind = 'reserve' AND r.operation = 'llm.complete'
              AND (r.account_id ~ '^twitch:[0-9]+$' OR r.account_id = $4)
              AND r.created_at_ms >= $1 AND r.created_at_ms < $2
         )
         SELECT coalesce(sum(tokens) FILTER (WHERE account_id = $3),0)::bigint,
                coalesce(sum(tokens),0)::bigint,
                coalesce((SELECT token_limit FROM beta_daily_overrides WHERE account_id = $3),
                         (SELECT user_limit FROM beta_daily_limits)),
                (SELECT shared_limit FROM beta_daily_limits)
         FROM charges",
            &[&start, &end, &id, &RELEASE_NOTES],
        )
        .await?;
    Ok(DailyTokens {
        used: row.get(0),
        shared_used: row.get(1),
        limit: if id == RELEASE_NOTES {
            64_000
        } else {
            row.try_get(2)?
        },
        shared_limit: row.try_get(3)?,
        resets_at_ms: end,
    })
}

pub(super) struct Spend {
    pub user: i64,
    shared: i64,
}

// Clamp each month's anchor independently so February cannot move March's reset.
pub(super) async fn spend(
    client: &impl tokio_postgres::GenericClient,
    config: &Config,
    id: &str,
    now: i64,
) -> Result<Spend, ApiError> {
    let row = client
        .query_one(
            "WITH months AS (
            SELECT date_trunc('month', to_timestamp($1::bigint / 1000.0) AT TIME ZONE 'UTC')
                   - n * interval '1 month' AS m FROM generate_series(0,1) n
         ), anchors AS (
            SELECT extract(epoch FROM (
                least(m + ($2::bigint - 1) * interval '1 day', m + interval '1 month - 1 day')
                + $3::bigint * interval '1 second')) * 1000 AS ms FROM months
         ), charges AS (
            SELECT r.account_id, coalesce(s.amount_micro_cents, r.amount_micro_cents) AS cost
            FROM usage_ledger r LEFT JOIN usage_ledger s
              ON s.reservation_id = r.reservation_id AND s.kind = 'settle'
            WHERE r.kind = 'reserve' AND r.reason = 'beta_go'
              AND r.created_at_ms >= (SELECT max(ms)::bigint FROM anchors WHERE ms <= $1)
         )
         SELECT coalesce(sum(cost) FILTER (WHERE account_id = $4),0)::bigint,
                coalesce(sum(cost),0)::bigint FROM charges",
            &[
                &now,
                &config.beta_billing_day,
                &config.beta_billing_second_utc,
                &id,
            ],
        )
        .await?;
    Ok(Spend {
        user: row.get(0),
        shared: row.get(1),
    })
}

async fn lock(tx: &tokio_postgres::Transaction<'_>) -> Result<i64, ApiError> {
    // All replicas serialize the ledger snapshot and insert, releasing before network I/O.
    tx.batch_execute("SET TRANSACTION ISOLATION LEVEL READ COMMITTED")
        .await?;
    // Reservation age and the deployment gate use the same clock on every replica.
    Ok(tx.query_one(
        "SELECT floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint FROM pg_advisory_xact_lock(726534901)",
        &[],
    ).await?.get(0))
}

pub(super) async fn reserve(
    state: &AppState,
    id: &str,
    request: &GatewayRequest,
    native: bool,
    deadline: tokio::time::Instant,
) -> Result<ReserveOutcome, ApiError> {
    let GatewayInput::LlmComplete { messages, tools } = &request.input else {
        return Err(ApiError::unavailable("beta inference requires Go Flash"));
    };
    let tools = tools.as_deref().unwrap_or_default();
    let (body, output) = llm_body(state, request, messages, tools, native);
    let bytes =
        serde_json::to_vec(&body).map_err(|_| ApiError::internal("cannot price provider input"))?;
    // One token per UTF-8 byte plus room for provider chat and tool templates.
    let input = bytes.len() as i64 + 4096 + 64 * (messages.len() + tools.len()) as i64;
    let amount = input * INPUT_PRICE + output * OUTPUT_PRICE;
    let mut conn = state.db.conn().await?;
    let tx = conn.transaction().await?;
    let now = lock(&tx).await?;
    if let Some(row) = tx.query_opt(
        "SELECT reservation_id FROM usage_ledger WHERE account_id = $1 AND idempotency_key = $2 AND kind = 'reserve' LIMIT 1",
        &[&id, &request.idempotency_key],
    ).await? {
        return Ok(ReserveOutcome::Duplicate { reservation_id: row.get(0) });
    }
    let daily = daily_tokens(&tx, id, now).await?;
    let units = input + output;
    if units > daily.limit - daily.used || units > daily.shared_limit - daily.shared_used {
        return Ok(ReserveOutcome::DailyLimit);
    }
    let used = spend(&tx, &state.config, id, now).await?;
    if amount > monthly_limit(id) - used.user || amount > SHARED_LIMIT - used.shared {
        return Ok(ReserveOutcome::OverQuota);
    }
    let check_deadline = || {
        if tokio::time::Instant::now() >= deadline {
            return Err(
                ApiError::unavailable("The gateway timed out before reserving usage.").retryable(),
            );
        }
        Ok(())
    };
    check_deadline()?;
    let reservation = Reservation {
        id: new_id(),
        units,
    };
    insert_entry(
        &tx,
        "reserve",
        &reservation.id,
        &LedgerMeta::from_request(id, request),
        reservation.units,
        None,
        amount,
        "beta_go",
        now,
    )
    .await?;
    check_deadline()?;
    tx.commit().await?;
    Ok(ReserveOutcome::Reserved(reservation))
}

pub(super) async fn settle(
    state: &AppState,
    reservation: &Reservation,
    meta: &LedgerMeta,
    usage: Option<&GatewayUsage>,
    reason: &str,
) -> Result<i64, ApiError> {
    let mut conn = state.db.conn().await?;
    let tx = conn.transaction().await?;
    let now = lock(&tx).await?;
    let row = tx
        .query_one(
            "SELECT r.amount_micro_cents, s.units
             FROM usage_ledger r
             LEFT JOIN usage_ledger s ON s.reservation_id = r.reservation_id AND s.kind = 'settle'
             WHERE r.reservation_id = $1 AND r.kind = 'reserve' AND r.reason = 'beta_go'",
            &[&reservation.id],
        )
        .await?;
    // A competing sweep or a late vendor response must keep the first settlement and its refund.
    if let Some(units) = row.get::<_, Option<i64>>(1) {
        return Ok(units);
    }
    let reserved: i64 = row.get(0);
    let (units, reported, amount) = match usage {
        Some(GatewayUsage {
            input_tokens: Some(input),
            output_tokens: Some(output),
            estimated: false,
            ..
        }) if *input > 0 && *output > 0 => (
            input + output,
            Some(input + output),
            input * INPUT_PRICE + output * OUTPUT_PRICE,
        ),
        None if reason == "not_dispatched" => (0, None, 0),
        _ => (reservation.units, None, reserved),
    };
    insert_entry(
        &tx,
        "settle",
        &reservation.id,
        meta,
        units,
        reported,
        amount,
        reason,
        now,
    )
    .await?;
    if amount < reserved {
        insert_entry(
            &tx,
            "refund",
            &reservation.id,
            meta,
            (reservation.units - units).max(0),
            None,
            reserved - amount,
            reason,
            now,
        )
        .await?;
    }
    tx.commit().await?;
    Ok(units)
}
