mod keys;
mod local_provider;
mod process;
#[cfg(test)]
mod process_tests;
mod title;
mod transcripts;
#[cfg(test)]
mod title_tests;
mod workspace_images;

use tauri::{AppHandle, Emitter, Manager, State};
use std::process::{Command, Stdio};
use std::io::{BufRead, BufReader, Read};
use std::path::PathBuf;
use std::sync::Arc;
use process::ProcessSlot;
use title::sanitize_title;

struct AppState {
    // Arc so the streaming thread can reclaim the child to read its exit status,
    // while `stop_agent` can still stop the same process.
    active_process: Arc<ProcessSlot>,
}

fn spawn_stdin_writer(mut stdin: std::process::ChildStdin, data: String) {
    std::thread::spawn(move || {
        use std::io::Write;
        if let Err(e) = stdin.write_all(data.as_bytes()) {
            log::debug!("sidecar stdin write failed: {}", e);
        }
    });
}

/// Variables the sidecar may inherit from the app's own environment. Anything
/// else (cloud credentials, tokens from a terminal launch) is left out: the
/// model-run code shares this process tree.
const PASSTHROUGH_VARS: &[&str] = &[
    "HOME", "USER", "LOGNAME", "SHELL", "TMPDIR", "TZ",
    "LANG", "LC_ALL", "LC_CTYPE", "LC_MESSAGES", "LC_NUMERIC", "LC_TIME",
    "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "ALL_PROXY",
    "http_proxy", "https_proxy", "no_proxy", "all_proxy",
    "SSL_CERT_FILE", "SSL_CERT_DIR", "NODE_EXTRA_CA_CERTS",
    "BUN_INSTALL", "ACIS_DEBUG_SESSIONS",
];

/// Model providers the app supports. Selectors for any other provider are
/// refused, so a key the user never entered here is never used.
const SUPPORTED_PROVIDERS: [&str; 5] = ["anthropic", "openai", "openrouter", "opencode-go", "local"];

/// Most of the conversation history sent with each request, in characters.
/// Older turns are dropped first.
const MAX_HISTORY_CHARS: usize = 60_000;

/// How long a non-streaming sidecar call (model list, title) may take.
const SIDECAR_CALL_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(30);

fn validate_model(model: &str) -> Result<(), String> {
    let model = model.trim();
    if model.is_empty() {
        return Err("No model selected. Pick a model first.".to_string());
    }
    let provider = model.split('/').next().unwrap_or_default();
    if !model.contains('/') || !SUPPORTED_PROVIDERS.contains(&provider) {
        return Err(format!("Unsupported model provider: {}", provider));
    }
    Ok(())
}

// Build an environment with expanded PATH so bun/uv work when launched from Applications
fn get_expanded_env() -> Vec<(String, String)> {
    let home = std::env::var("HOME").unwrap_or_else(|_| "/tmp".to_string());
    let current_path = std::env::var("PATH").unwrap_or_default();

    // Prepend common user bin paths that macOS GUI apps don't inherit
    let extra_paths = [
        format!("{}/.bun/bin", home),
        format!("{}/.local/bin", home),
        "/opt/homebrew/bin".to_string(),
        "/opt/homebrew/sbin".to_string(),
        "/usr/local/bin".to_string(),
    ];

    let new_path = extra_paths.join(":") + ":" + &current_path;

    let mut env: Vec<(String, String)> = std::env::vars()
        .filter(|(k, _)| PASSTHROUGH_VARS.contains(&k.as_str()))
        .collect();
    env.push(("PATH".to_string(), new_path));
    // Ensure BUN_INSTALL is set
    if !env.iter().any(|(k, _)| k == "BUN_INSTALL") {
        env.push(("BUN_INSTALL".to_string(), format!("{}/.bun", home)));
    }

    env
}

