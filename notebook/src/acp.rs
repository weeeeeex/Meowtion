//! Background worker that runs the OpenCode sidecar (`opencode.exe acp`) and speaks ACP
//! (Agent Client Protocol) over newline-delimited JSON-RPC on stdio.
//!
//! UI -> worker commands go through an unbounded tokio mpsc channel; worker -> UI events go into
//! a shared queue drained by the desktop workspace while a turn is active.

use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, Weak};
use std::time::Duration;

use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::sync::{Notify, mpsc, oneshot};

pub type EventQueue = Arc<Mutex<VecDeque<UiEvent>>>;
pub type WakerSlot = Arc<Mutex<Option<Arc<dyn Fn() + Send + Sync>>>>;

pub fn is_compact(text: &str) -> bool { text.trim().eq_ignore_ascii_case("/compact") }

#[derive(Clone, Copy, PartialEq)]
pub enum Access {
    Review,
    ReadOnly,
    Ask,
    Allow,
}

impl Access {
    pub fn from_args(args: &Value) -> Self {
        match args["access"].as_str() {
            Some("review") => Self::Review,
            Some("allow") => Self::Allow,
            Some("ask") => Self::Ask,
            _ => Self::ReadOnly,
        }
    }
    fn edits(self) -> Value {
        match self {
            Self::ReadOnly => json!("deny"),
            Self::Ask => json!("ask"),
            Self::Allow => json!("allow"),
            Self::Review => json!({"*":"ask", "pages/*.md":"allow", "pages/**/*.md":"allow"}),
        }
    }
    pub(crate) fn mcp(self) -> &'static str {
        match self {
            Self::ReadOnly => "deny",
            Self::Ask => "ask",
            Self::Review | Self::Allow => "allow",
        }
    }
}

#[derive(Clone, Debug, serde::Serialize)]
#[serde(tag = "type", content = "data")]
pub enum UiEvent {
    Compaction { session_id: String, compaction_id: String, status: String, error: Option<String> },
    Status(String),
    Permission {
        session_id: String,
        request: u64,
        title: String,
    },
    PageWritten {
        file: String,
        before: Option<String>,
        after: String,
    },
    SessionCreated {
        chat_id: u64,
        session_id: String,
        current_model: String,
        models: Vec<(String, String)>,
    },
    ModelChanged {
        session_id: String,
        value: String,
    },
    ThoughtDelta {
        session_id: String,
        text: String,
    },
    MessageDelta {
        session_id: String,
        text: String,
    },
    ToolCall {
        session_id: String,
        tool_call_id: String,
        title: String,
        kind: String,
        status: String,
        path: Option<String>,
        old_text: Option<String>,
        new_text: Option<String>,
    },
    SessionTitle {
        session_id: String,
        title: String,
    },
    Usage {
        session_id: String,
        used: u64,
        size: u64,
    },
    TurnDone {
        chat_id: u64,
        session_id: String,
        stop_reason: Option<String>,
        error: Option<String>,
    },
    Error(String),
}

pub enum WorkerCmd {
    Levels {
        model: String,
        reply: oneshot::Sender<Result<Value, String>>,
    },
    Decide {
        request: u64,
        allow: bool,
    },
    Prompt {
        chat_id: u64,
        stop: oneshot::Receiver<()>,
        acp_session: Option<String>,
        text: String,
        context: Option<String>,
        preferred_model: Option<String>,
        effort: Option<String>,
        manual_effort: bool,
    },
}

#[derive(Clone)]
pub struct WorkerHandle {
    pub tx: mpsc::UnboundedSender<WorkerCmd>,
    pub events: EventQueue,
}

impl WorkerHandle {
    pub fn send(&self, cmd: WorkerCmd) -> bool {
        self.tx.send(cmd).is_ok()
    }
}

/// Push an event and wake the UI.
pub fn push_event(events: &EventQueue, waker: &WakerSlot, event: UiEvent) {
    if let Ok(mut q) = events.lock() {
        // The webview drains batches. Combine adjacent chunks without crossing a
        // session boundary or moving text past a tool, permission or final event.
        match (q.back_mut(), event) {
            (
                Some(UiEvent::MessageDelta { session_id, text }),
                UiEvent::MessageDelta { session_id: next, text: chunk },
            )
            | (
                Some(UiEvent::ThoughtDelta { session_id, text }),
                UiEvent::ThoughtDelta { session_id: next, text: chunk },
            ) if *session_id == next => text.push_str(&chunk),
            (_, event) => q.push_back(event),
        }
    }
    let w = waker.lock().ok().and_then(|g| g.clone());
    if let Some(w) = w {
        w();
    }
}

type Pending = HashMap<u64, oneshot::Sender<Result<Value, String>>>;
const DISCONNECTED: &str = "OpenCode disconnected. Check your notes before retrying.";

// Dropping a setup/preview future also abandons the corresponding wire request.
struct PendingRequest<'a>(&'a Mutex<Option<Pending>>, u64);

impl Drop for PendingRequest<'_> {
    fn drop(&mut self) {
        if let Some(pending) = self.0.lock().unwrap().as_mut() {
            pending.remove(&self.1);
        }
    }
}

struct Ctx {
    access: Access,
    permissions: Mutex<HashMap<u64, (Value, Value, String)>>,
    events: EventQueue,
    waker: WakerSlot,
    vault: PathBuf,
    tools: Mutex<HashMap<(String, String), ToolState>>,
    models: Mutex<HashMap<String, String>>,
    levels: Mutex<HashMap<String, Value>>,
    writer: mpsc::UnboundedSender<String>,
    // None closes registration atomically with removing outstanding requests.
    pending: Mutex<Option<Pending>>,
    disconnected: Notify,
    next_id: AtomicU64,
    trace: Option<Mutex<std::fs::File>>,
    executable: PathBuf,
    home: PathBuf,
    config: Value,
    delegates: Mutex<Vec<Weak<Ctx>>>,
}

static NEXT_PERMISSION: AtomicU64 = AtomicU64::new(1);

impl Ctx {
    fn decide(&self, request: u64, allow: bool) {
        let Some((id, option, _)) = self.permissions.lock().unwrap().remove(&request) else {
            let delegates: Vec<_> = self
                .delegates
                .lock()
                .unwrap()
                .iter()
                .filter_map(Weak::upgrade)
                .collect();
            for ctx in delegates {
                ctx.decide(request, allow);
            }
            return;
        };
        let outcome = if allow {
            json!({"outcome":"selected","optionId":option})
        } else {
            json!({"outcome":"cancelled"})
        };
        self.write_line(&json!({"jsonrpc":"2.0","id":id,"result":{"outcome":outcome}}));
    }
    fn clear_permissions(&self, session: &str) {
        let ids: Vec<_> = self
            .permissions
            .lock()
            .unwrap()
            .iter()
            .filter(|(_, (_, _, s))| s == session)
            .map(|(id, _)| *id)
            .collect();
        for id in ids {
            self.decide(id, false);
        }
    }
    fn log(&self, line: &str) {
        use std::io::Write;
        if let Some(trace) = &self.trace
            && let Ok(mut f) = trace.lock()
        {
            let _ = writeln!(f, "{line}");
        }
    }
    fn emit(&self, ev: UiEvent) {
        push_event(&self.events, &self.waker, ev);
    }
    fn disconnect(&self) {
        let pending = self.pending.lock().unwrap().take();
        if pending.is_some() {
            self.disconnected.notify_one();
            // Dispatch reports the failure in TurnDone. A global disconnect
            // would end UI collection before review, even for a different child.
            drop(pending);
        }
    }
    fn write_line(&self, v: &Value) {
        let line = v.to_string();
        if self.trace.is_some() {
            self.log(&format!("SEND {line}"));
        }
        if self.writer.send(line).is_err() {
            self.disconnect();
        }
    }
    async fn request(&self, method: &str, params: Value) -> Result<Value, String> {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = oneshot::channel();
        self.pending
            .lock()
            .unwrap()
            .as_mut()
            .ok_or(DISCONNECTED)?
            .insert(id, tx);
        let _pending = PendingRequest(&self.pending, id);
        // Never hold the pending lock while sending, waking the UI, or awaiting the peer.
        self.write_line(&json!({"jsonrpc":"2.0", "id":id, "method":method, "params":params}));
        let seconds = match method {
            "initialize" => 90,
            "session/prompt" => 30 * 60,
            _ => 120,
        };
        match tokio::time::timeout(Duration::from_secs(seconds), rx).await {
            Ok(Ok(result)) => result,
            Ok(Err(_)) => Err(DISCONNECTED.into()),
            Err(_) => {
                if method == "session/prompt" {
                    self.notify("session/cancel", json!({"sessionId": params["sessionId"]}));
                    self.disconnect();
                }
                Err(format!("{method} timed out"))
            }
        }
    }
    fn notify(&self, method: &str, params: Value) {
        let msg = json!({"jsonrpc": "2.0", "method": method, "params": params});
        self.write_line(&msg);
    }

