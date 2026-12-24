//! The scene surface of the runner: the GFSB batch decoder, its compact summary and
//! the validators for scene specs and commands.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::contract::fingerprint_bytes;

/// The `GFSB` magic, little-endian `"GSFB"`.
pub const GFSB_MAGIC: u32 = 0x4246_5347;
pub const GFSB_VERSION: u8 = 1;
pub const GFSB_FRAME_BATCH: u8 = 1;
pub const GFSB_HEADER_BYTES: usize = 64;
pub const GFSB_OP_HEADER_BYTES: usize = 8;

pub const FLAG_FULL_SNAPSHOT: u16 = 1 << 0;
pub const FLAG_ADDITIVE: u8 = 1 << 0;
pub const FLAG_VISIBLE_DEFAULT: u8 = 1 << 1;

pub const OP_UPSERT: u8 = 1;
pub const OP_UPDATE: u8 = 2;
pub const OP_REMOVE: u8 = 3;
pub const OP_CLEAR: u8 = 4;

pub const COLUMN_X: u8 = 1 << 0;
pub const COLUMN_Y: u8 = 1 << 1;
pub const COLUMN_SCALE: u8 = 1 << 2;
pub const COLUMN_ROTATION: u8 = 1 << 3;
pub const COLUMN_RGBA: u8 = 1 << 4;
pub const COLUMN_FRAME: u8 = 1 << 5;
pub const COLUMN_DEPTH: u8 = 1 << 6;
pub const COLUMN_MASK_ALL: u8 = COLUMN_X
    | COLUMN_Y
    | COLUMN_SCALE
    | COLUMN_ROTATION
    | COLUMN_RGBA
    | COLUMN_FRAME
    | COLUMN_DEPTH;

/// The most operations one frame carries, matching the overlay limit.
pub const MAX_OP_COUNT: usize = 64;
/// The most bytes one frame carries, matching the overlay limit.
pub const MAX_BATCH_BYTES: usize = 16 * 1024 * 1024;
/// The longest scene id the header carries.
pub const MAX_SCENE_ID_BYTES: usize = 32;

/// A refusal of the scene surface.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SceneError {
    pub tag: String,
    pub message: String,
}

impl SceneError {
    /// Builds a refusal with a stable tag.
    pub fn new(tag: &str, message: impl Into<String>) -> Self {
        Self {
            tag: tag.to_string(),
            message: message.into(),
        }
    }

    fn invalid(message: impl Into<String>) -> Self {
        Self::new("goofs_invalid_scene", message)
    }
}

impl std::fmt::Display for SceneError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.tag, self.message)
    }
}

impl std::error::Error for SceneError {}

/// The decoded frame header.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct GfsbHeader {
    pub version: u8,
    pub frame_type: u8,
    pub flags: u16,
    pub scene_id: String,
    pub generation: u32,
    pub seq: u32,
    pub tick: u32,
    pub op_count: u8,
    pub column_mask: u8,
    pub payload_bytes: u32,
}

/// One entity patch of an upsert or update operation.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct GfsbEntity {
    pub id: u32,
    pub has_x: bool,
    pub has_y: bool,
    pub has_scale: bool,
    pub has_rotation: bool,
    pub has_rgba: bool,
    pub has_frame: bool,
    pub has_depth: bool,
    pub x: f32,
    pub y: f32,
    pub scale: f32,
    pub rotation: f32,
    pub red: u8,
    pub green: u8,
    pub blue: u8,
    pub alpha: u8,
    pub frame: u16,
    pub depth: f32,
}

/// One operation of a frame.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct GfsbOp {
    pub code: u8,
    pub flags: u8,
    pub count: u16,
    pub ids: Vec<u32>,
    pub entities: Vec<GfsbEntity>,
}

impl GfsbOp {
    /// The operation kind as the contract names it.
    pub fn kind(&self) -> &'static str {
        match self.code {
            OP_UPSERT => "upsert",
            OP_UPDATE => "update",
            OP_REMOVE => "remove",
            _ => "clear",
        }
    }
}

/// One decoded batch frame.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct GfsbFrame {
    pub header: GfsbHeader,
    pub ops: Vec<GfsbOp>,
    pub full_snapshot: bool,
}

/// The compact summary a test asserts on instead of a whole frame.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SceneSummary {
    pub scene_id: String,
    pub generation: i64,
    pub seq: i64,
    pub frame: i64,
    pub op_count: i64,
    pub entity_count: i64,
    pub byte_length: i64,
    pub full_snapshot: bool,
    pub counts: BTreeMap<String, i64>,
    pub hash: String,
}

fn read_u16(bytes: &[u8], offset: usize) -> u16 {
    u16::from_le_bytes([bytes[offset], bytes[offset + 1]])
}