/// Locate the sidecar. Release builds use the bundled binary next to the app
/// executable (Tauri externalBin). Debug builds run the TypeScript source via bun.
fn resolve_sidecar() -> (String, Vec<String>) {
    if cfg!(debug_assertions) {
        let sidecar_main = concat!(env!("CARGO_MANIFEST_DIR"), "/../sidecar/src/main.ts");
        ("bun".to_string(), vec!["run".to_string(), sidecar_main.to_string()])
    } else {
        let exe_dir = std::env::current_exe()
            .ok()
            .and_then(|p| p.parent().map(|d| d.to_path_buf()))
            .unwrap_or_default();
        (exe_dir.join("pi-sidecar").to_string_lossy().to_string(), vec![])
    }
}

/// Environment for the sidecar: an allow-listed base, expanded PATH (so
/// bun/uv resolve in dev), workspace/data dirs and bundled resources.
/// API keys are NOT here: they go over stdin (see `stdin_envelope`), because
/// any process of the same user can read another process's launch
/// environment, and the sidecar's descendants run model-written code.
fn sidecar_env(app: &AppHandle) -> Vec<(String, String)> {
    let mut env = get_expanded_env();

    crate::local_provider::migrate_legacy_for_app(app);
    if let Ok(data_dir) = app.path().app_data_dir() {
        let sidecar_data_dir = data_dir.join("sidecar");
        env.push(("ACIS_DATA_DIR".into(), sidecar_data_dir.to_string_lossy().into_owned()));
        env.push(("ACIS_WORKSPACE_DIR".into(), data_dir.join("workspace").to_string_lossy().into_owned()));
        env.push(("PI_CODING_AGENT_DIR".into(), sidecar_data_dir.join("pi-agent").to_string_lossy().into_owned()));
    }
    if let Ok(resource_dir) = app.path().resource_dir() {
        let uv = resource_dir.join("uv");
        if uv.exists() {
            env.push(("ACIS_UV_DIR".into(), uv.to_string_lossy().into()));
        }
        let skill = resource_dir.join("skills/acis-weather");
        if skill.exists() {
            env.push(("ACIS_SKILL_DIR".into(), skill.to_string_lossy().into()));
        }
    }
    if cfg!(debug_assertions) {
        let skill = concat!(env!("CARGO_MANIFEST_DIR"), "/../../skills/acis-weather");
        env.push(("ACIS_SKILL_DIR".into(), skill.to_string()));
    }
    env
}

/// JSON written to the sidecar's stdin for `--stdin-json`: the provider keys
/// from the Keychain plus the prompt. Keys must never be logged.
fn stdin_envelope(prompt: Option<&str>, system_prompt: Option<&str>) -> String {
    let keys: serde_json::Map<String, serde_json::Value> = crate::keys::collect_api_keys()
        .into_iter()
        .map(|(var, key)| (var, serde_json::Value::String(key)))
        .collect();
    serde_json::json!({
        "keys": keys,
        "prompt": prompt,
        "systemPrompt": system_prompt,
    })
    .to_string()
}

