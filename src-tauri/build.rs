use std::{fs, path::Path};

const NATIVE_COMMANDS: &[&str] = &[
    "companion_status",
    "companion_enable",
    "companion_disable",
    "companion_forget",
    "companion_set_network",
    "companion_active_run",
    "coven_runtime_status",
    "coven_runtime_familiars",
    "coven_runtime_sessions",
    "coven_runtime_chat_lifecycle",
    "coven_runtime_read",
    "coven_runtime_recall",
    "coven_runtime_read_attachment",
    "coven_runtime_send",
    "coven_runtime_cancel",
    "coven_runtime_approvals",
    "coven_runtime_allow",
    "coven_runtime_decline",
    "coven_runtime_permission_log",
    "coven_runtime_handoffs",
    "mission_prepare",
    "mission_readable",
    "mission_list",
    "mission_remove",
    "mission_submit",
    "mission_get",
    "mission_cancel",
    "mission_watch",
    "mission_watch_stop",
    "coven_screen_connect",
    "coven_screen_send",
    "coven_screen_disconnect",
    "coven_screen_devices",
    "coven_screen_saved_devices",
    "coven_screen_credentials",
    "coven_screen_account",
    "coven_screen_sign_in",
    "coven_screen_cancel_sign_in",
    "coven_screen_sign_out",
    "coven_screen_subscription",
    "setup_check",
    "setup_run",
    "setup_cancel",
    "setup_create_familiar",
    "open_reviewed_link",
    "updater_check",
    "updater_install",
    "app_identity",
    "app_installation_id",
    "cave_read_discovery",
    "cave_cancel_operation",
    "cave_launch",
    "cave_health",
    "coven_health",
    "cave_pairing_create",
    "cave_pairing_poll",
    "cave_pairing_exchange",
    "cave_reset_pairing",
    "cave_credential_status",
    "cave_forget_credential",
    "cave_list_familiars",
    "cave_list_projects",
    "cave_list_conversations",
    "cave_get_conversation",
    "cave_list_conversation_messages",
    "cave_familiar_contract",
    "cave_familiar_analytics",
];

fn tauri_config_value<'a>(config: &'a serde_json::Value, key: &str) -> &'a str {
    config
        .get(key)
        .and_then(serde_json::Value::as_str)
        .unwrap_or_else(|| panic!("tauri.conf.json is missing a string {key:?}"))
}

fn prune_generated_desktop_schema() {
    let schema_path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("gen")
        .join("schemas")
        .join("desktop-schema.json");
    let Ok(contents) = fs::read_to_string(&schema_path) else {
        return;
    };
    let Ok(mut schema) = serde_json::from_str::<serde_json::Value>(&contents) else {
        return;
    };
    let Some(entries) = schema
        .pointer_mut("/definitions/Identifier/oneOf")
        .and_then(serde_json::Value::as_array_mut)
    else {
        return;
    };
    entries.retain(|entry| {
        let Some(permission) = entry.get("const").and_then(serde_json::Value::as_str) else {
            return true;
        };
        let Some((kind, command)) = permission.split_once('-') else {
            return true;
        };
        !matches!(kind, "allow" | "deny")
            || NATIVE_COMMANDS
                .iter()
                .any(|expected| command == expected.replace('_', "-"))
    });
    let serialized = serde_json::to_string_pretty(&schema)
        .expect("generated desktop schema should stay serializable");
    fs::write(schema_path, format!("{serialized}\n"))
        .expect("failed to update generated desktop schema permissions");
}

fn main() {
    println!("cargo:rerun-if-changed=tauri.conf.json");

    let config_path = Path::new(env!("CARGO_MANIFEST_DIR")).join("tauri.conf.json");
    let config = serde_json::from_str::<serde_json::Value>(
        &fs::read_to_string(&config_path).expect("failed to read tauri.conf.json"),
    )
    .expect("failed to parse tauri.conf.json");

    println!(
        "cargo:rustc-env=OPENCOVEN_PRODUCT_NAME={}",
        tauri_config_value(&config, "productName")
    );
    println!(
        "cargo:rustc-env=OPENCOVEN_APP_IDENTIFIER={}",
        tauri_config_value(&config, "identifier")
    );

    tauri_build::try_build(
        tauri_build::Attributes::new()
            .app_manifest(tauri_build::AppManifest::new().commands(NATIVE_COMMANDS)),
    )
    .expect("failed to run tauri-build");
    prune_generated_desktop_schema();
}
