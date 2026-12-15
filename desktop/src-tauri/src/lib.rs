mod keys;
mod local_provider;
mod process;
#[cfg(test)]
mod process_tests;

use tauri::{AppHandle, Emitter, Manager, State};
use std::process::{Command, Stdio};
use std::io::{BufRead, BufReader, Read};
use std::sync::Arc;
use process::ProcessSlot;

struct AppState {
    // Arc so the streaming thread can reclaim the child to read its exit status,
    // while `stop_omp` can still stop the same process.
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

// Build an environment with expanded PATH so omp/bun work when launched from Applications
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

    let mut env: Vec<(String, String)> = std::env::vars().collect();
    // Update or add PATH
    if let Some(entry) = env.iter_mut().find(|(k, _)| k == "PATH") {
        entry.1 = new_path;
    } else {
        env.push(("PATH".to_string(), new_path));
    }
    // Ensure BUN_INSTALL is set
    if !env.iter().any(|(k, _)| k == "BUN_INSTALL") {
        env.push(("BUN_INSTALL".to_string(), format!("{}/.bun", home)));
    }

    env
}

// Helper to resolve omp path


/// Map raw omp stderr into a short, user-friendly message.
/// The full stderr is always written to the log; this is only what we show in the UI.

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

/// Environment for the sidecar: expanded PATH (so bun/uv resolve in dev),
/// workspace/data dirs, bundled resources, and API keys from the keychain.
/// Keys must never be logged.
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

    // Ignore provider keys inherited from the shell/launcher; the Keychain is
    // the single source of truth for keys configured in this app.
    for var in [
        "ANTHROPIC_API_KEY",
        "OPENAI_API_KEY",
        "OPENROUTER_API_KEY",
        "OPENCODE_API_KEY",
    ] {
        env.retain(|(k, _)| k != var);
    }
    for (var, key) in crate::keys::collect_api_keys() {
        env.push((var, key));
    }
    env
}