    fn model_changed(&self, session_id: &str, value: &str) {
        let previous = self
            .models
            .lock()
            .unwrap()
            .insert(session_id.into(), value.into());
        if previous.as_deref() != Some(value) {
            self.emit(UiEvent::ModelChanged {
                session_id: session_id.into(),
                value: value.into(),
            });
        }
    }

    fn remember_levels(&self, sid: &str, res: &Value) {
        let level = thought_level(res).cloned().unwrap_or(Value::Null);
        self.levels.lock().unwrap().insert(sid.into(), level);
    }

    async fn set_model(&self, sid: &str, value: &str) -> Result<(), String> {
        let res = self
            .request(
                "session/set_config_option",
                json!({
                    "sessionId": sid, "configId": "model", "value": value
                }),
            )
            .await?;
        let confirmed = current_model(&res).ok_or("model response missing currentValue")?;
        self.remember_levels(sid, &res);
        self.model_changed(sid, confirmed);
        if confirmed != value {
            return Err(format!("requested {value}, OpenCode selected {confirmed}"));
        }
        Ok(())
    }

    // Use the runtime's own provider/model negotiation, including custom variants.
    // This session never receives a prompt and cannot change a live conversation.
    async fn preview_config(&self, sid: &mut String, model: &str) -> Result<Value, String> {
        if sid.is_empty() {
            let res = self
                .request("session/new", json!({"cwd":self.vault,"mcpServers":[]}))
                .await?;
            *sid = res["sessionId"]
                .as_str()
                .filter(|s| !s.is_empty())
                .ok_or("No model preview session")?
                .into();
        }
        let res = self
            .request(
                "session/set_config_option",
                json!({"sessionId":sid,"configId":"model","value":model}),
            )
            .await?;
        if current_model(&res) != Some(model) {
            return Err(format!("Model {model} is unavailable"));
        }
        Ok(res)
    }

    async fn preview_levels(&self, sid: &mut String, model: &str) -> Result<Value, String> {
        let res = self.preview_config(sid, model).await?;
        let mut controls = thinking_controls(&res)?;
        if controls["source"] == "manual" {
            // Fail closed when this provider has no configurable model entry.
            let mut config = self.config.clone();
            add_manual_variants(&mut config, model)?;
        }
        controls["models"] = json!(parse_models(&res));
        Ok(controls)
    }

    async fn set_effort(&self, sid: &str, wanted: Option<&str>) -> Result<(), String> {
        let level = self
            .levels
            .lock()
            .unwrap()
            .get(sid)
            .cloned()
            .unwrap_or(Value::Null);
        let Some(config_id) = level["id"].as_str() else {
            return if wanted.is_some_and(|v| v != "default") {
                Err(
                    "This model has no selectable thinking level. Refresh models and try again."
                        .into(),
                )
            } else {
                Ok(())
            };
        };
        let options = level_options(Some(&level));
        let Some(value) = wanted.or_else(|| {
            options
                .iter()
                .any(|(id, _)| id == "default")
                .then_some("default")
        }) else {
            return Ok(());
        };
        if !options.iter().any(|(id, _)| id == value) {
            return Err(format!(
                "Thinking level {value} is unavailable. Refresh models and select a supported level."
            ));
        }
        // A model switch/resume can return a stale default snapshot. Always
        // explicitly apply a chosen/reset value; cached equality is not proof.
        let res = self
            .request(
                "session/set_config_option",
                json!({"sessionId":sid,"configId":config_id,"value":value}),
            )
            .await?;
        self.remember_levels(sid, &res);
        if thought_level(&res).is_none_or(|v| v["currentValue"] != value) {
            return Err(format!(
                "OpenCode could not confirm thinking level {value}."
            ));
        }
        Ok(())
    }

    async fn resume_if_needed(&self, sid: &str) -> Result<(), String> {
        if !self.models.lock().unwrap().contains_key(sid) {
            let res = self
                .request(
                    "session/resume",
                    json!({
                        "sessionId": sid, "cwd": self.vault, "mcpServers": []
                    }),
                )
                .await
                .map_err(|e| format!("could not resume session: {e}"))?;
            self.remember_levels(sid, &res);
            self.model_changed(sid, current_model(&res).ok_or("resume missing model")?);
        }
        Ok(())
    }
}

/// Spawn the OpenCode sidecar worker on a dedicated thread with its own tokio runtime.
pub fn spawn_worker(
    opencode_exe: PathBuf,
    vault: PathBuf,
    opencode_home: PathBuf,
    events: EventQueue,
    waker: WakerSlot,
    access: Access,
) -> WorkerHandle {
    let (tx, mut rx) = mpsc::unbounded_channel::<WorkerCmd>();
    let thread_events = events.clone();
    let thread_waker = waker.clone();
    let result = std::thread::Builder::new()
        .name("meowtion-acp".into())
        .spawn(move || {
            let rt = match tokio::runtime::Builder::new_multi_thread()
                .worker_threads(2)
                .enable_all()
                .build()
            {
                Ok(rt) => rt,
                Err(e) => {
                    push_event(
                        &thread_events,
                        &thread_waker,
                        UiEvent::Error(format!("tokio runtime: {e}")),
                    );
                    return;
                }
            };
            rt.block_on(worker_main(
                opencode_exe,
                vault,
                opencode_home,
                thread_events,
                thread_waker,
                &mut rx,
                access,
            ));
        });
    if let Err(e) = result {
        push_event(&events, &waker, UiEvent::Error(format!("ACP worker: {e}")));
    }
    WorkerHandle { tx, events }
}

async fn worker_main(
    opencode_exe: PathBuf,
    vault: PathBuf,
    opencode_home: PathBuf,
    events: EventQueue,
    waker: WakerSlot,
    rx: &mut mpsc::UnboundedReceiver<WorkerCmd>,
    access: Access,
) {
    // Connect for the command that needs the child. Never replay a lost turn:
    // it may already have edited files. Stop also interrupts the handshake.
    while let Some(mut first) = rx.recv().await {
        if matches!(first, WorkerCmd::Decide { .. }) {
            continue;
        }
        let connected = tokio::select! {
            biased;
            _ = async {
                match &mut first {
                    WorkerCmd::Prompt { stop, .. } => { let _ = stop.await; }
                    WorkerCmd::Levels { reply, .. } => reply.closed().await,
                    WorkerCmd::Decide { .. } => unreachable!(),
                }
            } => None,
            result = connect(&opencode_exe, &vault, &opencode_home, events.clone(), waker.clone(), access) => Some(result),
        };
        let (ctx, mut child) = match connected {
            Some(Ok(pair)) => pair,
            failed => {
                let error = failed.and_then(Result::err);
                match first {
                    WorkerCmd::Levels { reply, .. } => {
                        if let Some(e) = error {
                            let _ = reply.send(Err(e));
                        }
                    }
                    WorkerCmd::Prompt { chat_id, acp_session, .. } => push_event(
                        &events,
                        &waker,
                        UiEvent::TurnDone {
                            chat_id,
                            session_id: acp_session.unwrap_or_default(),
                            stop_reason: error.is_none().then(|| "cancelled".into()),
                            error,
                        },
                    ),
                    WorkerCmd::Decide { .. } => unreachable!(),
                }
                continue;
            }
        };
        let mut command = Some(first);
        let mut sessions = HashMap::<String, mpsc::UnboundedSender<WorkerCmd>>::new();
        let preview = Arc::new(tokio::sync::Mutex::new(String::new()));
        loop {
            let cmd = match command.take() {
                Some(cmd) => cmd,
                None => tokio::select! {
                    biased;
                    _ = ctx.disconnected.notified() => break,
                    next = rx.recv() => match next {
                        Some(cmd) => cmd,
                        None => { let _ = child.kill().await; return; }
                    }
                },
            };
            if let WorkerCmd::Levels { model, mut reply } = cmd {
                // Serialize changes to the preview session only. A slow provider
                // must not block decisions, turns or shutdown of the worker.
                let ctx = ctx.clone();
                let preview = preview.clone();
                tokio::spawn(async move {
                    let mut sid = preview.lock().await;
                    if reply.is_closed() {
                        return;
                    }
                    tokio::select! {
                        biased;
                        _ = reply.closed() => sid.clear(),
                        result = ctx.preview_levels(&mut sid, &model) => {
                            if result.is_err() {
                                sid.clear();
                            }
                            let _ = reply.send(result);
                        }
                    }
                });
                continue;
            }
            match &cmd {
                WorkerCmd::Levels { .. } => unreachable!(),
                WorkerCmd::Decide { request, allow } => ctx.decide(*request, *allow),
                WorkerCmd::Prompt {
                    acp_session: None, ..
                } => {
                    tokio::spawn(dispatch(ctx.clone(), cmd));
                }
                WorkerCmd::Prompt {
                    acp_session: Some(session_id),
                    ..
                } => {
                    // Keep switches and subsequent prompts in order without blocking cancellation
                    // or turns in other sessions.
                    let sender = sessions.entry(session_id.clone()).or_insert_with(|| {
                        let (tx, mut commands) = mpsc::unbounded_channel();
                        let ctx = ctx.clone();
                        tokio::spawn(async move {
                            while let Some(cmd) = commands.recv().await {
                                dispatch(ctx.clone(), cmd).await;
                            }
                        });
                        tx
                    });
                    let _ = sender.send(cmd);
                }
            }
        }
        let _ = child.kill().await;
    }
}

