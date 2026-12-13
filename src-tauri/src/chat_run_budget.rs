//! Run-budget v1 validation at Chat's native boundary. Preferences are requests;
//! only a settled runtime receipt can authorize a persisted continuation.
use serde::Deserialize;
use serde_json::{json, Value};

/// Shown where a Coven too old for run budgets stops a Coven Code send.
pub(super) const COVEN_OUTDATED: &str = "This version of Coven can't give Coven Code chats a model-round allowance, so no message was started. Quit and reopen Coven Chat, then choose Update Coven.";

/// Whether `coven adapter list --json` declares run-budget v1 for Coven Code.
/// Coven 0.4.10, which Chat v0.1.3 installed, lists Coven Code without it.
pub(super) fn takes_budgets(adapters: &Value) -> bool {
    adapters
        .as_array()
        .and_then(|rows| rows.iter().find(|row| row["id"] == "coven-code"))
        .is_some_and(|row| {
            row["run_budget"]["version"] == 1 && row["run_budget"]["flag"] == "--max-turns"
        })
}

pub(super) fn require_adapter(adapters: &Value) -> Result<(), String> {
    if takes_budgets(adapters) {
        Ok(())
    } else {
        Err(COVEN_OUTDATED.into())
    }
}

/// What Coven prints, before it records or starts anything, when a message
/// with an allowance would resume an engine history it never saw under
/// run-budget v1. Every Coven Code chat that Chat v0.1.3 or earlier started is
/// one. Coven resumes such a history only without an allowance.
const UNOBSERVED_HISTORY: &[u8] = b"Error: Saved engine continuation is unconfirmed or unavailable; unfinished work cannot be replayed as a new conversation.";

/// Match the complete CLI diagnostic, before any sanitizing for display.
/// Only a normally exited command with a validated stream can authorize a retry.
pub(super) fn refused_unobserved(stderr: &[u8], exit_code: Option<i32>) -> bool {
    let line = stderr
        .strip_suffix(b"\r\n")
        .or_else(|| stderr.strip_suffix(b"\n"))
        .unwrap_or(stderr);
    exit_code == Some(1) && line == UNOBSERVED_HISTORY
}

/// The same command without its `--max-turns` pair. The prompt always follows
/// `--`, so text in it that looks like the flag is left alone.
pub(super) fn without_budget(args: &[String]) -> Vec<String> {
    let end = args
        .iter()
        .position(|arg| arg == "--")
        .unwrap_or(args.len());
    match args[..end].iter().position(|arg| arg == "--max-turns") {
        Some(flag) if flag + 1 < end => [&args[..flag], &args[flag + 2..]].concat(),
        _ => args.to_vec(),
    }
}

/// Chat's record that this message ran without an allowance, because its chat
/// started before Coven could count model rounds.
pub(crate) const UNBUDGETED_SOURCE: &str = "chat-unbudgeted";

pub(super) fn unbudgeted(ledger: &str) -> Value {
    json!({
        "type": "system", "subtype": "run_budget", "source": UNBUDGETED_SOURCE,
        "session_id": ledger,
    })
}

#[derive(Deserialize)]
struct Applied {
    max_turns: std::num::NonZeroU32,
    consumed: u32,
    source: String,
}

#[derive(Deserialize)]
struct Continuation {
    session_id: String,
    resumable: bool,
}

#[derive(Deserialize)]
struct Receipt {
    run_budget_version: u8,
    session_id: String,
    harness_session_id: String,
    turn_budget: Applied,
    num_turns: u32,
    is_error: bool,
    outcome: Option<String>,
    continuation: Continuation,
    // The final Coven result is emitted after its process supervisor settles.
    // An earlier native engine result has no duration_ms.
    duration_ms: u64,
}

