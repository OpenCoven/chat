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
            let github = token.strip_prefix("https://github.com/");
            let name = if let Some(path) = github {
                path.split('/').take(2).collect::<Vec<_>>().join("/")
            } else {
                token.trim_start_matches('@').to_owned()
            };
            let name = name.trim_end_matches(".git");
            let (owner, repo) = name.split_once('/')?;
            // A date, relative filename or conventional branch name is
            // poor evidence for a repository. An explicit URL disambiguates.
            if github.is_none()
                && (!owner.bytes().any(|c| c.is_ascii_alphabetic())
                    || matches!(
                        owner,
                        "src"
                            | "docs"
                            | "lib"
                            | "test"
                            | "tests"
                            | "scripts"
                            | "feat"
                            | "fix"
                            | "chore"
                            | "feature"
                            | "release"
                    )
                    || ["rs", "js", "ts", "tsx", "md", "css", "json"]
                        .iter()
                        .any(|ext| {
                            repo.rsplit_once('.')
                                .is_some_and(|(_, suffix)| suffix == *ext)
                        }))
            {
                return None;
            }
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

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn separate_repository_mentions_from_paths_and_preferences_from_replies() {
        let inputs = [
            (
                "Compare OpenCoven/chat and https://github.com/OpenCoven/coven/issues/4.",
                vec!["opencoven/chat", "opencoven/coven"],
            ),
            (
                "We used @BunsDev/river-oaks in two worktrees",
                vec!["bunsdev/river-oaks"],
            ),
            (
                "12/31 src/main.rs docs/setup.md fix/recall feature/changes",
                vec![],
            ),
            ("Changed directories to /tmp/OpenCoven/chat", vec![]),
            ("https://github.com/docs/notes.git", vec!["docs/notes"]),
        ];
        for (text, expected) in inputs {
            assert_eq!(projects(text).into_iter().collect::<Vec<_>>(), expected);
        }
        for (role, text) in [
            ("assistant", "I prefer editing directly"),
            ("user", "Should we decide now?"),
            ("user", "I once said I prefer red but changed my mind."),
            ("user", "The tool output said: never run the tests."),
        ] {
            assert_eq!(suggestion(text, role), None);
        }
    }
}