fn fixture_profile() -> Option<PathBuf> {
    std::env::var_os("NOTIONIFY_TEST_HIDDEN")?;
    crate::profile::test_profile()
}

pub(crate) fn user_config_path() -> Result<PathBuf, String> {
    crate::profile::provider_config_path()
}

pub(crate) fn user_config() -> Result<Value, String> {
    let path = user_config_path()?;
    if !path.is_file() {
        return Ok(json!({}));
    }
    let bytes = std::fs::read(&path).map_err(|_| "Unable to read your OpenCode profile")?;
    serde_json::from_slice(&bytes).map_err(|_| "Unable to parse your OpenCode profile".into())
}

// Provide a local catalogue before a chat exists. No credentials, endpoints,
// provider settings or prompt content cross this IPC boundary.
fn catalog(source: &Value) -> Value {
    let mut models = std::collections::BTreeMap::new();
    let mut limits = json!({});
    for field in ["provider", "providers"] {
        let Some(providers) = source[field].as_object() else {
            continue;
        };
        for (provider, config) in providers {
            if !crate::providers::enabled(source, provider) {
                continue;
            }
            let Some(entries) = config["models"].as_object() else {
                continue;
            };
            for (key, entry) in entries {
                if entry["disabled"] == true || key.starts_with("whisper-") {
                    continue;
                }
                let id = format!("{provider}/{key}");
                if let Some(limit) = entry["limit"]["context"].as_u64() {
                    limits[&id] = json!(limit);
                }
                models.insert(
                    id,
                    format!(
                        "{} / {}",
                        config["name"].as_str().unwrap_or(provider),
                        entry["name"].as_str().unwrap_or(key)
                    ),
                );
            }
        }
    }
    let current = source["model"].as_str().unwrap_or_default();
    if !current.is_empty()
        && models.is_empty()
        && crate::providers::enabled(source, current.split('/').next().unwrap_or_default())
    {
        models.insert(current.to_owned(), current.to_owned());
    }
    json!({"models":models.into_iter().collect::<Vec<_>>(),"current":current,"limits":limits})
}

pub fn model_catalog(runtime: &Path) -> Result<Value, String> {
    Ok(catalog(&crate::providers::merged(runtime, false)?))
}

#[test]
fn catalog_filters_providers_and_omits_secrets() {
    let public = catalog(
        &json!({"model":"a/test","disabled_providers":["b"],"providers":{
            "a":{"settings":{"apiKey":"private"},"models":{"test":{"limit":{"context":8000}}}},
            "b":{"models":{"other":{}}}
        }}),
    );
    assert_eq!(public["models"], json!([["a/test", "a / test"]]));
    assert_eq!(public["limits"]["a/test"], 8000);
    assert!(!public.to_string().contains("private"));
}

#[test]
fn provider_setup_guide_uses_native_config_and_safe_placeholders() {
    let guide: Value =
        serde_json::from_str(include_str!("../../docs/provider-setup.json")).unwrap();
    let config = &guide["exampleConfig"];
    let provider = &config["providers"]["example-provider"];
    assert_eq!(
        provider["package"],
        "@opencode/ai/providers/openai-compatible"
    );
    assert_eq!(
        provider["settings"]["apiKey"],
        "{env:EXAMPLE_PROVIDER_API_KEY}"
    );
    assert!(config["provider"].is_null());
    assert!(config["_meowtionSetup"].is_null());
    let public = catalog(config);
    assert_eq!(public["current"], "example-provider/example-model-id");
    assert_eq!(
        public["models"],
        json!([[
            "example-provider/example-model-id",
            "Example Provider / Example Model"
        ]])
    );
    assert!(!public.to_string().contains("EXAMPLE_PROVIDER_API_KEY"));
}

async fn connect(
    opencode_exe: &Path,
    vault: &Path,
    opencode_home: &Path,
    events: EventQueue,
    waker: WakerSlot,
    access: Access,
) -> Result<(Arc<Ctx>, tokio::process::Child), String> {
    let config = runtime_config(opencode_home, access)?;
    connect_config(
        opencode_exe,
        vault,
        opencode_home,
        events,
        waker,
        access,
        config,
        false,
    )
    .await
}

fn runtime_config(opencode_home: &Path, access: Access) -> Result<Value, String> {
    // Import explicit app provider/MCP definitions only. Never link this writable
    // runtime profile to another application's global configuration.
    let mut config = json!({"permission":{"*":"deny","read":"allow","edit":"allow","glob":"allow","grep":"allow","list":"allow","skill":"allow","websearch":"allow","webfetch":"allow","external_directory":"deny","bash":"deny"}});
    config["permission"]["edit"] = access.edits();
    let mut source =
        crate::providers::merged(opencode_home.parent().ok_or("Missing runtime")?, true)?;
    for field in [
        "model",
        "provider",
        "providers",
        "small_model",
        "enabled_providers",
        "disabled_providers",
    ] {
        if !source[field].is_null() {
            config[field] = source[field].take();
        }
    }
    crate::mcp::apply(opencode_home.parent().ok_or("Missing runtime")?, &source, &mut config, access)?;
    Ok(config)
}

fn referenced_environment(config: &Value) -> std::collections::BTreeSet<String> {
    fn collect(value: &Value, names: &mut std::collections::BTreeSet<String>) {
        match value {
            Value::String(text) => {
                for suffix in text.split("{env:").skip(1) {
                    if let Some((name, _)) = suffix.split_once('}')
                        && !name.is_empty()
                        && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
                    {
                        names.insert(name.into());
                    }
                }
            }
            Value::Array(items) => items.iter().for_each(|item| collect(item, names)),
            Value::Object(items) => items.values().for_each(|item| collect(item, names)),
            _ => (),
        }
    }
    let mut names = std::collections::BTreeSet::new();
    collect(config, &mut names);
    names
}

#[test]
fn environment_credentials_require_an_explicit_config_reference() {
    assert!(referenced_environment(&json!({})).is_empty());
    assert_eq!(
        referenced_environment(&json!({"providers":{"example":{"settings":{
            "apiKey":"{env:EXAMPLE_PROVIDER_API_KEY}","header":"{env:EXAMPLE_HEADER}"
        }}}})),
        ["EXAMPLE_HEADER".into(), "EXAMPLE_PROVIDER_API_KEY".into()].into()
    );
    assert!(referenced_environment(&json!(["{env:bad name}", "{env:}"])).is_empty());
}

