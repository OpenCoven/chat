use std::{
    cell::Cell,
    fmt,
    io::{self, BufReader, Read, Write},
    process::Command,
    sync::atomic::AtomicBool,
    thread,
};

use serde::{
    de::{self, DeserializeSeed, IgnoredAny, MapAccess, SeqAccess, Visitor},
    Deserializer as _,
};
use serde_json::Value;

use super::{execute_command_output, prepare_runtime_command, OUTPUT_LIMIT, READ_TIMEOUT};

const CLOSED: &str = "Coven session listing reader closed.";
const INVALID: &str = "Coven returned invalid sessions.";
const OVERSIZED: &str = "A Coven session record exceeded the local safety limit.";

pub(super) fn read(
    retain: impl FnMut(&Value) -> Result<bool, String> + Send,
) -> Result<Value, String> {
    read_with_program(None, retain)
}

pub(super) fn read_with_program(
    program: Option<&std::path::Path>,
    retain: impl FnMut(&Value) -> Result<bool, String> + Send,
) -> Result<Value, String> {
    let args = ["sessions", "--all", "--json"].map(str::to_owned);
    let command = match program {
        Some(path) => super::prepare_selected_command(path, &args, None, None)?,
        None => prepare_runtime_command(&args, None, None)?,
    };
    read_command(command, retain).map(|sessions| {
        Value::Object(
            [("sessions".into(), Value::Array(sessions))]
                .into_iter()
                .collect(),
        )
    })
}

fn read_command(
    command: Command,
    mut retain: impl FnMut(&Value) -> Result<bool, String> + Send,
) -> Result<Vec<Value>, String> {
    let (reader, mut writer) =
        super::child_env::pipe().map_err(|_| "Cannot open Coven session listing.")?;
    thread::scope(|scope| {
        let parser = thread::Builder::new()
            .spawn_scoped(scope, move || parse(BufReader::new(reader), &mut retain))
            .map_err(|_| "Cannot start Coven session listing reader.")?;
        let execution = execute_command_output(
            command,
            &AtomicBool::new(false),
            READ_TIMEOUT,
            None,
            None,
            |bytes| writer.write_all(bytes).map_err(|_| CLOSED.to_owned()),
        );
        drop(writer);
        let listing = parser.join().map_err(|_| CLOSED)?;
        match execution {
            Err(error) if error != CLOSED => Err(error),
            result => {
                let sessions = listing?;
                result?;
                Ok(sessions)
            }
        }
    })
}

fn parse(
    reader: impl Read,
    retain: &mut dyn FnMut(&Value) -> Result<bool, String>,
) -> Result<Vec<Value>, String> {
    let remaining = Cell::new(OUTPUT_LIMIT);
    let exceeded = Cell::new(false);
    let mut reader = serde_json::Deserializer::from_reader(RecordReader {
        reader,
        remaining: &remaining,
        exceeded: &exceeded,
    });
    let mut selection_error = None;
    let parsed = reader
        .deserialize_map(Ledger {
            remaining: &remaining,
            retain,
            selection_error: &mut selection_error,
        })
        .and_then(|sessions| {
            reader.end()?;
            Ok(sessions)
        });
    parsed.map_err(|_| {
        if exceeded.get() {
            OVERSIZED.to_owned()
        } else {
            selection_error.unwrap_or_else(|| INVALID.to_owned())
        }
    })
}

// serde_json reads through the meter one byte at a time. Buffer the pipe
// underneath it and reset the budget after each completed array element.
struct RecordReader<'a, R> {
    reader: R,
    remaining: &'a Cell<usize>,
    exceeded: &'a Cell<bool>,
}

impl<R: Read> Read for RecordReader<'_, R> {
    fn read(&mut self, output: &mut [u8]) -> io::Result<usize> {
        if output.is_empty() {
            return Ok(0);
        }
        let allowed = self.remaining.get().min(output.len());
        if allowed == 0 {
            if self.reader.read(&mut output[..1])? == 0 {
                return Ok(0);
            }
            self.exceeded.set(true);
            return Err(io::Error::other(OVERSIZED));
        }
        let read = self.reader.read(&mut output[..allowed])?;
        self.remaining.set(self.remaining.get() - read);
        Ok(read)
    }
}

struct Ledger<'a> {
    remaining: &'a Cell<usize>,
    retain: &'a mut dyn FnMut(&Value) -> Result<bool, String>,
    selection_error: &'a mut Option<String>,
}

impl<'de> DeserializeSeed<'de> for Ledger<'_> {
    type Value = Vec<Value>;

    fn deserialize<D: de::Deserializer<'de>>(
        self,
        deserializer: D,
    ) -> Result<Self::Value, D::Error> {
        deserializer.deserialize_seq(self)
    }
}

impl<'de> Visitor<'de> for Ledger<'_> {
    type Value = Vec<Value>;

    fn expecting(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("an object containing a sessions array")
    }

    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
        let mut sessions = None;
        while let Some(key) = map.next_key::<String>()? {
            if key == "sessions" {
                if sessions.is_some() {
                    return Err(de::Error::duplicate_field("sessions"));
                }
                sessions = Some(map.next_value_seed(Ledger {
                    remaining: self.remaining,
                    retain: &mut *self.retain,
                    selection_error: &mut *self.selection_error,
                })?);
            } else {
                map.next_value::<IgnoredAny>()?;
            }
        }
        sessions.ok_or_else(|| de::Error::missing_field("sessions"))
    }

    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
        let mut sessions = Vec::new();
        while let Some(session) = seq.next_element::<Value>()? {
            self.remaining.set(OUTPUT_LIMIT);
            match (self.retain)(&session) {
                Ok(true) => sessions.push(session),
                Ok(false) => {}
                Err(error) => {
                    *self.selection_error = Some(error);
                    return Err(de::Error::custom(INVALID));
                }
            }
        }
        Ok(sessions)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[cfg(unix)]
    #[test]
    fn reads_past_the_old_aggregate_limit_and_preserves_the_tail() {
        let unused = json!({"id":"unrelated","title":"x".repeat(1024 * 1024)}).to_string();
        let kept = json!({"id":"archived","archived_at":"2026-12-09"});
        let input = format!(r#"{{"sessions":[{}{}]}}"#, (unused + ",").repeat(17), kept);
        assert!(input.len() > 16 * 1024 * 1024);
        let path = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        std::fs::write(&path, input).unwrap();
        let mut command = Command::new("/bin/cat");
        command.arg(&path);
        let sessions = read_command(command, |row| Ok(row["id"] == "archived"));
        std::fs::remove_file(path).unwrap();
        assert_eq!(sessions.unwrap(), vec![kept]);
    }

    #[test]
    fn rejects_invalid_incomplete_and_oversized_output() {
        for malformed in [
            r#"{}"#,
            r#"{"sessions":{} }"#,
            r#"{"sessions":[],"sessions":[]}"#,
            r#"{"sessions":[{}"#,
            r#"{"sessions":[]} trailing"#,
        ] {
            assert_eq!(
                parse(malformed.as_bytes(), &mut |_| Ok(true)).unwrap_err(),
                INVALID
            );
        }
        let oversized = json!({"sessions":[{"id":"x".repeat(OUTPUT_LIMIT)}]}).to_string();
        assert_eq!(
            parse(oversized.as_bytes(), &mut |_| Ok(false)).unwrap_err(),
            OVERSIZED
        );
    }
}