fn classify_omp_error(stderr: &str) -> String {
    let s = stderr.to_lowercase();
    if s.contains("no api key") {
        "Missing API key for this model's provider. Add it in Settings → API Keys, then try again."
            .to_string()
    } else if s.contains("model not found") || s.contains("unknown model") || s.contains("not found")
    {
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
    let (prog, mut args) = resolve_sidecar();
    args.push("--list-models".into());
    log::info!("get_models: running `{} {:?}`", prog, args);
    let output = Command::new(&prog)
        .args(&args)
        .envs(sidecar_env(&app))
        .output()
        .map_err(|e| {
            let msg = format!("Failed to execute omp: {}", e);
            log::error!("get_models: {}", msg);
            msg
        })?;

    if output.status.success() {
        Ok(String::from_utf8_lossy(&output.stdout).to_string())
    } else {
        let stderr = String::from_utf8_lossy(&output.stderr).to_string();
        log::error!(
            "get_models failed (exit {:?}): {}",
            output.status.code(),
            stderr.trim()
        );
        Err(stderr)
    }
}

#[derive(serde::Deserialize)]
pub struct Message {
    role: String,
    content: String,
}

#[tauri::command]
async fn ask_omp(app: AppHandle, state: State<'_, AppState>, request_id: String, message: String, model: String, system_prompt: String, history: Vec<Message>) -> Result<(), String> {
    let (prog, mut args) = resolve_sidecar();

    let mut full_prompt = String::new();
    if !system_prompt.trim().is_empty() {
        full_prompt.push_str(&format!("System Instructions:\n{}\n\n", system_prompt.trim()));
    }

    if !history.is_empty() {
        full_prompt.push_str("Here is the conversation history so far:\n\n");
        for msg in &history {
            let role_name = if msg.role == "user" { "User" } else { "Assistant" };
            full_prompt.push_str(&format!("{}: {}\n\n", role_name, msg.content));
        }
        full_prompt.push_str("Now, reply to the user's new message:\n\n");
    }
    full_prompt.push_str(&message);

    let preview: String = message.chars().take(80).collect();
    log::info!(
        "ask_omp: model={} history={} msg=\"{}{}\"",
        model,
        history.len(),
        preview,
        if message.chars().count() > 80 { "…" } else { "" }
    );

    args.extend(["--prompt-stdin", "--model", &model, "--mode", "json"].map(String::from));
    let mut child = Command::new(&prog)
        .args(&args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .envs(sidecar_env(&app))
        .spawn()
        .map_err(|e| {
            let msg = format!("Failed to spawn omp: {}", e);
            log::error!("ask_omp: {}", msg);
            msg
        })?;

    let stdin = child.stdin.take().ok_or("Failed to capture stdin")?;
    let stdout = child.stdout.take().ok_or("Failed to capture stdout")?;
    let stderr = child.stderr.take().ok_or("Failed to capture stderr")?;

    let proc = state.active_process.clone();
    proc.install(&request_id, child);
    spawn_stdin_writer(stdin, full_prompt);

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
                    let _ = app.emit("omp-status", serde_json::json!({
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
                                    let _ = app.emit("omp-output", serde_json::json!({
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

        // Reclaim the child to read its exit status. If it's already gone, `stop_omp`
        // cancelled it — that's not an error.
        let child_opt = proc.take(&request_id);
        match child_opt {
            Some(mut child) => {
                let status = child.wait();
                let code = status.as_ref().ok().and_then(|s| s.code());
                let success = status.as_ref().map(|s| s.success()).unwrap_or(false);

                if !success || (!got_output && !stderr_output.trim().is_empty()) {
                    log::error!(
                        "ask_omp: omp exited with {:?}. stderr: {}",
                        code,
                        stderr_output.trim()
                    );
                    if !got_output {
                        let friendly = classify_omp_error(&stderr_output);
                        let _ = app.emit("omp-output", serde_json::json!({
                            "requestId": &request_id,
                            "text": format!("⚠️ {}", friendly),
                        }));
                    }
                } else {
                    log::info!("ask_omp: completed successfully (exit 0)");
                }
            }
            None => {
                log::info!("ask_omp: process was cancelled by stop_omp");
            }
        }

        let _ = app.emit("omp-done", serde_json::json!({ "requestId": &request_id }));
    });

    Ok(())
}

fn sanitize_title(raw: &str) -> Option<String> {
    let line = raw.lines().map(str::trim).find(|l| !l.is_empty())?;
    let mut title = line
        .trim_matches(|c| matches!(c, '"' | '\'' | '`' | '“' | '”'))
        .to_string();
    if let Some(rest) = title.strip_prefix("Title:").or_else(|| title.strip_prefix("title:")) {
        title = rest.trim().to_string();
    }
    title = title.replace('–', " - ").replace('—', " - ");
    title = title.split_whitespace().collect::<Vec<_>>().join(" ");
    title = title
        .trim_matches(|c| matches!(c, '"' | '\'' | '`' | '“' | '”'))
        .to_string();
    while title.ends_with('.') || title.ends_with('…') {
        title.pop();
    }
    if title.chars().count() > 80 {
        let mut short: String = title.chars().take(80).collect();
        if let Some(idx) = short.rfind(' ') {
            if idx >= 32 {
                short.truncate(idx);
            }
        }
        title = short
            .trim_end_matches(|c: char| c.is_whitespace() || c == ',' || c == '-')
            .to_string();
    }
    if title.is_empty() {
        None
    } else {
        Some(title)
    }
}

#[tauri::command]
async fn generate_title(app: AppHandle, message: String, model: String) -> Result<String, String> {
    let (prog, mut args) = resolve_sidecar();
    let prompt = format!(
        "Generate a concise title for a weather-data conversation that begins with the user message below. Return only the title, with no quotes, markdown, or trailing punctuation, in the exact format 'Location, ST - Topic'. Use the US city and state when the message mentions or implies one; otherwise use a short location label. Keep the topic to 2-6 words in Title Case. Examples: 'Denver, CO - Winter Snowfall Probability', 'Miami, FL - Historical Hurricane Records'. If the message is a greeting or unrelated to weather, use a short title in Title Case. Message: {}",
        message
    );
    args.extend(["--prompt-stdin".into(), "--model".into(), model]);

    let mut child = Command::new(&prog)
        .args(&args)
        .envs(sidecar_env(&app))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| {
            let msg = format!("Failed to execute omp: {}", e);
            log::error!("generate_title: {}", msg);
            msg
        })?;
    let stdin_pipe = child.stdin.take().ok_or("Failed to capture stdin")?;
    let stdout_pipe = child.stdout.take().ok_or("Failed to capture stdout")?;
    let stderr_pipe = child.stderr.take().ok_or("Failed to capture stderr")?;
    spawn_stdin_writer(stdin_pipe, prompt);
    let stdout_handle = std::thread::spawn(move || {
        let mut buf = String::new();
        let mut reader = BufReader::new(stdout_pipe);
        let _ = reader.read_to_string(&mut buf);
        buf
    });
    let stderr_handle = std::thread::spawn(move || {
        let mut buf = String::new();
        let mut reader = BufReader::new(stderr_pipe);
        let _ = reader.read_to_string(&mut buf);
        buf
    });
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(30);
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => {
                if std::time::Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    let _ = stdout_handle.join();
                    let _ = stderr_handle.join();
                    return Err("title generation timed out".to_string());
                }
                std::thread::sleep(std::time::Duration::from_millis(50));
            }
            Err(e) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("Failed to wait for title generator: {}", e));
            }
        }
    };
    let stdout = stdout_handle.join().unwrap_or_default();
    let stderr = stderr_handle.join().unwrap_or_default();

    if status.success() {
        sanitize_title(&stdout).ok_or_else(|| "model returned an empty title".to_string())
    } else {
        log::error!(
            "generate_title failed (exit {:?}): {}",
            status.code(),
            stderr.trim()
        );
        Err(stderr)
    }
}