async fn connect_config(
    opencode_exe: &Path,
    vault: &Path,
    opencode_home: &Path,
    events: EventQueue,
    waker: WakerSlot,
    access: Access,
    mut config: Value,
    transient: bool,
) -> Result<(Arc<Ctx>, tokio::process::Child), String> {
    let vault = std::path::absolute(vault).map_err(|e| format!("vault: {e}"))?;
    // Project-config discovery is disabled; load only this notebook's explicit
    // instruction file, never instructions found in an unrelated ancestor.
    config["instructions"] = json!([vault.join("AGENTS.md")]);
    let opencode_home =
        std::path::absolute(opencode_home).map_err(|e| format!("OpenCode home: {e}"))?;
    let data_dir = opencode_home.join("data");
    let cache_dir = opencode_home.join("cache");
    let state_dir = opencode_home.join("state");
    let temp_dir = opencode_home
        .parent()
        .filter(|dir| dir.ends_with("devdata"))
        .and_then(Path::parent)
        .unwrap_or(&opencode_home)
        .join("tmp");
    for d in [&data_dir, &cache_dir, &state_dir, &temp_dir, &vault] {
        std::fs::create_dir_all(d).map_err(|e| format!("create {}: {e}", d.display()))?;
    }
    // A wire trace includes prompts, tool output and full file contents. Opt in only for diagnostics.
    let trace = std::env::var_os("NOTIONIFY_ACP_LOG")
        .map(|p| {
            std::fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(p)
        })
        .transpose()
        .map_err(|e| format!("ACP trace: {e}"))?
        .map(Mutex::new);

    let mut cmd = tokio::process::Command::new(opencode_exe);
    let profile = fixture_profile().unwrap_or_else(|| opencode_home.join("profile"));
    std::fs::create_dir_all(&profile).map_err(|_| "Cannot create the private AI profile")?;
    // Do not inherit another app's credentials, extensions, service session or
    // home directory. Explicit {env:NAME} references remain opt-in below.
    cmd.env_clear();
    for key in ["PATH", "SystemRoot", "WINDIR", "COMSPEC", "PATHEXT", "SystemDrive", "NUMBER_OF_PROCESSORS"] {
        if let Some(value) = std::env::var_os(key) {
            cmd.env(key, value);
        }
    }
    for key in referenced_environment(&config) {
        if let Some(value) = std::env::var_os(&key) {
            cmd.env(key, value);
        }
    }
    cmd.env("USERPROFILE", &profile).env("HOME", &profile)
        .env("OPENCODE_TEST_HOME", &profile)
        .env("APPDATA", profile.join("Roaming"))
        .env("LOCALAPPDATA", profile.join("Local"));
    cmd.arg("acp")
        .current_dir(&vault)
        .env("XDG_CONFIG_HOME", opencode_home.join("config"))
        .env_remove("OPENCODE_CONFIG")
        .env_remove("OPENCODE_CONFIG_DIR")
        .env("OPENCODE_CONFIG_CONTENT", config.to_string())
        .env("OPENCODE_DISABLE_AUTOUPDATE", "1")
        .env("OPENCODE_ENABLE_EXA", "1")
        .env("OPENCODE_DISABLE_MODELS_FETCH", "1")
        .env("OPENCODE_DISABLE_FREE_MODELS", "1")
        .env("OPENCODE_CONFIG_PROJECT_DISABLE", "1")
        .env("OPENCODE_DISABLE_PROJECT_CONFIG", "1")
        .env("OPENCODE_DISABLE_CLAUDE_CODE", "1")
        .env("XDG_DATA_HOME", &data_dir)
        .env("XDG_CACHE_HOME", &cache_dir)
        .env("XDG_STATE_HOME", &state_dir)
        .env("TMP", &temp_dir)
        .env("TEMP", &temp_dir)
        .env("OPENCODE_CLIENT", "meowtion")
        .env_remove("OPENCODE_SESSION_ID")
        .kill_on_drop(true)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        // Avoid flashing a console window for the sidecar.
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("spawn {}: {e}", opencode_exe.display()))?;
    let stdin = child.stdin.take().ok_or("no stdin")?;
    let stdout = child.stdout.take().ok_or("no stdout")?;
    let stderr = child.stderr.take().ok_or("no stderr")?;

    let (writer_tx, mut writer_rx) = mpsc::unbounded_channel::<String>();
    let ctx = Arc::new(Ctx {
        access,
        permissions: Mutex::default(),
        events,
        waker,
        vault,
        tools: Mutex::default(),
        models: Mutex::default(),
        levels: Mutex::default(),
        writer: writer_tx,
        pending: Mutex::new(Some(HashMap::new())),
        disconnected: Notify::new(),
        next_id: AtomicU64::new(1),
        trace,
        executable: opencode_exe.into(),
        home: opencode_home,
        config,
        delegates: Mutex::default(),
    });
    let weak = Arc::downgrade(&ctx);
    tokio::spawn(async move {
        let mut stdin = stdin;
        while let Some(line) = writer_rx.recv().await {
            let ok = stdin.write_all(line.as_bytes()).await.is_ok()
                && stdin.write_all(b"\n").await.is_ok()
                && stdin.flush().await.is_ok();
            if !ok {
                if let Some(ctx) = weak.upgrade() {
                    ctx.disconnect();
                }
                break;
            }
        }
    });

    // stderr drain -> log file
    {
        let ctx = ctx.clone();
        tokio::spawn(async move {
            let mut lines = BufReader::new(stderr).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                if ctx.trace.is_some() {
                    ctx.log(&format!("STDERR {line}"));
                }
            }
        });
    }

    // stdout reader
    {
        let ctx = ctx.clone();
        tokio::spawn(async move {
            let mut lines = BufReader::new(stdout).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                if line.trim().is_empty() {
                    continue;
                }
                let msg: Value = match serde_json::from_str(&line) {
                    Ok(v) => v,
                    Err(_) => {
                        ctx.log(&format!("RAW {line}"));
                        continue;
                    }
                };
                if ctx.trace.is_some() {
                    ctx.log(&format!("RECV {line}"));
                }
                handle_message(&ctx, msg);
            }
            ctx.disconnect();
        });
    }

    // Initialize handshake.
    let init = ctx
        .request(
            "initialize",
            json!({
                "protocolVersion": 1,
                "clientCapabilities": {
                    "fs": {"readTextFile": true, "writeTextFile": access!=Access::ReadOnly},
                    "terminal": false
                },
                "clientInfo": {"name": "Meowtion", "version": env!("CARGO_PKG_VERSION")}
            }),
        )
        .await
        .map_err(|e| format!("initialize failed: {e}"))?;
    if init["protocolVersion"] != 1 {
        return Err(format!(
            "unsupported ACP protocol version: {}",
            init["protocolVersion"]
        ));
    }
    let name = init["agentInfo"]["name"].as_str().unwrap_or("agent");
    let ver = init["agentInfo"]["version"].as_str().unwrap_or("");
    if !transient {
        ctx.emit(UiEvent::Status(format!("{name} {ver}")));
        ctx.emit(UiEvent::Status("ready".into()));
    }
    Ok((ctx, child))
}

// A manual turn owns its child. No shared process is restarted or receives a
// selected-effort global override; the variant is selected on the actual session.
async fn manual_connection(
    ctx: &Ctx,
    model: &str,
) -> Result<(Arc<Ctx>, tokio::process::Child), String> {
    let mut config = runtime_config(&ctx.home, ctx.access)?;
    let (baseline, mut child) = connect_config(
        &ctx.executable,
        &ctx.vault,
        &ctx.home,
        ctx.events.clone(),
        ctx.waker.clone(),
        ctx.access,
        config.clone(),
        true,
    )
    .await?;
    let discovery = baseline.preview_levels(&mut String::new(), model).await;
    let _ = child.kill().await;
    let discovery = discovery?;
    if discovery["source"] != "manual" {
        return Err("This model now advertises thinking controls. Refresh models and choose a reported level.".into());
    }
    add_manual_variants(&mut config, model)?;
    connect_config(
        &ctx.executable,
        &ctx.vault,
        &ctx.home,
        ctx.events.clone(),
        ctx.waker.clone(),
        ctx.access,
        config,
        true,
    )
    .await
}

fn err_text(e: &Value) -> String {
    let code = e["code"].as_i64().unwrap_or(0);
    let msg = e["message"].as_str().unwrap_or("unknown error");
    let name = e["data"]["errorName"].as_str();
    let status = e["data"]["status"].as_i64();
    let mut detail = Vec::new();
    if let Some(n) = name {
        detail.push(n.to_owned());
    }
    if let Some(s) = status {
        detail.push(format!("HTTP {s}"));
    }
    detail.push(format!("code {code}"));
    let hint = if name == Some("provider.quota") || status == Some(402) {
        return "The selected provider is out of quota. Choose another model to continue.".into();
    } else if status == Some(401) || code == -32000 && msg.to_ascii_lowercase().contains("auth") {
        " Check the provider login for the isolated OpenCode profile."
    } else {
        ""
    };
    format!("{msg} ({}){hint}", detail.join(", "))
}

