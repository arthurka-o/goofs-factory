//! Ground a proposed input or speech source in the streamer's own messages.

use super::{Effect, Input, Selection, Value, live_notification, short};

pub(super) fn mentions(quote: &str, words: &[&str]) -> bool {
    let lower = quote.to_lowercase();
    words.iter().any(|word| {
        lower
            .match_indices(word)
            .any(|(at, _)| !lower[..at].ends_with(char::is_alphabetic))
    })
}

// A choice is the label and the one description the streamer explicitly selected.
pub(super) fn user_sources(turn: &Value) -> impl Iterator<Item = &str> {
    [turn["text"].as_str(), turn["chosenDetail"].as_str()]
        .into_iter()
        .flatten()
        .filter(|_| turn["role"] == "user")
}

// Recover the original casing of a citation. The actual command and spoken line still match literally.
pub(super) fn cited<'a>(turns: &'a [Value], quote: &str) -> Option<&'a str> {
    let needle = quote.trim().to_lowercase();
    if needle.is_empty() {
        return None;
    }
    turns.iter().rev().flat_map(user_sources).find_map(|s| {
        let index = s.to_lowercase().find(&needle)?;
        s.get(index..index + needle.len())
            .filter(|source| source.to_lowercase() == needle)
    })
}

pub(super) fn source_text<'a>(turns: &'a [Value], quote: &str) -> &'a str {
    turns
        .iter()
        .rev()
        .flat_map(user_sources)
        .find(|message| message.contains(quote))
        .unwrap_or_default()
}

pub(crate) fn notification_in(name: &str, quote: &str) -> bool {
    if !live_notification(name) {
        return false;
    }
    if quote.contains(name) {
        return true;
    }
    let words: &[&str] = match name {
        "twitch.redemption" => &[
            "redeem",
            "redemption",
            "reward",
            "channel point",
            "балл",
            "наград",
            "редемп",
        ],
        "twitch.subscription" => &[
            "subscri",
            "new sub",
            "per sub",
            "subs ",
            "resub",
            "подписк",
            "саб",
        ],
        "twitch.follow" => &["follow", "фолл", "подписал"],
        "twitch.gift" => &["gift", "подар"],
        "twitch.raid" => &["raid", "рейд"],
        "twitch.cheer" => &["bit", "cheer", "битс", "битов"],
        "twitch.poll" => &["poll", "голосован", "опрос"],
        "twitch.prediction" => &["prediction", "прогноз", "ставк"],
        "twitch.stream.online" => &[
            "go live",
            "goes live",
            "online",
            "stream start",
            "начал",
            "запуск",
        ],
        "twitch.stream.offline" => &["offline", "stream end", "end of stream", "конец", "заверш"],
        "obs.CurrentProgramSceneChanged" | "obs.SceneListChanged" => &["scene", "сцен"],
        "obs.StreamStateChanged" => &["stream", "эфир", "стрим"],
        "obs.RecordStateChanged" => &["record", "запис"],
        _ => return false,
    };
    mentions(quote, words)
}

fn literal_message(source: &str, body: &str) -> bool {
    if body.is_empty() {
        return true;
    }
    let part = |c: char| c.is_alphanumeric() || matches!(c, '_' | '-');
    source
        .match_indices(body)
        .any(|(i, _)| !source[..i].ends_with(part) && !source[i + body.len()..].starts_with(part))
}

// Only constrain an unambiguous numeric delay. Compound times and words stay with the proposal.
pub(super) fn cited_delay(quote: &str) -> Option<u64> {
    let lower = quote.to_lowercase();
    let words = lower.split_whitespace();
    let mut delays = words.clone().zip(words.skip(1)).filter_map(|(n, unit)| {
        let n = n.parse::<u64>().ok()?;
        let scale = match unit.trim_end_matches(['.', ',', ';', '!', '?', ':']) {
            "ms" | "мс" | "millisecond" | "milliseconds" => 1,
            "s" | "sec" | "second" | "seconds" | "сек" | "секунда" | "секунду" | "секунды"
            | "секунд" => 1000,
            "min" | "minute" | "minutes" | "мин" | "минута" | "минуту" | "минуты" | "минут" => {
                60_000
            }
            "hour" | "hours" | "час" | "часа" | "часов" => 3_600_000,
            _ => return None,
        };
        n.checked_mul(scale)
    });
    let first = delays.next()?;
    delays.next().is_none().then_some(first)
}

