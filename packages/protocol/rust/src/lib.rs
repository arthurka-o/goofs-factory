//! Goofs Factory protocol contracts.
//! The types in `generated` come from `packages/protocol/scripts/generate.ts` and report the same
//! stable `{ tag, path, message }` error triple as the TypeScript boundary validators.

pub mod error;
pub mod generated;

pub use error::{
    ContractError, check_array_len, check_integer, check_json_value, check_literal,
    check_literal_bool, check_literal_integer, check_number, check_record_len, check_string,
};
pub use generated::*;
