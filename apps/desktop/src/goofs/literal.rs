//! A tolerant reader for static object literals in generated sources.

use std::collections::HashMap;

use serde_json::{Map, Number, Value};

/// The deepest literal the reader follows.
const MAX_DEPTH: usize = 16;

/// Reads the `initialState` object literal of a logic source.
pub fn extract_initial_state(source: &str) -> Option<Value> {
    let consts = collect_consts(source);
    let bytes = source.as_bytes();
    let mut from = 0usize;
    while let Some(offset) = source[from..].find("initialState") {
        let start = from + offset;
        let before = if start == 0 { b' ' } else { bytes[start - 1] };
        let after = bytes
            .get(start + "initialState".len())
            .copied()
            .unwrap_or(b' ');
        let boundary = |byte: u8| !(byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'$');
        if boundary(before) && boundary(after) && before != b'.' {
            let mut parser =
                Parser::with_consts(source, start + "initialState".len(), consts.clone());
            parser.skip_trivia();
            if parser.peek() == Some(b':') {
                parser.pos += 1;
                if let Some(Value::Object(map)) = parser.value(0) {
                    return Some(Value::Object(map));
                }
            }
        }
        from = start + "initialState".len();
    }
    None
}

/// Parses one static literal; anything computed is rejected.
pub fn parse_literal(text: &str) -> Option<Value> {
    Parser::new(text, 0).value(0)
}

fn collect_consts(source: &str) -> HashMap<String, Value> {
    let bytes = source.as_bytes();
    let mut consts = HashMap::new();
    let mut index = 0usize;
    let mut depth = 0usize;
    while index < bytes.len() {
        let byte = bytes[index];
        match byte {
            b'/' if bytes.get(index + 1) == Some(&b'/') => {
                while index < bytes.len() && bytes[index] != b'\n' {
                    index += 1;
                }
            }
            b'/' if bytes.get(index + 1) == Some(&b'*') => {
                index += 2;
                while index + 1 < bytes.len() && !(bytes[index] == b'*' && bytes[index + 1] == b'/')
                {
                    index += 1;
                }
                index = (index + 2).min(bytes.len());
            }
            b'"' | b'\'' | b'`' => {
                let quote = byte;
                index += 1;
                while index < bytes.len() {
                    if bytes[index] == b'\\' {
                        index += 2;
                        continue;
                    }
                    if bytes[index] == quote {
                        index += 1;
                        break;
                    }
                    index += 1;
                }
            }
            b'{' | b'(' | b'[' => {
                depth += 1;
                index += 1;
            }
            b'}' | b')' | b']' => {
                depth = depth.saturating_sub(1);
                index += 1;
            }
            _ if depth == 0 && byte.is_ascii_alphabetic() => {
                let start = index;
                while index < bytes.len()
                    && (bytes[index].is_ascii_alphanumeric()
                        || bytes[index] == b'_'
                        || bytes[index] == b'$')
                {
                    index += 1;
                }
                if &source[start..index] != "const" {
                    continue;
                }
                let mut cursor = Parser::with_consts(source, index, consts.clone());
                cursor.skip_trivia();
                let Some(name) = cursor.identifier() else {
                    continue;
                };
                cursor.skip_trivia();
                if cursor.peek() != Some(b'=') || bytes.get(cursor.pos + 1) == Some(&b'=') {
                    continue;
                }
                cursor.pos += 1;
                if let Some(value) = cursor.value(0) {
                    consts.insert(name, value);
                    index = cursor.pos;
                }
            }
            _ => index += 1,
        }
    }
    consts
}

struct Parser<'a> {
    text: &'a str,
    bytes: &'a [u8],
    pos: usize,
    consts: HashMap<String, Value>,
}

impl<'a> Parser<'a> {
    fn new(text: &'a str, pos: usize) -> Self {
        Self {
            text,
            bytes: text.as_bytes(),
            pos,
            consts: HashMap::new(),
        }
    }

    fn with_consts(text: &'a str, pos: usize, consts: HashMap<String, Value>) -> Self {
        Self {
            text,
            bytes: text.as_bytes(),
            pos,
            consts,
        }
    }

    fn peek(&self) -> Option<u8> {
        self.bytes.get(self.pos).copied()
    }

    fn skip_trivia(&mut self) {
        loop {
            while self.pos < self.bytes.len() && self.bytes[self.pos].is_ascii_whitespace() {
                self.pos += 1;
            }
            if self.bytes.get(self.pos) == Some(&b'/')
                && self.bytes.get(self.pos + 1) == Some(&b'/')
            {
                while self.pos < self.bytes.len() && self.bytes[self.pos] != b'\n' {
                    self.pos += 1;
                }
                continue;
            }
            if self.bytes.get(self.pos) == Some(&b'/')
                && self.bytes.get(self.pos + 1) == Some(&b'*')
            {
                self.pos += 2;
                while self.pos + 1 < self.bytes.len()
                    && !(self.bytes[self.pos] == b'*' && self.bytes[self.pos + 1] == b'/')
                {
                    self.pos += 1;
                }
                self.pos = (self.pos + 2).min(self.bytes.len());
                continue;
            }
            return;
        }
    }