fn startup(quote: &str) -> bool {
    mentions(
        quote,
        &[
            "startup",
            "at launch",
            "on launch",
            "on start",
            "at start",
            "always",
            "it starts",
            "start it",
            "всегда",
            "при запуске",
            "со старта",
        ],
    ) || (mentions(quote, &["goof", "гуф"])
        && mentions(quote, &["start", "launch", "open", "запуск", "старт"]))
}

pub(super) fn check_stop_input(message: &str, input: Option<&Input>) -> bool {
    if !mentions(
        message,
        &["countdown", "timer", "таймер", "отсчёт", "отсчет"],
    ) || !mentions(
        message,
        &[
            "at zero",
            "at 0",
            "hits zero",
            "gets to zero",
            "gets to 0",
            "goes to zero",
            "goes to 0",
            "drops to zero",
            "drops to 0",
            "reaches zero",
            "runs out",
            "expires",
            "hits 0",
            "reaches 0",
            "when the timer ends",
            "when the countdown ends",
            "до нуля",
            "на нуле",
            "при нуле",
            "на ноль",
            "дойдёт до 0",
            "дойдет до 0",
            "истеч",
            "закончится",
        ],
    ) {
        return true;
    }
    match input {
        Some(Input::Clock(ms)) => cited_delay(message).is_none_or(|delay| *ms == delay),
        _ => false,
    }
}

// An example phrase, a trigger or a negated instruction is not a request to stop the broadcast.
pub(super) fn stream_stop(turns: &[Value], quote: &str) -> bool {
    let Some(turn) = turns
        .iter()
        .rev()
        .find(|turn| user_sources(turn).any(|s| s.contains(quote)))
    else {
        return false;
    };
    if !turn["choiceIndex"].is_null() || turn["narrowed"] == true {
        return false;
    }
    let Some((before, _)) = turn["text"].as_str().and_then(|s| s.rsplit_once(quote)) else {
        return false;
    };
    let quote = quote.to_lowercase();
    let boundary = ['.', '!', '?', ';', '\n'];
    let verbs = [
        "end ",
        "stop ",
        "cut off ",
        "заверш",
        "останов",
        "выключ",
        "закончи",
    ];
    verbs.iter().any(|verb| {
        quote.match_indices(verb).any(|(i, _)| {
            if quote[..i].ends_with(char::is_alphabetic) {
                return false;
            }
            let prefix = format!("{before}{}", &quote[..i]).to_lowercase();
            let clause = prefix.rsplit(boundary).next().unwrap_or_default();
            if clause.matches(['"', '“', '”', '«', '»', '`']).count() % 2 != 0
                || clause.trim_end().ends_with(['\'', '‘'])
                || clause.split_whitespace().any(|word| {
                    matches!(
                        word,
                        "not" | "don't" | "don’t" | "never" | "without" | "не" | "без"
                    )
                })
            {
                return false;
            }
            let skip = if *verb == "cut off " { 2 } else { 1 };
            let target = quote[i..]
                .split_whitespace()
                .skip(skip)
                .find(|word| {
                    !matches!(
                        *word,
                        "my" | "the"
                            | "our"
                            | "this"
                            | "live"
                            | "obs"
                            | "twitch"
                            | "мой"
                            | "мою"
                            | "наш"
                            | "этот"
                            | "эту"
                    )
                })
                .unwrap_or_default();
            matches!(
                target.trim_end_matches(|c: char| !c.is_alphabetic()),
                "stream"
                    | "streaming"
                    | "broadcast"
                    | "livestream"
                    | "эфир"
                    | "стрим"
                    | "трансляцию"
            )
        })
    })
}