fn read_u32(bytes: &[u8], offset: usize) -> u32 {
    u32::from_le_bytes([
        bytes[offset],
        bytes[offset + 1],
        bytes[offset + 2],
        bytes[offset + 3],
    ])
}

fn read_f32(bytes: &[u8], offset: usize) -> f32 {
    f32::from_le_bytes([
        bytes[offset],
        bytes[offset + 1],
        bytes[offset + 2],
        bytes[offset + 3],
    ])
}

/// The bytes one entity row takes for a column mask, before padding.
pub fn column_bytes(column_mask: u8) -> usize {
    let mut total = 0;
    for (bit, size) in [
        (COLUMN_X, 4usize),
        (COLUMN_Y, 4),
        (COLUMN_SCALE, 4),
        (COLUMN_ROTATION, 4),
        (COLUMN_RGBA, 4),
        (COLUMN_FRAME, 2),
        (COLUMN_DEPTH, 4),
    ] {
        if column_mask & bit != 0 {
            total += size;
        }
    }
    total
}

/// The bytes one entity row takes, padded to a four byte boundary.
pub fn padded_column_bytes(column_mask: u8) -> usize {
    let raw = column_bytes(column_mask);
    if raw.is_multiple_of(4) {
        raw
    } else {
        raw + (4 - (raw % 4))
    }
}

fn read_scene_id(bytes: &[u8]) -> Option<String> {
    let mut out = String::new();
    for index in 0..MAX_SCENE_ID_BYTES {
        let code = bytes[8 + index];
        if code == 0 {
            break;
        }
        if !(32..=126).contains(&code) {
            return None;
        }
        out.push(code as char);
    }
    Some(out)
}

/// Decodes one GFSB batch frame.
pub fn decode_gfsb(bytes: &[u8]) -> Result<GfsbFrame, SceneError> {
    if bytes.len() > MAX_BATCH_BYTES {
        return Err(SceneError::new(
            "goofs_scene_too_large",
            "batch frame exceeds the byte limit",
        ));
    }
    if bytes.len() < GFSB_HEADER_BYTES {
        return Err(SceneError::invalid(
            "batch frame is shorter than the header",
        ));
    }
    let magic = read_u32(bytes, 0);
    if magic != GFSB_MAGIC {
        return Err(SceneError::invalid("batch frame magic does not match GFSB"));
    }
    let version = bytes[4];
    if version != GFSB_VERSION {
        return Err(SceneError::invalid("unsupported batch frame version"));
    }
    let frame_type = bytes[5];
    if frame_type != GFSB_FRAME_BATCH {
        return Err(SceneError::invalid("unsupported batch frame type"));
    }
    let flags = read_u16(bytes, 6);
    if flags & !FLAG_FULL_SNAPSHOT != 0 {
        return Err(SceneError::invalid("reserved batch flags are set"));
    }
    let scene_id = match read_scene_id(bytes) {
        Some(id) if !id.is_empty() => id,
        _ => {
            return Err(SceneError::invalid("batch scene id is not printable ascii"));
        }
    };
    let generation = read_u32(bytes, 40);
    let seq = read_u32(bytes, 44);
    let tick = read_u32(bytes, 48);
    let op_count = bytes[52];
    if op_count == 0 {
        return Err(SceneError::invalid("batch frame carries no operations"));
    }
    if usize::from(op_count) > MAX_OP_COUNT {
        return Err(SceneError::invalid(
            "batch frame operation count exceeds the limit",
        ));
    }
    let column_mask = bytes[53];
    if column_mask & !COLUMN_MASK_ALL != 0 {
        return Err(SceneError::invalid("unknown batch column bit"));
    }
    if read_u16(bytes, 54) != 0 {
        return Err(SceneError::invalid("reserved header bytes are not zero"));
    }
    let payload_bytes = read_u32(bytes, 56);
    if read_u32(bytes, 60) != 0 {
        return Err(SceneError::invalid("reserved header bytes are not zero"));
    }
    if payload_bytes as usize != bytes.len() - GFSB_HEADER_BYTES {
        return Err(SceneError::invalid(
            "batch payload length does not match the frame",
        ));
    }

    let end = GFSB_HEADER_BYTES + payload_bytes as usize;
    let padded = padded_column_bytes(column_mask);
    let unpacked = column_bytes(column_mask);
    let mut ops = Vec::with_capacity(usize::from(op_count));
    let mut offset = GFSB_HEADER_BYTES;

    for _ in 0..op_count {
        if offset + GFSB_OP_HEADER_BYTES > end {
            return Err(SceneError::invalid("batch operation header is truncated"));
        }
        let code = bytes[offset];
        let op_flags = bytes[offset + 1];
        if !matches!(code, OP_UPSERT | OP_UPDATE | OP_REMOVE | OP_CLEAR) {
            return Err(SceneError::invalid("unknown batch operation code"));
        }
        if op_flags & !(FLAG_ADDITIVE | FLAG_VISIBLE_DEFAULT) != 0 {
            return Err(SceneError::invalid("reserved operation flags are set"));
        }
        let count = read_u16(bytes, offset + 2);
        if read_u32(bytes, offset + 4) != 0 {
            return Err(SceneError::invalid("reserved operation bytes are not zero"));
        }
        offset += GFSB_OP_HEADER_BYTES;

        if code == OP_CLEAR {
            if count != 0 {
                return Err(SceneError::invalid("clear operation carries a count"));
            }
            ops.push(GfsbOp {
                code,
                flags: op_flags,
                count: 0,
                ids: Vec::new(),
                entities: Vec::new(),
            });
            continue;
        }

        let id_bytes = usize::from(count) * 4;
        if offset + id_bytes > end {
            let message = if code == OP_REMOVE {
                "remove operation is truncated"
            } else {
                "entity id block is truncated"
            };
            return Err(SceneError::invalid(message));
        }
        let mut ids = Vec::with_capacity(usize::from(count));
        let mut seen = std::collections::BTreeSet::new();
        for index in 0..usize::from(count) {
            let id = read_u32(bytes, offset + index * 4);
            if !seen.insert(id) {
                let message = if code == OP_REMOVE {
                    "remove operation repeats an entity id"
                } else {
                    "operation repeats an entity id"
                };
                return Err(SceneError::invalid(message));
            }
            ids.push(id);
        }
        offset += id_bytes;

        if code == OP_REMOVE {
            ops.push(GfsbOp {
                code,
                flags: op_flags,
                count,
                ids,
                entities: Vec::new(),
            });
            continue;
        }

        let column_block = usize::from(count) * padded;
        let unpacked_block = usize::from(count) * unpacked;
        let remaining = end - offset;
        let stride = if remaining == column_block {
            padded
        } else if remaining == unpacked_block {
            unpacked
        } else {
            return Err(SceneError::invalid(
                "column block length does not match the operation",
            ));
        };

        let mut entities = Vec::with_capacity(usize::from(count));
        for (index, id) in ids.iter().enumerate().take(usize::from(count)) {
            let base = offset + index * stride;
            entities.push(read_entity(bytes, base, column_mask, *id));
        }
        offset += usize::from(count) * stride;
        ops.push(GfsbOp {
            code,
            flags: op_flags,
            count,
            ids,
            entities,
        });
    }

    if offset != end {
        return Err(SceneError::invalid("batch frame has trailing bytes"));
    }
    let full_snapshot = flags & FLAG_FULL_SNAPSHOT != 0;
    if full_snapshot && (ops.len() != 1 || ops[0].code != OP_UPSERT) {
        return Err(SceneError::invalid(
            "a full snapshot frame carries exactly one upsert operation",
        ));
    }

    Ok(GfsbFrame {
        header: GfsbHeader {
            version,
            frame_type,
            flags,
            scene_id,
            generation,
            seq,
            tick,
            op_count,
            column_mask,
            payload_bytes,
        },
        ops,
        full_snapshot,
    })
}