#[tauri::command]
async fn stop_omp(state: State<'_, AppState>) -> Result<(), String> {
    state.active_process.stop();
    Ok(())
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
        .invoke_handler(tauri::generate_handler![
            get_models,
            ask_omp,
            generate_title,
            stop_omp,
            open_log_folder,
            keys::set_api_key,
            keys::delete_api_key,
            keys::get_api_key_status,
            local_provider::set_local_provider,
            local_provider::get_local_provider
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    use super::{classify_omp_error, sanitize_title};

    #[test]
    fn classifies_missing_api_key() {
        // The exact string omp emits when a model resolves to a provider with no key.
        let stderr = "error: No API key found for xiaomi.\n\nUse /login, set an API key...";
        assert_eq!(
            classify_omp_error(stderr),
            "Missing API key for this model's provider. Add it in Settings → API Keys, then try again."
        );
    }

    #[test]
    fn classifies_model_not_found() {
        assert_eq!(
            classify_omp_error("Error: model not found: bogus/model"),
            "That model isn't available. Try selecting a different one."
        );
        assert_eq!(
            classify_omp_error("unknown model 'foo'"),
            "That model isn't available. Try selecting a different one."
        );
    }

    #[test]
    fn classifies_network_errors() {
        assert_eq!(
            classify_omp_error("fetch failed: ECONNREFUSED"),
            "Network error reaching the model provider. Check your connection and retry."
        );
        assert_eq!(
            classify_omp_error("request timed out"),
            "Network error reaching the model provider. Check your connection and retry."
        );
    }

    #[test]
    fn falls_back_for_unknown_errors() {
        assert_eq!(
            classify_omp_error("some totally unexpected panic"),
            "The model call failed. See the log for details."
        );
    }

    #[test]
    fn api_key_takes_priority_over_generic_not_found() {
        // "No API key" also contains no "not found"; ensure ordering is sane even if both appear.
        let stderr = "No API key found for provider; model not found either";
        assert_eq!(
            classify_omp_error(stderr),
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