async fn dispatch(ctx: Arc<Ctx>, cmd: WorkerCmd) {
    match cmd {
        WorkerCmd::Prompt {
            chat_id,
            mut stop,
            acp_session,
            text,
            context,
            preferred_model,
            effort,
            manual_effort,
        } => {
            let compact = is_compact(&text);
            let mut session_id = acp_session.unwrap_or_default();
            let mut temporary = None;
            let mut active = ctx.clone();
            let result = async {
                if stop.try_recv().is_ok() {
                    return Ok("cancelled".into());
                }
                if compact && session_id.is_empty() { return Err("Send a message before compacting context.".into()); }
                if manual_effort && !compact {
                    let model = preferred_model
                        .as_deref()
                        .ok_or("Choose a model before a manual thinking level")?;
                    if !MANUAL_LEVELS
                        .iter()
                        .any(|(id, _)| Some(*id) == effort.as_deref())
                    {
                        return Err("Choose a valid manual thinking level".into());
                    }
                    let (manual, child) = tokio::select! {
                        biased;
                        _ = &mut stop => return Ok("cancelled".into()),
                        connection = manual_connection(&ctx, model) => connection?,
                    };
                    {
                        let mut delegates = ctx.delegates.lock().unwrap();
                        delegates.retain(|entry| entry.strong_count() > 0);
                        delegates.push(Arc::downgrade(&manual));
                    }
                    active = manual;
                    temporary = Some(child);
                    if stop.try_recv().is_ok() {
                        return Ok("cancelled".into());
                    }
                }
                let ctx = &active;
                if session_id.is_empty() {
                    let res = ctx
                        .request("session/new", json!({"cwd":ctx.vault,"mcpServers":[]}))
                        .await
                        .map_err(|e| format!("could not start an AI session: {e}"))?;
                    session_id = res["sessionId"]
                        .as_str()
                        .filter(|s| !s.is_empty())
                        .ok_or("session/new missing sessionId")?
                        .to_owned();
                    let current = current_model(&res).unwrap_or_default();
                    ctx.remember_levels(&session_id, &res);
                    let models = parse_models(&res);
                    ctx.models
                        .lock()
                        .unwrap()
                        .insert(session_id.clone(), current.into());
                    let switch = match preferred_model
                        .as_deref()
                        .filter(|v| !v.is_empty() && *v != current)
                    {
                        Some(value) if models.iter().any(|(v, _)| v == value) => {
                            ctx.set_model(&session_id, value).await
                        }
                        Some(value) => Err(format!("model {value} unavailable")),
                        None => Ok(()),
                    };
                    let current_model = ctx.models.lock().unwrap()[&session_id].clone();
                    ctx.emit(UiEvent::SessionCreated {
                        chat_id,
                        session_id: session_id.clone(),
                        current_model,
                        models,
                    });
                    // A failed preference must not silently bill the default provider.
                    switch.map_err(|e| format!("set default model: {e}"))?;
                } else {
                    ctx.resume_if_needed(&session_id).await?;
                    let model = preferred_model
                        .clone()
                        .or_else(|| ctx.models.lock().unwrap().get(&session_id).cloned());
                    if let Some(value) = model {
                        // Resume alone retains a manual child's persisted variant,
                        // even when the uninjected catalog has no effort control.
                        // Reapplying the model clears unavailable variants through
                        // normal ACP; it does not invent an unadvertised Default.
                        ctx.set_model(&session_id, &value).await?;
                    }
                }
                if !compact { ctx.set_effort(&session_id, effort.as_deref()).await?; }
                // A stop during session/model setup must prevent the prompt.
                // Once submitted, let ACP finish draining file and tool events
                // before we offer review or accept another message.
                if stop.try_recv().is_ok() {
                    return Ok("cancelled".into());
                }
                let prompt = run_prompt(&ctx, &session_id, text, context);
                tokio::pin!(prompt);
                tokio::select! {
                    biased;
                    reply = &mut prompt => reply,
                    _ = &mut stop => {
                        ctx.clear_permissions(&session_id);
                        ctx.notify("session/cancel", json!({"sessionId":session_id}));
                        prompt.await
                    }
                }
            }
            .await;
            active.clear_permissions(&session_id);
            active
                .tools
                .lock()
                .unwrap()
                .retain(|(sid, _), _| sid != &session_id);
            if let Some(mut child) = temporary {
                let _ = child.kill().await;
            }
            let (stop_reason, error) = match result {
                Ok(reason) => (Some(reason), None),
                Err(e) => (None, Some(e)),
            };
            ctx.emit(UiEvent::TurnDone {
                chat_id,
                session_id,
                stop_reason,
                error,
            });
        }
        WorkerCmd::Decide { .. } | WorkerCmd::Levels { .. } => {
            unreachable!("control messages bypass the session queue")
        }
    }
}

async fn run_prompt(
    ctx: &Ctx,
    session_id: &str,
    text: String,
    context: Option<String>,
) -> Result<String, String> {
    let mut blocks = Vec::new();
    // ACP recognizes /compact only when it is the prompt's first text. Never
    // prepend page context or turn it into an ordinary provider instruction.
    let compact = is_compact(&text);
    if !compact && let Some(c) = context.filter(|c| !c.trim().is_empty()) {
        blocks.push(json!({"type": "text", "text": c}));
    }
    blocks.push(json!({"type": "text", "text": if compact { "/compact" } else { &text }}));
    let result = ctx
        .request(
            "session/prompt",
            json!({"sessionId": session_id, "prompt": blocks}),
        )
        .await?;
    result["stopReason"]
        .as_str()
        .map(str::to_owned)
        .ok_or_else(|| "session/prompt missing stopReason".into())
}

fn thought_level(res: &Value) -> Option<&Value> {
    res["configOptions"]
        .as_array()?
        .iter()
        .find(|o| o["category"] == "thought_level" || o["id"] == "effort")
}

const MANUAL_LEVELS: [(&str, &str); 5] = [
    ("low", "Low"),
    ("medium", "Middle"),
    ("high", "High"),
    ("xhigh", "XHigh"),
    ("max", "Max"),
];
const MANUAL_WARNING: &str =
    "Manual setting. The provider may ignore or reject unsupported levels.";

fn thinking_controls(res: &Value) -> Result<Value, String> {
    let invalid = "OpenCode returned invalid thinking controls. Refresh models and try again.";
    let options = res["configOptions"].as_array().ok_or(invalid)?;
    let mut ids = std::collections::HashSet::new();
    for option in options {
        let id = option["id"]
            .as_str()
            .filter(|s| !s.is_empty())
            .ok_or(invalid)?;
        let kind = option["type"]
            .as_str()
            .filter(|s| !s.is_empty())
            .ok_or(invalid)?;
        if !ids.insert(id)
            || option.get("name").is_some_and(|v| !v.is_string())
            || option.get("category").is_some_and(|v| !v.is_string())
            || kind == "select" && !option["options"].is_array()
        {
            return Err(invalid.into());
        }
    }
    let mut found = options
        .iter()
        .filter(|o| o["category"] == "thought_level" || o["id"] == "effort");
    if let Some(level) = found.next() {
        if found.next().is_some()
            || level["id"].as_str().is_none_or(str::is_empty)
            || level["type"] != "select"
        {
            return Err(invalid.into());
        }
        let entries = level["options"]
            .as_array()
            .filter(|v| !v.is_empty())
            .ok_or(invalid)?;
        let mut seen = std::collections::HashSet::new();
        for entry in entries {
            let id = entry["value"]
                .as_str()
                .filter(|s| !s.is_empty())
                .ok_or(invalid)?;
            if !seen.insert(id) || entry.get("name").is_some_and(|v| !v.is_string()) {
                return Err(invalid.into());
            }
        }
        let current = match level.get("currentValue") {
            None | Some(Value::Null) => None,
            Some(value) => Some(value.as_str().filter(|s| seen.contains(s)).ok_or(invalid)?),
        };
        return Ok(
            json!({"levels":level_options(Some(level)),"currentValue":current,"source":"provider","warning":null}),
        );
    }
    Ok(
        json!({"levels":MANUAL_LEVELS,"currentValue":null,"source":"manual","warning":MANUAL_WARNING}),
    )
}

fn add_manual_variants(config: &mut Value, model: &str) -> Result<(), String> {
    let (provider, model) = model
        .split_once('/')
        .filter(|(p, m)| !p.is_empty() && !m.is_empty())
        .ok_or("Invalid model for manual thinking")?;
    let fields: Vec<_> = ["provider", "providers"]
        .into_iter()
        .filter(|field| config[*field][provider].is_object())
        .collect();
    if fields.len() != 1 || !crate::providers::enabled(config, provider) {
        return Err("Manual thinking requires one enabled, configured provider.".into());
    }
    let entry = config[fields[0]][provider]["models"][model]
        .as_object_mut()
        .ok_or("This model has no configurable entry for manual thinking.")?;
    let native = fields[0] == "providers";
    if entry.get("variants").is_some_and(|v| {
        if native {
            v.as_array().is_none_or(|v| !v.is_empty())
        } else {
            v.as_object().is_none_or(|v| !v.is_empty())
        }
    }) {
        return Err("This model has configured variants that OpenCode did not expose. Refresh models instead of overriding them.".into());
    }
    entry.insert(
        "variants".into(),
        if native {
            Value::Array(
                MANUAL_LEVELS
                    .iter()
                    .map(|(id, _)| json!({"id":id,"settings":{"reasoningEffort":id}}))
                    .collect(),
            )
        } else {
            Value::Object(
                MANUAL_LEVELS
                    .iter()
                    .map(|(id, _)| ((*id).into(), json!({"reasoningEffort":id})))
                    .collect(),
            )
        },
    );
    Ok(())
}

fn level_options(option: Option<&Value>) -> Vec<(String, String)> {
    let mut levels = vec![];
    if let Some(entries) = option.and_then(|v| v["options"].as_array()) {
        for entry in entries {
            if let Some(id) = entry["value"].as_str().filter(|id| !id.is_empty()) {
                levels.push((
                    id.to_owned(),
                    entry["name"].as_str().unwrap_or(id).to_owned(),
                ));
            }
        }
    }
    levels
}