fn read_entity(bytes: &[u8], base: usize, column_mask: u8, id: u32) -> GfsbEntity {
    let has_x = column_mask & COLUMN_X != 0;
    let has_y = column_mask & COLUMN_Y != 0;
    let has_scale = column_mask & COLUMN_SCALE != 0;
    let has_rotation = column_mask & COLUMN_ROTATION != 0;
    let has_rgba = column_mask & COLUMN_RGBA != 0;
    let has_frame = column_mask & COLUMN_FRAME != 0;
    let has_depth = column_mask & COLUMN_DEPTH != 0;

    let mut cursor = base;
    let mut entity = GfsbEntity {
        id,
        has_x,
        has_y,
        has_scale,
        has_rotation,
        has_rgba,
        has_frame,
        has_depth,
        x: 0.0,
        y: 0.0,
        scale: 1.0,
        rotation: 0.0,
        red: 255,
        green: 255,
        blue: 255,
        alpha: 255,
        frame: 0,
        depth: 0.0,
    };

    if has_x {
        entity.x = read_f32(bytes, cursor);
        cursor += 4;
    }
    if has_y {
        entity.y = read_f32(bytes, cursor);
        cursor += 4;
    }
    if has_scale {
        entity.scale = read_f32(bytes, cursor);
        cursor += 4;
    }
    if has_rotation {
        entity.rotation = read_f32(bytes, cursor);
        cursor += 4;
    }
    if has_rgba {
        entity.red = bytes[cursor];
        entity.green = bytes[cursor + 1];
        entity.blue = bytes[cursor + 2];
        entity.alpha = bytes[cursor + 3];
        cursor += 4;
    }
    if has_frame {
        entity.frame = read_u16(bytes, cursor);
        cursor += 2;
    }
    if has_depth {
        entity.depth = read_f32(bytes, cursor);
    }

    entity
}

