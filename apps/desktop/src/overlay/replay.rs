use std::collections::HashMap;

use super::{OverlayBatch, OverlayEvent, SceneArchiveEntry};
use crate::runner::scene::{
    COLUMN_MASK_ALL, FLAG_FULL_SNAPSHOT, GFSB_HEADER_BYTES, GFSB_OP_HEADER_BYTES, GfsbEntity,
    GfsbFrame, OP_CLEAR, OP_REMOVE, OP_UPSERT, decode_gfsb, padded_column_bytes,
};

#[derive(Clone, Debug, Default)]
pub(super) struct Sprites {
    rows: Vec<GfsbEntity>,
    positions: HashMap<u32, usize>,
}

impl SceneArchiveEntry {
    pub(super) fn fold_batch(&mut self, batch: &OverlayBatch) -> bool {
        // The runner already validated the frame. Keep self-contained snapshots on the raw wire path.
        if batch.bytes.get(6..8) == Some(FLAG_FULL_SNAPSHOT.to_le_bytes().as_slice()) {
            self.sprites = None;
            return true;
        }
        let Ok(frame) = decode_gfsb(&batch.bytes) else {
            return false;
        };
        if frame.ops.last().is_some_and(|op| op.code == OP_CLEAR) {
            self.sprites = None;
            return true;
        }
        if self.sprites.is_none()
            && let Some(OverlayEvent::Batch(previous)) = &self.frame
        {
            let Ok(base) = decode_gfsb(&previous.bytes) else {
                return false;
            };
            self.sprites.get_or_insert_default().apply(base);
        }
        self.sprites.get_or_insert_default().apply(frame);
        true
    }
}

impl Sprites {
    fn apply(&mut self, frame: GfsbFrame) {
        for op in frame.ops {
            if op.code == OP_CLEAR {
                self.rows.clear();
                self.positions.clear();
            } else if op.code == OP_REMOVE {
                for id in op.ids {
                    if let Some(index) = self.positions.remove(&id) {
                        // Match SceneRenderer's swap removal: draw order matters at lower quality tiers.
                        self.rows.swap_remove(index);
                        if let Some(moved) = self.rows.get(index) {
                            self.positions.insert(moved.id, index);
                        }
                    }
                }
            } else {
                for patch in op.entities {
                    if let Some(&index) = self.positions.get(&patch.id) {
                        merge(&mut self.rows[index], patch);
                    } else if op.code == OP_UPSERT && self.rows.len() < 1_000_000 {
                        // SceneSpec's maximum capacity bounds the archive even for a stream of new IDs.
                        self.positions.insert(patch.id, self.rows.len());
                        self.rows.push(patch);
                    }
                }
            }
        }
    }

    pub(super) fn replay(&self, last: &OverlayBatch, out: &mut Vec<OverlayEvent>) {
        // Only the first chunk resets the scene. The renderer accepts equal sequence numbers.
        let mut chunks = self.rows.chunks(u16::MAX as usize);
        out.push(snapshot(
            last,
            chunks.next().unwrap_or_default(),
            FLAG_FULL_SNAPSHOT,
        ));
        out.extend(chunks.map(|chunk| snapshot(last, chunk, 0)));
    }
}

fn merge(row: &mut GfsbEntity, patch: GfsbEntity) {
    if patch.has_x {
        row.x = patch.x;
    }
    if patch.has_y {
        row.y = patch.y;
    }
    if patch.has_rotation {
        row.rotation = patch.rotation;
    }
    if patch.has_scale {
        row.scale = patch.scale;
    }
    if patch.has_rgba {
        row.red = patch.red;
        row.green = patch.green;
        row.blue = patch.blue;
        row.alpha = patch.alpha;
    }
    if patch.has_frame {
        row.frame = patch.frame;
    }
    if patch.has_depth {
        row.depth = patch.depth;
    }
}

fn snapshot(last: &OverlayBatch, rows: &[GfsbEntity], flags: u16) -> OverlayEvent {
    let stride = padded_column_bytes(COLUMN_MASK_ALL);
    let payload = GFSB_OP_HEADER_BYTES + rows.len() * (4 + stride);
    let mut bytes = Vec::with_capacity(GFSB_HEADER_BYTES + payload);
    bytes.extend_from_slice(&last.bytes[..GFSB_HEADER_BYTES]);
    bytes[6..8].copy_from_slice(&flags.to_le_bytes());
    bytes[52] = 1;
    bytes[53] = COLUMN_MASK_ALL;
    bytes[56..60].copy_from_slice(&(payload as u32).to_le_bytes());
    bytes.extend_from_slice(&[OP_UPSERT, 0]);
    bytes.extend_from_slice(&(rows.len() as u16).to_le_bytes());
    bytes.extend_from_slice(&[0; 4]);
    for row in rows {
        bytes.extend_from_slice(&row.id.to_le_bytes());
    }
    for row in rows {
        let end = bytes.len() + stride;
        for value in [row.x, row.y, row.scale, row.rotation] {
            bytes.extend_from_slice(&value.to_le_bytes());
        }
        bytes.extend_from_slice(&[row.red, row.green, row.blue, row.alpha]);
        bytes.extend_from_slice(&row.frame.to_le_bytes());
        bytes.extend_from_slice(&row.depth.to_le_bytes());
        bytes.resize(end, 0);
    }
    OverlayEvent::Batch(OverlayBatch {
        scene_id: last.scene_id.clone(),
        generation: last.generation,
        seq: last.seq,
        bytes,
    })
}
