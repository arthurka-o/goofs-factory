//! Goofs Factory protocol contracts.

mod conversation;
pub use conversation::{openai_message, validate_conversation};
pub mod error;
pub mod generated;

pub use error::{
    ContractError, check_array_len, check_integer, check_json_value, check_literal,
    check_literal_bool, check_literal_integer, check_number, check_record_len, check_string,
};
pub use generated::*;
