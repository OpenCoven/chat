//! Suggestions are derived from literal evidence. Only a person can promote
//! one to durable knowledge. Repository mentions never change the workspace.
use std::collections::BTreeSet;

pub(super) fn suggestion(text: &str, role: &str) -> Option<&'static str> {
    let lower = text
        .trim()
        .chars()
        .take(256)
        .collect::<String>()
        .to_lowercase();
    let choices: &[(&str, &[&str])] = &[
        (
            "Decision",
            &["we decided ", "decision: ", "we chose ", "i decided "],
        ),
        (
            "Preference",
            &["i prefer ", "my preference is ", "please always "],
        ),
        (
            "Constraint",
            &["we must ", "must not ", "do not ", "never "],
        ),
        ("Commitment", &["i will ", "we will ", "i'll "]),
        ("Solution", &["the fix was ", "solution: ", "resolved by "]),
        ("Fact", &["project fact: ", "the repository is "]),
        ("Question", &["open question: ", "unresolved: "]),
    ];
    choices.iter().find_map(|(kind, prefixes)| {
        ((*kind != "Preference" || role == "user") && prefixes.iter().any(|p| lower.starts_with(p)))
            .then_some(*kind)
    })
}

pub(super) fn projects(text: &str) -> BTreeSet<String> {
    text.split_whitespace()
        .filter_map(|token| {
            let token = token.trim_matches(|c: char| {
                matches!(c, '<' | '>' | '(' | ')' | ',' | '.' | '`' | '"' | '\'')
            });
            let name = if let Some(path) = token.strip_prefix("https://github.com/") {
                path.split('/').take(2).collect::<Vec<_>>().join("/")
            } else {
                token.trim_start_matches('@').to_owned()
            };
            let name = name.trim_end_matches(".git");
            let (owner, repo) = name.split_once('/')?;
            if owner.is_empty()
                || repo.is_empty()
                || owner.len() > 39
                || repo.len() > 100
                || !owner
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-')
                || !repo
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
            {
                return None;
            }
            Some(name.to_ascii_lowercase())
        })
        .take(12)
        .collect()
}

pub(super) fn topics(text: &str) -> BTreeSet<String> {
    const STOP:&str="about after again also always been before being build could decided decision does doing don't find first from have here into just keep like make must need only original please should some than that their them then there these they this turn using want were what when where which will with would your";
    let mut words = std::collections::BTreeMap::<String, usize>::new();
    for word in text
        .split(|c: char| !c.is_alphanumeric() && c != '-')
        .take(500)
    {
        if !(4..=40).contains(&word.len()) || !word.chars().any(char::is_alphabetic) {
            continue;
        }
        let key = word.to_lowercase();
        if STOP.split_whitespace().any(|s| s == key) {
            continue;
        }
        let weight = if word.contains('-') || word.chars().skip(1).any(char::is_uppercase) {
            3
        } else {
            1
        };
        *words.entry(key).or_default() += weight;
    }
    let mut list: Vec<_> = words.into_iter().collect();
    list.sort_by_key(|(word, n)| std::cmp::Reverse((*n, word.len())));
    list.into_iter().take(3).map(|(word, _)| word).collect()
}