pub(super) fn claimed_input(
    entry: &Selection,
    turns: &[Value],
    line: Option<&str>,
) -> Option<Input> {
    let value = entry.value.trim();
    let message = source_text(turns, &entry.quote);
    if message.is_empty() || entry.quote.trim().is_empty() {
        return None;
    }
    // A phrase like “say !go” can include a command without making it a trigger.
    let masked;
    let source = if let Some(line) = line.filter(|s| !s.is_empty() && message.contains(*s)) {
        masked = message.replacen(line, " ", 1);
        if !masked.contains(&entry.quote) && line.contains(&entry.quote) {
            return None;
        }
        masked.as_str()
    } else {
        message
    };
    let rejected = [
        "not a",
        "not the",
        "without a",
        "without the",
        "don’t use",
        "don't use",
        "не надо",
        "не через",
        "без",
    ];
    if let Some((before, _)) = source.rsplit_once(&entry.quote) {
        let prefix = before.trim_end().to_lowercase();
        if rejected.iter().any(|negation| prefix.ends_with(negation)) {
            return None;
        }
    }
    let button = [
        "button",
        "press",
        "click",
        "studio",
        "manual",
        "tap",
        "hit ",
        "i give out",
        "i award",
        "начисляю",
        "panel",
        "кноп",
        "наж",
        "вручную",
        "студ",
        "панел",
    ];
    let chat = [
        "chat",
        "message",
        "types ",
        "command",
        "чат",
        "сообщен",
        "пишут",
        "команд",
    ];
    match entry.kind.as_str() {
        "button"
            if short(value, 60)
                && mentions(source, &button)
                && !mentions(
                    source,
                    &[
                        "without any manual",
                        "without a button",
                        "no button",
                        "not a button",
                        "not the button",
                        "don’t press",
                        "don't press",
                        "не кноп",
                        "no manual",
                        "без кноп",
                        "без ручн",
                    ],
                ) =>
        {
            Some(Input::Button(value.to_owned()))
        }
        "chat" | "command"
            if (value.is_empty() || short(value, 160))
                && (mentions(source, &chat) || value.starts_with('!'))
                && !mentions(
                    source,
                    &[
                        "no chat",
                        "without chat",
                        "not chat",
                        "no command",
                        "not the command",
                        "не через чат",
                        "без чат",
                        "не из чат",
                    ],
                )
                && literal_message(source, value) =>
        {
            if entry.kind == "command" {
                return (short(value, 60) && !value.contains(char::is_whitespace))
                    .then(|| Input::Command(value.to_owned()));
            }
            Some(Input::Chat(value.to_owned()))
        }
        "event" if notification_in(value, &entry.quote) => Some(Input::Event(value.to_owned())),
        "clock"
            if cited_delay(&entry.quote).is_some()
                || mentions(
                    source,
                    &[
                        "second",
                        "minute",
                        "hour",
                        "timer",
                        "clock",
                        "сек",
                        "минут",
                        "таймер",
                        "час",
                    ],
                ) =>
        {
            value
                .parse()
                .ok()
                .filter(|n| (1..=86400000).contains(n))
                .map(Input::Clock)
        }
        "start" if startup(&entry.quote) => Some(Input::Start),
        _ => None,
    }
}

pub(super) const SYNTHESIS: &[&str] = &[
    "text-to-speech",
    "text to speech",
    "tts",
    "synthesized voice",
    "speech synthesis",
    "синтез речи",
    "синтеза речи",
    "синтезу речи",
    "синтезированной речью",
    "синтезировать речь",
    "синтезом речи",
    "синтезатор",
    "ттс",
];
pub(super) const RECORDING: &[&str] = &[
    "recording",
    "recorded",
    "audio clip",
    "sound clip",
    "voice clip",
    "uploaded",
    "my clip",
    "my file",
    "запись",
    "записи",
    "записан",
    "записал",
    "мою запись",
    "аудиофайл",
    "мой клип",
];

// An explicit retraction takes precedence over a source named in an earlier turn.
pub(super) enum Source<'a> {
    Chosen {
        value: Effect,
        quote: &'a str,
        replaces: bool,
    },
    Undecided,
}