/// The compact summary of a decoded frame: counts and one hash, never the whole payload.
pub fn summarize(frame: &GfsbFrame, byte_length: usize) -> SceneSummary {
    let mut counts: BTreeMap<String, i64> = BTreeMap::new();
    let mut digest_input: Vec<u8> = Vec::new();
    digest_input.extend_from_slice(frame.header.scene_id.as_bytes());
    digest_input.push(0);
    digest_input.extend_from_slice(&frame.header.generation.to_le_bytes());
    digest_input.extend_from_slice(&frame.header.seq.to_le_bytes());
    digest_input.extend_from_slice(&frame.header.tick.to_le_bytes());
    digest_input.push(frame.header.column_mask);

    let mut entity_count = 0i64;
    for op in &frame.ops {
        *counts.entry(op.kind().to_string()).or_insert(0) += 1;
        entity_count += i64::from(op.count);
        digest_input.push(op.code);
        digest_input.push(op.flags);
        digest_input.extend_from_slice(&op.count.to_le_bytes());
        for entity in &op.entities {
            digest_input.extend_from_slice(&entity.id.to_le_bytes());
            digest_input.extend_from_slice(&entity.x.to_le_bytes());
            digest_input.extend_from_slice(&entity.y.to_le_bytes());
            digest_input.extend_from_slice(&entity.scale.to_le_bytes());
            digest_input.extend_from_slice(&entity.rotation.to_le_bytes());
            digest_input.extend_from_slice(&[entity.red, entity.green, entity.blue, entity.alpha]);
            digest_input.extend_from_slice(&entity.frame.to_le_bytes());
            digest_input.extend_from_slice(&entity.depth.to_le_bytes());
        }
        for id in &op.ids {
            if op.entities.is_empty() {
                digest_input.extend_from_slice(&id.to_le_bytes());
            }
        }
    }
    counts.insert("entities".to_string(), entity_count);

    SceneSummary {
        scene_id: frame.header.scene_id.clone(),
        generation: i64::from(frame.header.generation),
        seq: i64::from(frame.header.seq),
        frame: i64::from(frame.header.tick),
        op_count: i64::from(frame.header.op_count),
        entity_count,
        byte_length: byte_length as i64,
        full_snapshot: frame.full_snapshot,
        counts,
        hash: fingerprint_bytes(&digest_input),
    }
}

/// Decodes a frame and checks that it belongs to `scene_id`.
pub fn decode_batch(scene_id: &str, bytes: &[u8]) -> Result<(GfsbFrame, SceneSummary), SceneError> {
    let frame = decode_gfsb(bytes)?;
    if frame.header.scene_id != scene_id {
        return Err(SceneError::invalid(
            "batch frame scene id does not match the request",
        ));
    }
    let summary = summarize(&frame, bytes.len());
    Ok((frame, summary))
}

/// Validates a scene spec against the generated contract.
pub fn validate_scene_spec(value: &Value) -> Result<goofs_protocol::SceneSpec, SceneError> {
    let spec: goofs_protocol::SceneSpec = serde_json::from_value(value.clone())
        .map_err(|error| SceneError::invalid(format!("scene spec is not valid: {error}")))?;
    spec.validate()
        .map_err(|error| SceneError::invalid(format!("scene spec is not valid: {error}")))?;
    Ok(spec)
}

/// Normalizes the SDK spelling before the host stores or forwards a command.
pub fn validate_scene_command(value: Value) -> Result<goofs_protocol::SceneCommand, SceneError> {
    let fields = value
        .as_object()
        .ok_or_else(|| SceneError::invalid("expected a scene command"))?;
    if value.get("op").and_then(Value::as_str) == Some("clear") {
        if fields
            .keys()
            .any(|key| !matches!(key.as_str(), "op" | "seed"))
            || fields
                .get("seed")
                .is_some_and(|seed| !seed.as_u64().is_some_and(|n| u32::try_from(n).is_ok()))
        {
            return Err(SceneError::invalid("invalid clear command"));
        }
        return Ok(goofs_protocol::SceneCommand::SceneClear {});
    }
    let command: goofs_protocol::SceneCommand = serde_json::from_value(value.clone())
        .map_err(|error| SceneError::invalid(format!("scene command is not valid: {error}")))?;
    command
        .validate()
        .map_err(|error| SceneError::invalid(format!("scene command is not valid: {error}")))?;
    // Serde drops undeclared fields on tagged variants, unlike the overlay decoder.
    let canonical = serde_json::json!(command);
    if fields.keys().any(|key| canonical.get(key).is_none()) {
        return Err(SceneError::invalid("unknown scene command field"));
    }
    Ok(command)
}