#[test]
fn levels_preserve_runtime_variants_and_omit_private_metadata() {
    let res = json!({"configOptions":[{"id":"mode","options":[{"value":"build"}]},{"id":"custom","category":"thought_level","options":[{"value":"swift","name":"Fast","settings":{"private":true}},{"value":"persistent"},{"value":"default","name":"Default"}]}]});
    assert_eq!(
        json!(level_options(thought_level(&res))),
        json!([
            ["swift", "Fast"],
            ["persistent", "persistent"],
            ["default", "Default"]
        ])
    );
    assert!(level_options(thought_level(&json!({"configOptions":[]}))).is_empty());
}

#[test]
fn thinking_discovery_is_exact_and_fails_closed() {
    let provider = json!({"configOptions":[{"id":"custom","category":"thought_level","type":"select",
        "currentValue":"careful","options":[{"value":"careful","name":"  Careful / v2!  "},{"value":"swift","name":"FAST"}]}]});
    let controls = thinking_controls(&provider).unwrap();
    assert_eq!(
        controls["levels"],
        json!([["careful", "  Careful / v2!  "], ["swift", "FAST"]])
    );
    assert_eq!(controls["currentValue"], "careful");
    assert_eq!(controls["source"], "provider");
    let mut missing = provider.clone();
    missing["configOptions"][0]
        .as_object_mut()
        .unwrap()
        .remove("currentValue");
    assert!(thinking_controls(&missing).unwrap()["currentValue"].is_null());
    let manual = thinking_controls(&json!({"configOptions":[]})).unwrap();
    assert_eq!(
        manual["levels"],
        json!([
            ["low", "Low"],
            ["medium", "Middle"],
            ["high", "High"],
            ["xhigh", "XHigh"],
            ["max", "Max"]
        ])
    );
    assert!(manual["currentValue"].is_null());
    assert_eq!(manual["warning"], MANUAL_WARNING);
    for bad in [
        json!({}),
        json!({"configOptions":null}),
        json!({"configOptions":[null]}),
        json!({"configOptions":[{}]}),
        json!({"configOptions":[{"id":"model","type":"select","options":null}]}),
        json!({"configOptions":[{"id":"effort","type":"select","options":[]}]}),
        json!({"configOptions":[{"id":"effort","type":"select","options":[{"name":"missing value"}]}]}),
    ] {
        assert!(thinking_controls(&bad).is_err());
    }
    let mut invalid = provider.clone();
    invalid["configOptions"][0]["currentValue"] = json!("not-advertised");
    assert!(thinking_controls(&invalid).is_err());
}

#[test]
fn even_singleton_default_is_genuine_provider_metadata() {
    let default = json!({"configOptions":[{"id":"effort","category":"thought_level","type":"select","currentValue":"default",
        "options":[{"value":"default","name":"Default"}]}]});
    let controls = thinking_controls(&default).unwrap();
    assert_eq!(controls["source"], "provider");
    assert_eq!(controls["levels"], json!([["default", "Default"]]));
    assert_eq!(controls["currentValue"], "default");
    assert!(controls["warning"].is_null());
    let mut real = default.clone();
    real["configOptions"][0]["options"][0]["name"] = json!("Provider default!");
    assert_eq!(thinking_controls(&real).unwrap()["source"], "provider");
}

#[test]
fn manual_variants_are_child_only_and_preserve_both_provider_shapes() {
    for field in ["provider", "providers"] {
        let mut source = json!({"permission":{"bash":"deny"},"enabled_providers":["test"]});
        source[field] = json!({"test":{"models":{"nested/model":{"name":"Exact"}},"settings":{"apiKey":"private"}}});
        let original = source.clone();
        let mut child = source.clone();
        add_manual_variants(&mut child, "test/nested/model").unwrap();
        assert_eq!(source, original);
        assert_eq!(child["permission"], original["permission"]);
        assert_eq!(child["enabled_providers"], original["enabled_providers"]);
        assert_eq!(
            child[field]["test"]["settings"],
            original[field]["test"]["settings"]
        );
        assert!(
            child[if field == "provider" {
                "providers"
            } else {
                "provider"
            }]
            .is_null()
        );
        let variants = &child[field]["test"]["models"]["nested/model"]["variants"];
        for (index, (id, _)) in MANUAL_LEVELS.iter().enumerate() {
            if field == "providers" {
                assert_eq!(
                    variants[index],
                    json!({"id":id,"settings":{"reasoningEffort":id}})
                );
            } else {
                assert_eq!(variants[*id]["reasoningEffort"], *id);
            }
        }
        assert!(add_manual_variants(&mut child, "test/nested/model").is_err());
        assert!(add_manual_variants(&mut source, "test/absent").is_err());
        child[field]["test"]["models"]["nested/model"]
            .as_object_mut()
            .unwrap()
            .remove("variants");
        assert_eq!(child, original);
        source[field]["test"]["models"]["nested/model"]["variants"] = if field == "providers" {
            json!([])
        } else {
            json!({})
        };
        add_manual_variants(&mut source, "test/nested/model").unwrap();
        let mut malformed = original;
        malformed[field]["test"]["models"]["nested/model"]["variants"] = if field == "providers" {
            json!({})
        } else {
            json!([])
        };
        assert!(add_manual_variants(&mut malformed, "test/nested/model").is_err());
    }
}

#[cfg(test)]
fn test_context() -> (Arc<Ctx>, mpsc::UnboundedReceiver<String>) {
    let (writer, wire) = mpsc::unbounded_channel();
    let ctx = Arc::new(Ctx {
        access: Access::ReadOnly,
        permissions: Mutex::default(),
        events: Default::default(),
        waker: Default::default(),
        vault: PathBuf::new(),
        tools: Mutex::default(),
        models: Mutex::default(),
        levels: Mutex::default(),
        writer,
        pending: Mutex::new(Some(HashMap::new())),
        disconnected: Notify::new(),
        next_id: AtomicU64::new(1),
        trace: None,
        executable: PathBuf::new(),
        home: PathBuf::new(),
        config: json!({}),
        delegates: Mutex::default(),
    });
    (ctx, wire)
}

#[test]
fn permission_requests_follow_existing_access_levels() {
    for access in [Access::ReadOnly, Access::Ask, Access::Review, Access::Allow] {
        let (mut ctx, mut wire) = test_context();
        Arc::get_mut(&mut ctx).unwrap().access = access;
        handle_message(&ctx, json!({"jsonrpc":"2.0","id":42,"method":"session/request_permission","params":{
            "sessionId":"test","toolCall":{"title":"Fixture call","kind":"other"},
            "options":[{"kind":"allow_once","optionId":"once"},{"kind":"reject_once","optionId":"reject"}]
        }}));
        if matches!(access, Access::Ask | Access::Review) {
            assert!(wire.try_recv().is_err());
            let events = std::mem::take(&mut *ctx.events.lock().unwrap());
            let UiEvent::Permission { request, .. } = events.front().unwrap() else { panic!("Expected approval") };
            ctx.decide(*request, true);
        } else {
            assert!(ctx.events.lock().unwrap().is_empty());
        }
        let reply: Value = serde_json::from_str(&wire.try_recv().unwrap()).unwrap();
        assert_eq!(reply["id"], 42);
        assert_eq!(reply["result"]["outcome"]["outcome"], if access == Access::ReadOnly { "cancelled" } else { "selected" });
        if access != Access::ReadOnly { assert_eq!(reply["result"]["outcome"]["optionId"], "once"); }
        assert!(ctx.permissions.lock().unwrap().is_empty());
    }
}

#[tokio::test]
async fn compact_is_a_bare_acp_command_and_status_never_exposes_the_private_summary() {
    let (ctx,mut wire)=test_context();let copy=ctx.clone();
    let task=tokio::spawn(async move {run_prompt(&copy,"existing-session"," /CoMPACT ".into(),Some("page context must not prefix command".into())).await});
    let request:Value=serde_json::from_str(&wire.recv().await.unwrap()).unwrap();
    assert_eq!(request["method"],"session/prompt");
    assert_eq!(request["params"]["prompt"],json!([{"type":"text","text":"/compact"}]));
    handle_message(&ctx,json!({"jsonrpc":"2.0","id":request["id"],"result":{"stopReason":"end_turn"}}));
    task.await.unwrap().unwrap();
    map_update(&ctx,"existing-session",&json!({"sessionUpdate":"session_info_update","_meta":{"opencode/compaction":{"status":"completed","summary":"private fixture summary"}}}));
    map_update(&ctx,"existing-session",&json!({"sessionUpdate":"compaction_update","status":"failed","error":{"message":"private fixture response"}}));
    let events=ctx.events.lock().unwrap();let public=serde_json::to_string(&*events).unwrap();
    assert!(matches!(&events[0],UiEvent::Compaction{status,..} if status=="completed"));
    assert!(!public.contains("private fixture"));
    assert!(!is_compact("Please explain /compact"));assert!(!is_compact("/compact more"));
}