pub(super) fn settle(
    event: &Value,
    ledger: &str,
    requested: u32,
    exit_code: Option<i32>,
) -> Result<Value, String> {
    let receipt: Receipt = serde_json::from_value(event.clone()).map_err(|_| {
        "Coven did not confirm the applied model-round budget and saved history.".to_string()
    })?;
    let exhausted = receipt.outcome.as_deref() == Some("turn_budget_exhausted");
    if event["type"] != "result"
        || receipt.run_budget_version != 1
        || receipt.session_id != ledger
        || receipt.turn_budget.max_turns.get() != requested
        || receipt.turn_budget.source != "explicit"
        || receipt.turn_budget.consumed > requested
        || receipt.num_turns != receipt.turn_budget.consumed
        || receipt.harness_session_id.is_empty()
        || receipt.harness_session_id.len() > 4096
        || receipt.continuation.session_id != receipt.harness_session_id
        || (exhausted && (!receipt.is_error || receipt.turn_budget.consumed != requested))
    {
        return Err("Coven returned mismatched run-budget or continuation evidence. Work is unfinished; reload the chat before continuing.".into());
    }
    let settled = exit_code == Some(0) || (exhausted && exit_code == Some(1));
    Ok(json!({
        "type": "system", "subtype": "run_budget", "source": "chat-run-budget",
        "session_id": ledger, "harness_session_id": receipt.harness_session_id,
        "run_budget_version": 1, "num_turns": receipt.num_turns,
        "turn_budget": {"max_turns": requested, "consumed": receipt.turn_budget.consumed, "source": receipt.turn_budget.source},
        "continuation": {"session_id": receipt.continuation.session_id, "resumable": settled && receipt.continuation.resumable},
        "is_error": receipt.is_error, "outcome": receipt.outcome,
        "settled": settled, "duration_ms": receipt.duration_ms,
        "process_exit_code": exit_code,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn receipt() -> Value {
        json!({"type":"result","run_budget_version":1,"session_id":"ledger","harness_session_id":"engine",
            "num_turns":10,"is_error":true,"outcome":"turn_budget_exhausted","duration_ms":1,
            "turn_budget":{"max_turns":10,"source":"explicit","consumed":10},
            "continuation":{"session_id":"engine","resumable":true}})
    }
    #[test]
    fn continuation_requires_final_receipt_and_expected_process_settlement() {
        for exit in [None, Some(0), Some(1), Some(7)] {
            assert_eq!(
                settle(&receipt(), "ledger", 10, exit).unwrap()["process_exit_code"],
                json!(exit)
            );
        }
        assert_eq!(
            settle(&receipt(), "ledger", 10, Some(1)).unwrap()["continuation"]["resumable"],
            true
        );
        for exit in [None, Some(7)] {
            assert_eq!(
                settle(&receipt(), "ledger", 10, exit).unwrap()["continuation"]["resumable"],
                false
            );
        }
        let mut early = receipt();
        early.as_object_mut().unwrap().remove("duration_ms");
        assert!(settle(&early, "ledger", 10, Some(0)).is_err());
        assert!(settle(&receipt(), "another-ledger", 10, Some(0)).is_err());
        assert!(settle(&receipt(), "ledger", 50, Some(0)).is_err());
    }
    #[test]
    fn capability_is_declared_instead_of_inferred_from_version() {
        assert!(require_adapter(&json!([{"id":"coven-code","version":"999.0.0"}])).is_err());
        assert!(require_adapter(
            &json!([{"id":"coven-code","run_budget":{"version":1,"flag":"--max-turns"}}])
        )
        .is_ok());
        assert!(require_adapter(
            &json!([{"id":"claude","run_budget":{"version":1,"flag":"--max-turns"}}])
        )
        .is_err());
    }
    #[test]
    fn coven_from_chat_v013_cannot_take_budgets() {
        // `coven adapter list --json` from the published Coven 0.4.10, trimmed.
        let v0_4_10 = json!([
            {"id":"codex","label":"Codex","available":true,"source":"bundled"},
            {"id":"coven-code","label":"Coven Code","executable":"coven-code","available":true,
             "capabilities":{"stream":true,"preassigned_session_id":true,"think":true,"speed":true},
             "source":"bundled"}
        ]);
        assert!(!takes_budgets(&v0_4_10));
        assert_eq!(require_adapter(&v0_4_10), Err(COVEN_OUTDATED.to_owned()));
        assert!(COVEN_OUTDATED.contains("choose Update Coven"));
        // What a Coven with run budgets (coven#1797) declares.
        assert!(takes_budgets(&json!([
            {"id":"coven-code","run_budget":{"version":1,"flag":"--max-turns"}}
        ])));
        assert!(!takes_budgets(&json!({"id":"coven-code"})));
        assert!(!takes_budgets(&json!([
            {"id":"coven-code","run_budget":{"version":2,"flag":"--max-turns"}}
        ])));
    }

    #[test]
    fn a_coven_that_lists_no_coven_code_adapter_counts_as_outdated() {
        // #839: a Coven that has retired the engine lists no Coven Code row.
        // Chat reads that as a Coven too old for budgets, so setup offers
        // Update Coven and no chat opens, whatever the other adapters declare.
        let engine_free = json!([
            {"id":"codex","run_budget":{"version":1,"flag":"--max-turns"}},
            {"id":"claude","run_budget":{"version":1,"flag":"--max-turns"}}
        ]);
        assert!(!takes_budgets(&engine_free));
        assert_eq!(
            require_adapter(&engine_free),
            Err(COVEN_OUTDATED.to_owned())
        );
    }

    #[test]
    fn only_coven_s_refusal_of_an_unobserved_history_drops_the_allowance() {
        // A failed, timed-out or truncated stream can carry the very same stderr.
        let refusal = "Error: Saved engine continuation is unconfirmed or unavailable; unfinished work cannot be replayed as a new conversation.";
        for ending in ["", "\n", "\r\n"] {
            assert!(refused_unobserved(
                format!("{refusal}{ending}").as_bytes(),
                Some(1)
            ));
        }
        for status in [None, Some(0), Some(2)] {
            assert!(!refused_unobserved(refusal.as_bytes(), status));
        }
        for other in [
            "",
            "Error: The latest engine history was not confirmed saved, or is still running; continuation is unavailable.",
            "Error: Saved engine continuation is unconfirmed or unavailable",
            &format!("warning: {refusal}"),
            &format!("{refusal}\nsecond error"),
            &format!("{refusal}\0"),
        ] {
            assert!(!refused_unobserved(other.as_bytes(), Some(1)));
        }

        let args: Vec<String> = [
            "run",
            "coven-code",
            "--max-turns",
            "50",
            "--continue",
            "s",
            "--",
            "--max-turns 9",
        ]
        .map(String::from)
        .into();
        assert_eq!(
            without_budget(&args),
            [
                "run",
                "coven-code",
                "--continue",
                "s",
                "--",
                "--max-turns 9"
            ]
            .map(String::from)
        );
        // Only a flag before the prompt counts; the prompt is never rewritten.
        let prompt_only: Vec<String> = ["run", "coven-code", "--", "--max-turns", "5"]
            .map(String::from)
            .into();
        assert_eq!(without_budget(&prompt_only), prompt_only);
        assert_eq!(
            unbudgeted("ledger"),
            json!({"type":"system","subtype":"run_budget","source":"chat-unbudgeted","session_id":"ledger"})
        );
    }
}