fn rejected_source(prefix: &str) -> bool {
    let mut words = prefix.split_whitespace().rev().skip_while(|word| {
        matches!(
            *word,
            "a" | "an"
                | "the"
                | "any"
                | "my"
                | "own"
                | "uploaded"
                | "recorded"
                | "мою"
                | "мой"
                | "моей"
                | "свою"
                | "своей"
        )
    });
    let negative = |word| {
        matches!(
            word,
            "no" | "not" | "don't" | "don’t" | "without" | "never" | "не" | "без"
        )
    };
    match words.next() {
        Some("of") => words.next() == Some("instead"),
        Some("than") => words.next() == Some("rather"),
        Some("from") => matches!(
            words.next(),
            Some("switch" | "change" | "swap" | "switching")
        ),
        Some("replace" | "вместо" | "замени") => true,
        Some(
            "use" | "using" | "want" | "play" | "via" | "with" | "надо" | "используй" | "через",
        ) => words.next().is_some_and(negative),
        Some(word) => negative(word),
        None => false,
    }
}

pub(super) fn source_choice<'a>(message: &'a str, line: Option<&str>) -> Option<Source<'a>> {
    let lower = message.to_lowercase();
    let mut mentioned = false;
    let mut replaces = false;
    let mut find = |terms: &[&str]| {
        terms.iter().find_map(|term| {
            lower.match_indices(term).find_map(|(i, needle)| {
                let prefix = &lower[..i];
                let end = i + needle.len();
                let text = message.get(i..end).filter(|s| s.to_lowercase() == needle)?;
                if prefix.ends_with(char::is_alphanumeric)
                    || (matches!(*term, "tts" | "ттс")
                        && lower[end..].starts_with(char::is_alphanumeric))
                    || line.filter(|s| !s.is_empty()).is_some_and(|s| {
                        message
                            .match_indices(s)
                            .any(|(at, _)| at <= i && end <= at + s.len())
                    })
                {
                    return None;
                }
                mentioned = true;
                if rejected_source(prefix) {
                    replaces = true;
                    return None;
                }
                Some(text)
            })
        })
    };
    let tts = find(SYNTHESIS);
    let clip = find(RECORDING);
    if !mentioned {
        return None;
    }
    // A polite build request can end in “?” without asking which source to pick.
    let request = [
        "could you make ",
        "can you make ",
        "would you make ",
        "can you build ",
        "could you build ",
        "можешь сделать ",
        "можно сделать ",
    ]
    .iter()
    .any(|prefix| lower.trim_start().starts_with(prefix));
    let question = !request && message.trim_end().ends_with('?');
    Some(match (tts, clip, question) {
        (Some(quote), None, false) => Source::Chosen {
            value: Effect::Speech(String::new()),
            quote,
            replaces,
        },
        (None, Some(quote), false) => Source::Chosen {
            value: Effect::Clip,
            quote,
            replaces,
        },
        _ => Source::Undecided,
    })
}

pub(super) fn extra_rule(message: &str, line: &str) -> bool {
    let rest = if line.is_empty() {
        message.to_owned()
    } else {
        message.replace(line, " ")
    };
    mentions(
        &rest,
        &[
            "cooldown",
            "wait for ",
            "wait until",
            "only for moderators",
            "only for subscribers",
            "mods only",
            "subscribers only",
            "every other",
            "only if ",
            "only after ",
            "only once every",
            "только если ",
            "только после ",
            "twice",
            "дважды",
            "два раза",
            "at most ",
            "once per stream",
            "once per viewer",
            "once per user",
            "only the first",
            "first time only",
            "раз за стрим",
            "только перв",
            "once per minute",
            "once per hour",
            "задержк",
            "кулдаун",
            "только для модератор",
            "только для подписчик",
            "не чаще",
            "раз в минут",
        ],
    ) || (mentions(&rest, &["second", "minute", "секунд", "минут"])
        && mentions(
            &rest,
            &[
                "after ",
                "wait ",
                "delay",
                "have passed",
                "ignore ",
                "игнорир",
                "within ",
                "через ",
                "подожди",
            ],
        ))
}