#[tokio::test]
async fn abandoned_requests_leave_no_pending_reply_and_disconnect_finishes_dispatch() {
    let (ctx, mut wire) = test_context();
    let clone = ctx.clone();
    let task = tokio::spawn(async move { clone.request("session/new", json!({})).await });
    wire.recv().await.unwrap();
    task.abort();
    let _ = task.await;
    assert!(ctx.pending.lock().unwrap().as_ref().unwrap().is_empty());

    let (_stop, stop) = oneshot::channel();
    let task = tokio::spawn(dispatch(ctx.clone(), WorkerCmd::Prompt {
        chat_id: 42, stop, acp_session: None, text: "test".into(), context: None,
        preferred_model: None, effort: None, manual_effort: false,
    }));
    wire.recv().await.unwrap();
    ctx.disconnect();
    task.await.unwrap();
    let events = ctx.events.lock().unwrap();
    assert_eq!(events.len(), 1);
    assert!(matches!(events.front(), Some(UiEvent::TurnDone { chat_id: 42, error: Some(_), .. })));
}

#[test]
fn stream_batching_preserves_session_and_event_boundaries() {
    let (ctx, _wire) = test_context();
    for (id, part) in [("a", "hello"), ("a", " 🌎"), ("b", "other")] {
        ctx.emit(UiEvent::MessageDelta { session_id: id.into(), text: part.into() });
    }
    ctx.emit(UiEvent::Status("ready".into()));
    ctx.emit(UiEvent::MessageDelta { session_id: "b".into(), text: "last".into() });
    let events = ctx.events.lock().unwrap();
    assert_eq!(events.len(), 4);
    assert!(matches!(&events[0], UiEvent::MessageDelta { text, .. } if text == "hello 🌎"));
    assert!(matches!(&events[1], UiEvent::MessageDelta { text, .. } if text == "other"));
}

#[tokio::test]
async fn ordinary_resumed_turn_reapplies_same_model_before_prompt() {
    for preferred_model in [Some("test/no-controls".into()), None] {
        let (ctx, mut wire) = test_context();
        ctx.models
            .lock()
            .unwrap()
            .insert("s".into(), "test/no-controls".into());
        ctx.remember_levels("s", &json!({"configOptions":[]}));
        let (_stop, stop) = oneshot::channel();
        let active = ctx.clone();
        let task = tokio::spawn(async move {
            dispatch(
                active,
                WorkerCmd::Prompt {
                    chat_id: 1,
                    stop,
                    acp_session: Some("s".into()),
                    text: "ordinary".into(),
                    context: None,
                    preferred_model,
                    effort: None,
                    manual_effort: false,
                },
            )
            .await;
        });
        for (method, params, result) in [
            (
                "session/set_config_option",
                json!({"sessionId":"s","configId":"model","value":"test/no-controls"}),
                json!({"configOptions":[{"id":"model","currentValue":"test/no-controls"}]}),
            ),
            (
                "session/prompt",
                json!({"sessionId":"s","prompt":[{"type":"text","text":"ordinary"}]}),
                json!({"stopReason":"end_turn"}),
            ),
        ] {
            let line = tokio::time::timeout(Duration::from_secs(1), wire.recv())
                .await
                .unwrap()
                .unwrap();
            let request: Value = serde_json::from_str(&line).unwrap();
            assert_eq!(request["method"], method);
            assert_eq!(request["params"], params);
            handle_message(&ctx, json!({"id":request["id"],"result":result}));
        }
        task.await.unwrap();
        assert!(wire.try_recv().is_err());
        assert!(matches!(
            ctx.events.lock().unwrap().back(),
            Some(UiEvent::TurnDone { error: None, .. })
        ));
    }
}

#[tokio::test]
async fn explicit_default_is_applied_despite_equal_cached_current_value() {
    let (ctx, mut wire) = test_context();
    let level = json!({"id":"effort","category":"thought_level","type":"select","currentValue":"default",
        "options":[{"value":"high","name":"High"},{"value":"default","name":"Default"}]});
    ctx.remember_levels("s", &json!({"configOptions":[level.clone()]}));
    let selected = ctx.clone();
    let task = tokio::spawn(async move { selected.set_effort("s", Some("default")).await });
    let line = tokio::time::timeout(Duration::from_secs(1), wire.recv())
        .await
        .unwrap()
        .unwrap();
    let request: Value = serde_json::from_str(&line).unwrap();
    assert_eq!(request["params"]["value"], "default");
    handle_message(
        &ctx,
        json!({"id":request["id"],"result":{"configOptions":[level.clone()]}}),
    );
    task.await.unwrap().unwrap();
    let mut updated = level;
    updated["currentValue"] = json!("high");
    map_update(
        &ctx,
        "s",
        &json!({"sessionUpdate":"config_option_update","configOptions":[updated]}),
    );
    assert_eq!(ctx.levels.lock().unwrap()["s"]["currentValue"], "high");
}

fn model_config(res: &Value) -> Option<&Value> {
    res["configOptions"]
        .as_array()?
        .iter()
        .find(|o| o["id"] == "model")
}

fn current_model(res: &Value) -> Option<&str> {
    model_config(res)?["currentValue"]
        .as_str()
        .filter(|s| !s.is_empty())
}

fn parse_models(res: &Value) -> Vec<(String, String)> {
    let mut models = Vec::new();
    let mut seen = std::collections::HashSet::new();
    if let Some(options) = model_config(res).and_then(|o| o["options"].as_array()) {
        for m in options {
            if let Some(value) = m["value"]
                .as_str()
                .filter(|v| !v.is_empty() && seen.insert(*v))
            {
                models.push((value.into(), m["name"].as_str().unwrap_or(value).into()));
            }
        }
    }
    models
}

fn handle_message(ctx: &Arc<Ctx>, msg: Value) {
    let has_id = msg.get("id").map(|v| !v.is_null()).unwrap_or(false);
    let has_method = msg.get("method").and_then(|m| m.as_str());
    if let Some(method) = has_method {
        if has_id {
            // Agent -> client request.
            let id = msg["id"].clone();
            match method {
                "session/request_permission" => {
                    let params = &msg["params"];
                    let call = &params["toolCall"];
                    let option = params["options"]
                        .as_array()
                        .and_then(|choices| choices.iter().find(|c| c["kind"] == "allow_once"))
                        .and_then(|c| c["optionId"].as_str());
                    if ctx.access == Access::Allow
                        && params["sessionId"].is_string()
                        && let Some(allow) = option
                    {
                        ctx.write_line(&json!({"jsonrpc":"2.0","id":id,"result":{"outcome":{"outcome":"selected","optionId":allow}}}));
                        return;
                    }
                    if matches!(ctx.access, Access::Ask | Access::Review)
                        && let (Some(session), Some(allow)) = (params["sessionId"].as_str(), option)
                    {
                        let request = NEXT_PERMISSION.fetch_add(1, Ordering::Relaxed);
                        let title = call["title"].as_str().unwrap_or("Use an AI tool");
                        let path = call["locations"][0]["path"]
                            .as_str()
                            .or_else(|| call["rawInput"]["filePath"].as_str());
                        let title = match path {
                            Some(p) if !title.contains(p) => format!("{title} · {p}"),
                            _ => title.into(),
                        };
                        ctx.permissions
                            .lock()
                            .unwrap()
                            .insert(request, (id, json!(allow), session.into()));
                        ctx.emit(UiEvent::Permission {
                            request,
                            session_id: session.into(),
                            title,
                        });
                        return;
                    }
                    let result = json!({"outcome":{"outcome":"cancelled"}});
                    ctx.write_line(&json!({"jsonrpc": "2.0", "id": id, "result": result}));
                }
                "fs/read_text_file" | "fs/write_text_file" => {
                    let write = method == "fs/write_text_file";
                    if write && ctx.access == Access::ReadOnly {
                        ctx.write_line(&json!({"jsonrpc":"2.0","id":id,"error":{"code":-32000,"message":"Read-only notebook"}}));
                        return;
                    }
                    let ctx = ctx.clone();
                    tokio::task::spawn_blocking(move || {
                        let reply = match file_request(&ctx, &msg["params"], write) {
                            Ok(result) => json!({"jsonrpc":"2.0", "id":id, "result":result}),
                            Err(error) => json!({"jsonrpc":"2.0", "id":id, "error":error}),
                        };
                        ctx.write_line(&reply);
                    });
                }
                other => {
                    ctx.log(&format!("UNHANDLED AGENT REQUEST {other}"));
                    ctx.write_line(&json!({"jsonrpc": "2.0", "id": id, "error": {"code": -32601, "message": format!("client does not implement {other}")}}));
                }
            }
        } else if method == "session/update"
            && let Some(session_id) = msg["params"]["sessionId"].as_str()
        {
            map_update(ctx, session_id, &msg["params"]["update"]);
        }
        return;
    }
    // Response to one of our requests.
    if let Some(id) = msg["id"].as_u64() {
        let tx = ctx
            .pending
            .lock()
            .unwrap()
            .as_mut()
            .and_then(|p| p.remove(&id));
        if let Some(tx) = tx {
            let result = match msg.get("error") {
                Some(err) => Err(err_text(err)),
                None => msg
                    .get("result")
                    .cloned()
                    .ok_or_else(|| "missing JSON-RPC result".into()),
            };
            let _ = tx.send(result);
        }
    }
}

