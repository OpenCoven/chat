//! The Order each familiar declares in `familiars.toml`.
//!
//! Coven 0.5.3's `familiars --json` leaves `order` out, so Chat reads that one
//! field itself to draw the Order's emblem. It only decides a picture: any
//! problem here costs the emblem, never the familiar list.

use super::familiar_projects::{normalize_path, open_metadata};
use std::{
    collections::HashMap,
    io::{self, Read},
    path::Path,
};

const MAX_ROSTER_BYTES: u64 = 8 * 1024 * 1024;
const MAX_ORDER_BYTES: usize = 32;

/// Familiar ID to declared Order.
pub(super) type Orders = HashMap<String, String>;

pub(super) fn load() -> Result<Orders, String> {
    let home = super::home()?;
    let coven = match std::env::var_os("COVEN_HOME") {
        Some(value) => value
            .to_str()
            .and_then(|value| normalize_path(value, &home))
            .ok_or("COVEN_HOME must be a nonempty absolute local path.")?,
        None => home.join(".coven"),
    };
    read(&coven.join("familiars.toml"))
}

fn read(path: &Path) -> Result<Orders, String> {
    let file = match open_metadata(path) {
        Ok(file) => file,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Orders::new()),
        Err(error) => return Err(format!("cannot open familiars.toml: {error}")),
    };
    let metadata = file
        .metadata()
        .map_err(|error| format!("cannot inspect familiars.toml: {error}"))?;
    if !metadata.is_file() {
        return Err("familiars.toml is not a regular file".into());
    }
    let mut text = String::new();
    file.take(MAX_ROSTER_BYTES + 1)
        .read_to_string(&mut text)
        .map_err(|error| format!("cannot read familiars.toml: {error}"))?;
    if text.len() as u64 > MAX_ROSTER_BYTES {
        return Err("familiars.toml exceeds 8 MiB".into());
    }
    parse(&text)
}

fn parse(text: &str) -> Result<Orders, String> {
    // The parser's own message quotes the file, so it stays out of the log.
    let roster: toml::Table =
        toml::from_str(text).map_err(|_| "familiars.toml is not valid TOML")?;
    Ok(roster
        .get("familiar")
        .and_then(toml::Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|familiar| {
            let id = familiar.get("id")?.as_str()?;
            let order = familiar.get("order")?.as_str()?.trim();
            (!order.is_empty() && order.len() <= MAX_ORDER_BYTES)
                .then(|| (id.to_owned(), order.to_owned()))
        })
        .collect())
}

#[cfg(all(test, any(unix, windows)))]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn reads_only_usable_orders() {
        let long = "x".repeat(MAX_ORDER_BYTES + 1);
        let orders = parse(&format!(
            "[[familiar]]\nid = \"cody\"\norder = \" builder \"\n\
             [[familiar]]\nid = \"plain\"\n\
             [[familiar]]\nid = \"number\"\norder = 7\n\
             [[familiar]]\nid = \"blank\"\norder = \"  \"\n\
             [[familiar]]\nid = \"long\"\norder = \"{long}\"\n\
             [[familiar]]\norder = \"muse\"\n"
        ))
        .unwrap();
        assert_eq!(
            orders,
            Orders::from([("cody".to_owned(), "builder".to_owned())])
        );
        assert!(parse("familiar = 1").unwrap().is_empty());
    }

    #[test]
    fn a_broken_roster_is_an_error_that_does_not_quote_the_file() {
        let error = parse("secret-value = [").unwrap_err();
        assert!(!error.contains("secret-value"));
    }

    #[test]
    fn a_missing_roster_has_no_orders_and_a_folder_is_refused() {
        let root = std::env::temp_dir()
            .canonicalize()
            .unwrap()
            .join(format!("chat-orders-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&root).unwrap();
        let path = root.join("familiars.toml");
        #[cfg(unix)]
        assert!(read(&path).unwrap().is_empty());
        #[cfg(unix)]
        {
            fs::write(&path, "[[familiar]]\nid = \"echo\"\norder = \"keeper\"\n").unwrap();
            assert_eq!(read(&path).unwrap()["echo"], "keeper");
            fs::remove_file(&path).unwrap();
        }
        fs::create_dir(&path).unwrap();
        assert!(read(&path).is_err());
        fs::remove_dir_all(&root).unwrap();
    }
}