/// Run the sidecar to completion with a time limit, off the async runtime.
/// Returns (success, stdout, stderr).
async fn run_sidecar_call(
    app: &AppHandle,
    extra_args: Vec<String>,
    stdin_data: String,
    label: &'static str,
) -> Result<(bool, Option<i32>, String, String), String> {
    let (prog, mut args) = resolve_sidecar();
    args.extend(extra_args);
    let env = sidecar_env(app);
    tauri::async_runtime::spawn_blocking(move || {
        let mut child = Command::new(&prog)
            .args(&args)
            .envs(env)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| {
                let msg = format!("Failed to start the model helper: {}", e);
                log::error!("{}: {}", label, msg);
                msg
            })?;
        let stdin_pipe = child.stdin.take().ok_or("Failed to capture stdin")?;
        let stdout_pipe = child.stdout.take().ok_or("Failed to capture stdout")?;
        let stderr_pipe = child.stderr.take().ok_or("Failed to capture stderr")?;
        spawn_stdin_writer(stdin_pipe, stdin_data);
        let stdout_handle = std::thread::spawn(move || {
            let mut buf = String::new();
            let _ = BufReader::new(stdout_pipe).read_to_string(&mut buf);
            buf
        });
        let stderr_handle = std::thread::spawn(move || {
            let mut buf = String::new();
            let _ = BufReader::new(stderr_pipe).read_to_string(&mut buf);
            buf
        });
        let deadline = std::time::Instant::now() + SIDECAR_CALL_TIMEOUT;
        let status = loop {
            match child.try_wait() {
                Ok(Some(status)) => break status,
                Ok(None) => {
                    if std::time::Instant::now() >= deadline {
                        process::terminate_and_reap(child);
                        let _ = stdout_handle.join();
                        let _ = stderr_handle.join();
                        log::error!("{}: timed out", label);
                        return Err(format!("{} timed out", label));
                    }
                    std::thread::sleep(std::time::Duration::from_millis(50));
                }
                Err(e) => {
                    process::terminate_and_reap(child);
                    return Err(format!("Failed to wait for {}: {}", label, e));
                }
            }
        };
        let stdout = stdout_handle.join().unwrap_or_default();
        let stderr = stderr_handle.join().unwrap_or_default();
        Ok((status.success(), status.code(), stdout, stderr))
    })
    .await
    .map_err(|e| format!("{} failed: {}", label, e))?
}

/// Map raw sidecar stderr into a short, user-friendly message.
/// The full stderr is always written to the log; this is only what we show in the UI.
fn classify_agent_error(stderr: &str) -> String {
    let s = stderr.to_lowercase();
    if s.contains("no api key") {
        "Missing API key for this model's provider. Add it in Settings → API Keys, then try again."
            .to_string()
    } else if s.contains("no model selected") {
        "No model selected. Pick a model first.".to_string()
    } else if s.contains("model not found") || s.contains("unknown model") {
        "That model isn't available. Try selecting a different one.".to_string()
    } else if s.contains("network")
        || s.contains("timeout")
        || s.contains("timed out")
        || s.contains("connection")
        || s.contains("econnrefused")
        || s.contains("fetch failed")
    {
        "Network error reaching the model provider. Check your connection and retry.".to_string()
    } else {
        "The model call failed. See the log for details.".to_string()
    }
}

// Learn more about Tauri commands at https://tauri.app/develop/calling-rust/
#[tauri::command]
async fn get_models(app: AppHandle) -> Result<String, String> {
    let (success, code, stdout, stderr) = run_sidecar_call(
        &app,
        vec!["--list-models".into(), "--stdin-json".into()],
        stdin_envelope(None, None),
        "get_models",
    )
    .await?;
    if success {
        Ok(stdout)
    } else {
        log::error!("get_models failed (exit {:?}): {}", code, stderr.trim());
        Err(stderr)
    }
}

#[derive(serde::Deserialize)]
pub struct Message {
    role: String,
    content: String,
}

/// Flatten the recent history and the new message into one prompt. Error
/// placeholders the UI stored as bot messages are left out, and the oldest
/// turns are dropped once the history passes MAX_HISTORY_CHARS.
fn build_prompt(history: &[Message], message: &str) -> String {
    let mut turns: Vec<String> = Vec::new();
    let mut used = 0usize;
    for msg in history.iter().rev() {
        if msg.role != "user" && msg.content.trim_start().starts_with("⚠️") {
            continue;
        }
        let role_name = if msg.role == "user" { "User" } else { "Assistant" };
        let turn = format!("{}: {}\n\n", role_name, msg.content);
        if used + turn.len() > MAX_HISTORY_CHARS {
            break;
        }
        used += turn.len();
        turns.push(turn);
    }
    turns.reverse();

    let mut prompt = String::new();
    if !turns.is_empty() {
        prompt.push_str("Here is the conversation history so far:\n\n");
        for turn in turns {
            prompt.push_str(&turn);
        }
        prompt.push_str("Now, reply to the user's new message:\n\n");
    }
    prompt.push_str(message);
    prompt
}