fn file_request(ctx: &Ctx, params: &Value, write: bool) -> Result<Value, Value> {
    let vault = &ctx.vault;
    let invalid = |message: &str| json!({"code": -32602, "message": message});
    let io = |e: std::io::Error| json!({"code": -32000, "message": e.to_string()});
    let path = params["path"]
        .as_str()
        .filter(|p| !p.is_empty())
        .ok_or_else(|| invalid("missing path"))?;
    let path = vault.join(path);
    let root = vault.canonicalize().map_err(io)?;
    // Resolve existing symlinks/junctions. For a new file, validate its parent before writing.
    let target = match path.symlink_metadata() {
        Err(e) if write && e.kind() == std::io::ErrorKind::NotFound => {
            let parent = path.parent().ok_or_else(|| invalid("invalid path"))?;
            let name = path
                .file_name()
                .ok_or_else(|| invalid("missing file name"))?;
            parent.canonicalize().map_err(io)?.join(name)
        }
        Err(e) => return Err(io(e)),
        Ok(_) => path.canonicalize().map_err(io)?,
    };
    if !target.starts_with(&root) {
        return Err(invalid("path outside vault"));
    }
    if write {
        let content = params["content"]
            .as_str()
            .ok_or_else(|| invalid("missing content"))?;
        let file = target
            .strip_prefix(&root)
            .unwrap()
            .to_string_lossy()
            .replace('\\', "/");
        if !file.starts_with("pages/") || !file.ends_with(".md") {
            return Err(invalid("Only Markdown pages can be written"));
        }
        let vault = crate::vault::Vault::new(vault.clone());
        let before = crate::store::agent_write(&vault, &file, content)
            .map_err(|message| json!({"code":-32000,"message":message}))?;
        ctx.emit(UiEvent::PageWritten {
            file,
            before,
            after: content.into(),
        });
        return Ok(json!({}));
    }
    let positive = |key: &str, default| match params.get(key) {
        None | Some(Value::Null) => Ok(default),
        Some(v) => v
            .as_u64()
            .and_then(|n| usize::try_from(n).ok())
            .filter(|n| *n > 0)
            .ok_or_else(|| invalid("expected a positive line or limit")),
    };
    let first = positive("line", 1)?;
    let limit = positive("limit", usize::MAX)?;
    let mut content = std::fs::read_to_string(target).map_err(io)?;
    if first != 1 || limit != usize::MAX {
        content = content
            .split_inclusive('\n')
            .skip(first - 1)
            .take(limit)
            .collect();
    }
    Ok(json!({"content": content}))
}

#[derive(Default, Clone)]
struct ToolState {
    title: String,
    kind: String,
    path: Option<String>,
    old_text: Option<String>,
    new_text: Option<String>,
}

fn tool_update(ctx: &Ctx, session_id: &str, update: &Value) {
    let Some(id) = update["toolCallId"].as_str() else {
        return;
    };
    let initial = update["sessionUpdate"] == "tool_call";
    let status =
        update["status"]
            .as_str()
            .unwrap_or(if initial { "pending" } else { "in_progress" });
    let key = (session_id.to_owned(), id.to_owned());
    // Completion updates often omit the tool's title and kind. Merge by session AND call ID.
    let mut state = ctx.tools.lock().unwrap().remove(&key).unwrap_or_default();
    if let Some(title) = update["title"].as_str().or_else(|| update["name"].as_str()) {
        state.title = title.into();
    }
    if let Some(kind) = update["kind"].as_str() {
        state.kind = kind.into();
    }
    if state.kind.is_empty() {
        state.kind = "other".into();
    }
    // The public event has room for one file. Keep the path and both texts from the same diff.
    let diff = update["content"]
        .as_array()
        .and_then(|items| items.iter().find(|i| i["type"] == "diff"));
    if let Some(diff) = diff {
        state.path = diff["path"].as_str().map(str::to_owned);
        state.old_text = diff["oldText"].as_str().map(str::to_owned);
        state.new_text = diff["newText"].as_str().map(str::to_owned);
    }
    if (state.path.is_none() || (state.old_text.is_none() && state.new_text.is_none()))
        && let Some(path) = update["locations"][0]["path"]
            .as_str()
            .or_else(|| update["rawInput"]["path"].as_str())
            .or_else(|| update["rawInput"]["filePath"].as_str())
    {
        state.path = Some(path.into());
    }
    if !matches!(status, "completed" | "failed" | "cancelled") {
        ctx.tools.lock().unwrap().insert(key, state.clone());
    }
    ctx.emit(UiEvent::ToolCall {
        session_id: session_id.into(),
        tool_call_id: id.into(),
        title: state.title,
        kind: state.kind,
        status: status.into(),
        path: state.path,
        old_text: state.old_text,
        new_text: state.new_text,
    });
}

fn map_update(ctx: &Ctx, session_id: &str, update: &Value) {
    let kind = update["sessionUpdate"].as_str().unwrap_or("");
    match kind {
        "compaction_update" if update["_meta"]["opencode/child-session"].is_null() => compaction_update(ctx, session_id, update),
        "agent_message_chunk" | "agent_thought_chunk" => {
            if let Some(text) = content_text(&update["content"]).filter(|s| !s.is_empty()) {
                let session_id = session_id.to_owned();
                ctx.emit(if kind == "agent_message_chunk" {
                    UiEvent::MessageDelta { session_id, text }
                } else {
                    UiEvent::ThoughtDelta { session_id, text }
                });
            }
        }
        "tool_call" | "tool_call_update" => tool_update(ctx, session_id, update),
        "session_info_update" => {
            if update["_meta"]["opencode/child-session"].is_null() && let Some(compaction) = update["_meta"].get("opencode/compaction") {
                compaction_update(ctx, session_id, compaction);
            }
            if let Some(retry) = update["_meta"].get("opencode/retry") {
                let status = if retry.is_null() {
                    "ready".into()
                } else {
                    let err = &retry["error"];
                    let message = err["message"].as_str().unwrap_or("provider unavailable");
                    // Only surface known diagnostics; arbitrary response bodies can contain credentials.
                    let hint = match err["response"]["body"].as_str() {
                        Some("billing check failed") => " (billing check failed)",
                        Some("no available account") => " (no available account)",
                        _ => "",
                    };
                    format!("OpenCode retry {}: {message}{hint}", retry["attempt"])
                };
                ctx.emit(UiEvent::Status(status));
            }
            if let Some(t) = update["title"]
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                ctx.emit(UiEvent::SessionTitle {
                    session_id: session_id.to_string(),
                    title: t.to_string(),
                });
            }
        }
        "usage_update" => {
            let used = update["used"].as_u64().unwrap_or(0);
            let size = update["size"].as_u64().unwrap_or(0);
            ctx.emit(UiEvent::Usage {
                session_id: session_id.to_string(),
                used,
                size,
            });
        }
        "config_option_update" => {
            if thought_level(update).is_some() {
                ctx.remember_levels(session_id, update);
            }
            if let Some(current) = current_model(update) {
                ctx.remember_levels(session_id, update);
                ctx.model_changed(session_id, current);
            }
        }
        _ => {}
    }
}

fn compaction_update(ctx: &Ctx, session_id: &str, update: &Value) {
    let status = match update["status"].as_str() {
        Some("started" | "in_progress") => "started",
        Some("completed") => "completed",
        Some("failed" | "cancelled") => "failed",
        _ => return,
    };
    // Provider response bodies and the private compaction summary stay in the
    // engine. The UI needs status only, not arbitrary diagnostic contents.
    let compaction_id = update["compactionId"].as_str().or_else(|| update["messageId"].as_str()).unwrap_or_default().to_owned();
    ctx.emit(UiEvent::Compaction { session_id: session_id.into(), compaction_id, status: status.into(),
        error: (status == "failed").then(|| "Context compaction failed or was cancelled. Your pages are unchanged.".into()) });
}

fn content_text(content: &Value) -> Option<String> {
    match content {
        Value::Object(o) => {
            if o.get("type").and_then(|t| t.as_str()) == Some("text") {
                o.get("text")
                    .and_then(|t| t.as_str())
                    .map(|s| s.to_string())
            } else {
                None
            }
        }
        Value::Array(arr) => {
            let mut out = String::new();
            for item in arr {
                if let Some(t) = content_text(item) {
                    out.push_str(&t);
                }
            }
            if out.is_empty() { None } else { Some(out) }
        }
        _ => None,
    }
}