    fn value(&mut self, depth: usize) -> Option<Value> {
        if depth > MAX_DEPTH {
            return None;
        }
        self.skip_trivia();
        match self.peek()? {
            b'{' => self.object(depth),
            b'[' => self.array(depth),
            b'"' | b'\'' | b'`' => self.string().map(Value::String),
            b'-' | b'+' | b'.' | b'0'..=b'9' => self.number(),
            byte if byte.is_ascii_alphabetic() || byte == b'_' || byte == b'$' => {
                let name = self.identifier()?;
                match name.as_str() {
                    "true" => Some(Value::Bool(true)),
                    "false" => Some(Value::Bool(false)),
                    "null" => Some(Value::Null),
                    _ => self.consts.get(&name).cloned(),
                }
            }
            _ => None,
        }
    }

    fn object(&mut self, depth: usize) -> Option<Value> {
        self.pos += 1;
        let mut map = Map::new();
        loop {
            self.skip_trivia();
            match self.peek()? {
                b'}' => {
                    self.pos += 1;
                    return Some(Value::Object(map));
                }
                b',' => {
                    self.pos += 1;
                    continue;
                }
                _ => {}
            }
            let key = match self.peek()? {
                b'"' | b'\'' | b'`' => self.string()?,
                _ => self.identifier()?,
            };
            self.skip_trivia();
            if self.peek()? != b':' {
                return None;
            }
            self.pos += 1;
            let value = self.value(depth + 1)?;
            map.insert(key, value);
            self.skip_trivia();
            match self.peek()? {
                b',' => self.pos += 1,
                b'}' => {}
                _ => return None,
            }
        }
    }

    fn array(&mut self, depth: usize) -> Option<Value> {
        self.pos += 1;
        let mut items = Vec::new();
        loop {
            self.skip_trivia();
            match self.peek()? {
                b']' => {
                    self.pos += 1;
                    return Some(Value::Array(items));
                }
                b',' => {
                    self.pos += 1;
                    continue;
                }
                _ => {}
            }
            items.push(self.value(depth + 1)?);
            self.skip_trivia();
            match self.peek()? {
                b',' => self.pos += 1,
                b']' => {}
                _ => return None,
            }
        }
    }

    fn identifier(&mut self) -> Option<String> {
        let start = self.pos;
        while self.pos < self.bytes.len()
            && (self.bytes[self.pos].is_ascii_alphanumeric()
                || self.bytes[self.pos] == b'_'
                || self.bytes[self.pos] == b'$')
        {
            self.pos += 1;
        }
        if start == self.pos {
            return None;
        }
        Some(self.text[start..self.pos].to_string())
    }

    fn string(&mut self) -> Option<String> {
        let quote = self.bytes[self.pos];
        self.pos += 1;
        let mut out = String::new();
        while self.pos < self.bytes.len() {
            let byte = self.bytes[self.pos];
            if byte == b'\\' {
                let escaped = *self.bytes.get(self.pos + 1)?;
                self.pos += 2;
                match escaped {
                    b'n' => out.push('\n'),
                    b't' => out.push('\t'),
                    b'r' => out.push('\r'),
                    b'b' => out.push('\u{8}'),
                    b'f' => out.push('\u{c}'),
                    b'u' => {
                        let hex = self.text.get(self.pos..self.pos + 4)?;
                        let code = u32::from_str_radix(hex, 16).ok()?;
                        out.push(char::from_u32(code)?);
                        self.pos += 4;
                    }
                    other => out.push(other as char),
                }
                continue;
            }
            if byte == quote {
                self.pos += 1;
                return Some(out);
            }
            if quote == b'`' && byte == b'$' && self.bytes.get(self.pos + 1) == Some(&b'{') {
                return None;
            }
            let rest = self.text.get(self.pos..)?;
            let ch = rest.chars().next()?;
            out.push(ch);
            self.pos += ch.len_utf8();
        }
        None
    }

    fn number(&mut self) -> Option<Value> {
        let start = self.pos;
        if matches!(self.peek(), Some(b'-') | Some(b'+')) {
            self.pos += 1;
        }
        let mut integral = true;
        while self.pos < self.bytes.len() {
            let byte = self.bytes[self.pos];
            if byte.is_ascii_digit() {
                self.pos += 1;
            } else if matches!(byte, b'.' | b'e' | b'E') {
                integral = false;
                self.pos += 1;
            } else if matches!(byte, b'-' | b'+') && matches!(self.bytes[self.pos - 1], b'e' | b'E')
            {
                self.pos += 1;
            } else {
                break;
            }
        }
        let text = &self.text[start..self.pos];
        if integral && let Ok(number) = text.parse::<i64>() {
            return Some(Value::Number(number.into()));
        }
        let number = Number::from_f64(text.parse::<f64>().ok()?)?;
        Some(Value::Number(number))
    }
}