#[tauri::command]
async fn ask_agent(app: AppHandle, state: State<'_, AppState>, request_id: String, message: String, model: String, system_prompt: String, history: Vec<Message>) -> Result<(), String> {
    validate_model(&model)?;
    let (prog, mut args) = resolve_sidecar();

    let prompt = build_prompt(&history, &message);
    // Log sizes only: messages can hold street addresses.
    log::info!(
        "ask_agent: model={} history={} msg_chars={}",
        model,
        history.len(),
        message.chars().count()
    );

    args.extend(["--stdin-json", "--model", &model, "--mode", "json"].map(String::from));
    let mut child = Command::new(&prog)
        .args(&args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .envs(sidecar_env(&app))
        .spawn()
        .map_err(|e| {
            let msg = format!("Failed to start the model helper: {}", e);
            log::error!("ask_agent: {}", msg);
            msg
        })?;

    let stdin = child.stdin.take().ok_or("Failed to capture stdin")?;
    let stdout = child.stdout.take().ok_or("Failed to capture stdout")?;
    let stderr = child.stderr.take().ok_or("Failed to capture stderr")?;

    let proc = state.active_process.clone();
    proc.install(&request_id, child);
    let system_prompt = system_prompt.trim();
    spawn_stdin_writer(
        stdin,
        stdin_envelope(Some(&prompt), (!system_prompt.is_empty()).then_some(system_prompt)),
    );

    // Collect stderr on its own thread so an errored model doesn't hang silently.
    let stderr_handle = std::thread::spawn(move || {
        let mut buf = String::new();
        let reader = BufReader::new(stderr);
        for line_content in reader.lines().map_while(Result::ok) {
            buf.push_str(&line_content);
            buf.push('\n');
        }
        buf
    });

    // Parse JSON events from stdout, emitting status and output events.
    std::thread::spawn(move || {
        let reader = BufReader::new(stdout);
        let mut got_output = false;

        for line_content in reader.lines().map_while(Result::ok) {
            let Ok(event) = serde_json::from_str::<serde_json::Value>(&line_content) else {
                continue;
            };
            let Some(event_type) = event.get("type").and_then(|t| t.as_str()) else {
                continue;
            };

            match event_type {
                // Tool execution started — emit a human-friendly status message
                "tool_execution_start" => {
                    let tool = event.get("toolName").and_then(|t| t.as_str()).unwrap_or("tool");
                    let intent = event.get("intent").and_then(|t| t.as_str()).unwrap_or("");
                    let status = if intent.is_empty() {
                        format!("Running {}…", tool)
                    } else {
                        intent.to_string()
                    };
                    let _ = app.emit("agent-status", serde_json::json!({
                        "requestId": &request_id,
                        "text": status,
                    }));
                }
                // Final answer — extract the last assistant text from agent_end
                "agent_end" => {
                    if let Some(messages) = event.get("messages").and_then(|m| m.as_array()) {
                        // Walk backwards to find the last assistant message with text
                        for msg in messages.iter().rev() {
                            if msg.get("role").and_then(|r| r.as_str()) != Some("assistant") {
                                continue;
                            }
                            let Some(content) = msg.get("content").and_then(|c| c.as_array()) else {
                                continue;
                            };
                            // Collect all text parts from this message
                            let text: String = content
                                .iter()
                                .filter(|c| c.get("type").and_then(|t| t.as_str()) == Some("text"))
                                .filter_map(|c| c.get("text").and_then(|t| t.as_str()))
                                .collect::<Vec<_>>()
                                .join("");
                            if !text.is_empty() {
                                got_output = true;
                                // Emit line-by-line to match existing frontend expectations
                                for line in text.lines() {
                                    let _ = app.emit("agent-output", serde_json::json!({
                                        "requestId": &request_id,
                                        "text": format!("{}\n", line),
                                    }));
                                }
                                break;
                            }
                        }
                    }
                }
                _ => {}
            }
        }

        let stderr_output = stderr_handle.join().unwrap_or_default();

        // Reclaim the child to read its exit status. If it's already gone, `stop_agent`
        // cancelled it — that's not an error.
        let child_opt = proc.take(&request_id);
        match child_opt {
            Some(mut child) => {
                let status = child.wait();
                let code = status.as_ref().ok().and_then(|s| s.code());
                let success = status.as_ref().map(|s| s.success()).unwrap_or(false);

                if !success || (!got_output && !stderr_output.trim().is_empty()) {
                    log::error!(
                        "ask_agent: sidecar exited with {:?}. stderr: {}",
                        code,
                        stderr_output.trim()
                    );
                    if !got_output {
                        let friendly = classify_agent_error(&stderr_output);
                        let _ = app.emit("agent-output", serde_json::json!({
                            "requestId": &request_id,
                            "text": format!("⚠️ {}", friendly),
                        }));
                    }
                } else if !got_output {
                    // A run can end on a tool call with no closing text.
                    log::warn!("ask_agent: completed with no answer text");
                    let _ = app.emit("agent-output", serde_json::json!({
                        "requestId": &request_id,
                        "text": "⚠️ The model returned no answer. Try again, or pick a different model.",
                    }));
                } else {
                    log::info!("ask_agent: completed successfully (exit 0)");
                }
            }
            None => {
                log::info!("ask_agent: process was cancelled by stop_agent");
            }
        }

        let _ = app.emit("agent-done", serde_json::json!({ "requestId": &request_id }));
    });

    Ok(())
}

#[tauri::command]
async fn generate_title(app: AppHandle, message: String, model: String) -> Result<String, String> {
    validate_model(&model)?;
    let prompt = format!(
        "Generate a concise title for a weather-data conversation that begins with the user message below. Return only the title, with no quotes, markdown, or trailing punctuation, in the exact format 'Location, ST - Topic'. Use the US city and state when the message mentions or implies one; otherwise use a short location label. Keep the topic to 2-6 words in Title Case. Examples: 'Denver, CO - Winter Snowfall Probability', 'Miami, FL - Historical Hurricane Records'. If the message is a greeting or unrelated to weather, use a short title in Title Case. Message: {}",
        message
    );
    let (success, code, stdout, stderr) = run_sidecar_call(
        &app,
        vec!["--stdin-json".into(), "--model".into(), model],
        stdin_envelope(Some(&prompt), None),
        "title generation",
    )
    .await?;

    if success {
        sanitize_title(&stdout).ok_or_else(|| "model returned an empty title".to_string())
    } else {
        log::error!("generate_title failed (exit {:?}): {}", code, stderr.trim());
        Err(stderr)
    }
}

#[tauri::command]
async fn stop_agent(state: State<'_, AppState>) -> Result<(), String> {
    state.active_process.stop();
    Ok(())
}

/// The agent keeps notes in AGENTS.md in its workspace. The sidecar shows them
/// to the model as untrusted hints; these commands let the user see and clear them.
const NOTES_FILE: &str = "AGENTS.md";
const MAX_NOTES_READ: u64 = 512 * 1024;

fn notes_path(app: &AppHandle) -> Result<PathBuf, String> {
    let data_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Could not resolve app data dir: {}", e))?;
    Ok(data_dir.join("workspace").join(NOTES_FILE))
}

#[tauri::command]
async fn get_agent_notes(app: AppHandle) -> Result<String, String> {
    let path = notes_path(&app)?;
    match std::fs::File::open(&path) {
        Ok(file) => {
            let mut buf = String::new();
            file.take(MAX_NOTES_READ)
                .read_to_string(&mut buf)
                .map_err(|e| format!("Could not read notes: {}", e))?;
            Ok(buf)
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(String::new()),
        Err(e) => Err(format!("Could not read notes: {}", e)),
    }
}

#[tauri::command]
async fn clear_agent_notes(app: AppHandle) -> Result<(), String> {
    let path = notes_path(&app)?;
    match std::fs::remove_file(&path) {
        Ok(()) => {
            log::info!("clear_agent_notes: removed agent notes");
            Ok(())
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!("Could not clear notes: {}", e)),
    }
}

/// Pages the app's own webview may show. Anything else (a link in model
/// output, a redirect) must not replace the chat UI.
fn is_app_url(url: &tauri::Url) -> bool {
    match url.scheme() {
        "tauri" | "about" | "data" | "blob" => true,
        "http" | "https" => match url.host_str() {
            Some("localhost") => cfg!(debug_assertions),
            host => matches!(host, Some("tauri.localhost" | "ipc.localhost" | "asset.localhost")),
        },
        _ => false,
    }
}

/// Reveal the app's log directory in the system file manager.
#[tauri::command]
async fn open_log_folder(app: AppHandle) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    let dir = app
        .path()
        .app_log_dir()
        .map_err(|e| format!("Could not resolve log directory: {}", e))?;
    let dir_str = dir.to_string_lossy().to_string();
    log::info!("open_log_folder: {}", dir_str);
    app.opener()
        .open_path(dir_str, None::<&str>)
        .map_err(|e| format!("Could not open log directory: {}", e))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let log_level = if cfg!(debug_assertions) {
        log::LevelFilter::Debug
    } else {
        log::LevelFilter::Info
    };

    tauri::Builder::default()
        .plugin(
            tauri_plugin_log::Builder::new()
                // Replace the plugin's default targets so records aren't written twice.
                .clear_targets()
                .target(tauri_plugin_log::Target::new(
                    tauri_plugin_log::TargetKind::LogDir { file_name: None },
                ))
                .target(tauri_plugin_log::Target::new(
                    tauri_plugin_log::TargetKind::Stdout,
                ))
                .level(log_level)
                .max_file_size(10_000_000)
                .rotation_strategy(tauri_plugin_log::RotationStrategy::KeepOne)
                .build(),
        )
        .manage(AppState {
            active_process: Arc::new(ProcessSlot::new()),
        })
        .plugin(tauri_plugin_opener::init())
        .plugin(
            tauri::plugin::Builder::<tauri::Wry, ()>::new("navigation-guard")
                .on_navigation(|webview, url| {
                    if is_app_url(url) {
                        return true;
                    }
                    // Open web links in the user's browser instead of the app window.
                    if matches!(url.scheme(), "http" | "https") {
                        use tauri_plugin_opener::OpenerExt;
                        let _ = webview.app_handle().opener().open_url(url.as_str(), None::<&str>);
                    }
                    log::warn!("blocked navigation away from the app ({})", url.scheme());
                    false
                })
                .build(),
        )
        .invoke_handler(tauri::generate_handler![
            get_models,
            ask_agent,
            generate_title,
            stop_agent,
            open_log_folder,
            get_agent_notes,
            clear_agent_notes,
            transcripts::get_transcript_summary,
            transcripts::prune_transcripts,
            keys::set_api_key,
            keys::delete_api_key,
            keys::get_api_key_status,
            local_provider::set_local_provider,
            local_provider::get_local_provider,
            workspace_images::load_workspace_image,
            workspace_images::snapshot_workspace_image,
            workspace_images::load_image_snapshot,
            workspace_images::prune_image_snapshots
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    use super::{build_prompt, classify_agent_error, is_app_url, sanitize_title, validate_model, Message};

    #[test]
    fn classifies_missing_api_key() {
        // The exact string the agent emits when a model resolves to a provider with no key.
        let stderr = "error: No API key found for xiaomi.\n\nUse /login, set an API key...";
        assert_eq!(
            classify_agent_error(stderr),
            "Missing API key for this model's provider. Add it in Settings → API Keys, then try again."
        );
    }

    #[test]
    fn classifies_model_not_found() {
        assert_eq!(
            classify_agent_error("Error: model not found: bogus/model"),
            "That model isn't available. Try selecting a different one."
        );
        assert_eq!(
            classify_agent_error("unknown model 'foo'"),
            "That model isn't available. Try selecting a different one."
        );
    }

    #[test]
    fn classifies_network_errors() {
        assert_eq!(
            classify_agent_error("fetch failed: ECONNREFUSED"),
            "Network error reaching the model provider. Check your connection and retry."
        );
        assert_eq!(
            classify_agent_error("request timed out"),
            "Network error reaching the model provider. Check your connection and retry."
        );
    }

    #[test]
    fn generic_not_found_is_not_a_missing_model() {
        for stderr in ["bash: uv: command not found", "file not found", "HTTP 404 Not Found"] {
            assert_eq!(
                classify_agent_error(stderr),
                "The model call failed. See the log for details.",
                "{stderr}"
            );
        }
        assert_eq!(
            classify_agent_error("Error: no model selected (--model is required)"),
            "No model selected. Pick a model first."
        );
    }

    #[test]
    fn validates_model_selectors() {
        assert!(validate_model("anthropic/claude-sonnet-5").is_ok());
        assert!(validate_model("openrouter/anthropic/claude-haiku-4.5").is_ok());
        assert!(validate_model("local/qwen").is_ok());
        assert!(validate_model("").is_err());
        assert!(validate_model("   ").is_err());
        assert!(validate_model("google/gemini").is_err());
        assert!(validate_model("anthropic").is_err());
    }

    #[test]
    fn prompt_skips_error_placeholders_and_trims_old_turns() {
        let msg = |role: &str, content: &str| Message { role: role.into(), content: content.into() };
        let history = vec![
            msg("user", &"old ".repeat(20_000)),
            msg("bot", "fine answer"),
            msg("user", "second"),
            msg("bot", "⚠️ The model call failed. See the log for details."),
        ];
        let prompt = build_prompt(&history, "new question");
        assert!(prompt.ends_with("new question"));
        assert!(prompt.contains("User: second"));
        assert!(prompt.contains("Assistant: fine answer"));
        assert!(!prompt.contains("⚠️"));
        assert!(!prompt.contains("old old"));
        assert_eq!(build_prompt(&[], "hi"), "hi");
    }

    #[test]
    fn only_app_urls_may_load_in_the_window() {
        let ok = |u: &str| is_app_url(&tauri::Url::parse(u).unwrap());
        assert!(ok("tauri://localhost/index.html"));
        assert!(ok("http://tauri.localhost/"));
        assert!(!ok("https://example.com/login"));
        assert!(!ok("file:///etc/passwd"));
        assert!(!ok("javascript:alert(1)"));
    }

    #[test]
    fn falls_back_for_unknown_errors() {
        assert_eq!(
            classify_agent_error("some totally unexpected panic"),
            "The model call failed. See the log for details."
        );
    }

    #[test]
    fn api_key_takes_priority_over_generic_not_found() {
        // "No API key" also contains no "not found"; ensure ordering is sane even if both appear.
        let stderr = "No API key found for provider; model not found either";
        assert_eq!(
            classify_agent_error(stderr),
            "Missing API key for this model's provider. Add it in Settings → API Keys, then try again."
        );
    }

    #[test]
    fn sanitizes_generated_titles() {
        assert_eq!(
            sanitize_title("  \"Title: Denver, CO – Winter Snowfall.\"  \nExtra"),
            Some("Denver, CO - Winter Snowfall".to_string())
        );
        assert_eq!(sanitize_title("   \n  "), None);
    }
}
