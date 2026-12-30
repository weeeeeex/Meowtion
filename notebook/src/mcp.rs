//! Per-user MCP settings and explicit, tool-free connection checks.
//! Nothing is discovered in other applications or installed automatically.
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{collections::BTreeMap, fs, io::Write, path::Path, sync::Mutex, time::Duration};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};

const FILE: &str = "mcp.dpapi";
const LIMIT: usize = 2 * 1024 * 1024;
static WRITE: Mutex<()> = Mutex::new(());
static CHECKS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);

#[derive(Default, Serialize, Deserialize)]
struct Registry {
    servers: BTreeMap<String, Server>,
    switches: BTreeMap<String, bool>,
    next: u64,
}

#[derive(Clone, Serialize, Deserialize)]
pub(crate) struct Server {
    name: String,
    #[serde(rename = "type")]
    kind: String,
    #[serde(default)]
    url: String,
    #[serde(default)]
    command: String,
    #[serde(default)]
    args: Vec<String>,
    #[serde(default)]
    environment: BTreeMap<String, String>,
    #[serde(default)]
    headers: BTreeMap<String, String>,
}

fn text(value: &str, max: usize) -> bool {
    !value.is_empty() && value.len() <= max && !value.chars().any(char::is_control)
}

fn endpoint(value: &str) -> Result<reqwest::Url, String> {
    let u = reqwest::Url::parse(value).map_err(|_| "Use a valid MCP endpoint URL.")?;
    let local = matches!(u.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    if !text(value, 4096)
        || !u.has_host()
        || !u.username().is_empty()
        || u.password().is_some()
        || u.fragment().is_some()
        || u.query().is_some()
        || !(u.scheme() == "https" || (local && u.scheme() == "http"))
    {
        return Err(
            "Use HTTPS (or localhost HTTP), without credentials, queries or fragments.".into(),
        );
    }
    Ok(u)
}

fn server(args: &Value) -> Result<Server, String> {
    let mut s: Server = serde_json::from_value(args.clone())
        .map_err(|_| "Check the server fields and JSON values.")?;
    s.name = s.name.trim().into();
    if !text(&s.name, 100) {
        return Err("Enter a server name (up to 100 characters).".into());
    }
    match s.kind.as_str() {
        "remote" => {
            s.url = s.url.trim().into();
            endpoint(&s.url)?;
            s.command.clear();
            s.args.clear();
            s.environment.clear();
        }
        "local" => {
            s.command = s.command.trim().into();
            if !text(&s.command, 4096)
                || s.command.contains(['{', '}'])
                || s.args.len() > 128
                || s.args
                    .iter()
                    .any(|v| v.len() > 16384 || v.contains(['\0', '\r', '\n']))
            {
                return Err("Enter an executable and at most 128 separate arguments.".into());
            }
            s.url.clear();
            s.headers.clear();
        }
        _ => return Err("Choose Local command or Remote HTTP.".into()),
    }
    if s.environment.len() > 64 || s.headers.len() > 64 {
        return Err("Use at most 64 variables or headers.".into());
    }
    for (key, value) in &s.environment {
        if !text(key, 128)
            || key.contains('=')
            || !key.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
            || value.len() > 16384
            || value.contains('\0')
        {
            return Err("Invalid environment variable.".into());
        }
    }
    for (key, value) in &s.headers {
        if reqwest::header::HeaderName::from_bytes(key.as_bytes()).is_err()
            || reqwest::header::HeaderValue::from_str(value).is_err()
            || value.len() > 16384
            || matches!(
                key.to_ascii_lowercase().as_str(),
                "host"
                    | "content-length"
                    | "content-type"
                    | "accept"
                    | "mcp-session-id"
                    | "mcp-protocol-version"
            )
        {
            return Err("Invalid or reserved HTTP header.".into());
        }
    }
    Ok(s)
}

impl Registry {
    fn load(dir: &Path) -> Result<Self, String> {
        let mut bytes = match fs::read(dir.join(FILE)) {
            Ok(v) if v.len() <= LIMIT => v,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Self::default()),
            _ => return Err("Cannot read MCP settings.".into()),
        };
        let mut plain = crate::providers::protect(&mut bytes, false)
            .map_err(|_| "Windows could not open MCP settings.")?;
        let result =
            serde_json::from_slice(&plain).map_err(|_| "Cannot parse MCP settings.".into());
        plain.fill(0);
        result
    }
    fn store(&self, dir: &Path) -> Result<(), String> {
        let mut plain = serde_json::to_vec(self).map_err(|_| "Cannot encode MCP settings.")?;
        if plain.len() > LIMIT / 2 {
            plain.fill(0);
            return Err("MCP settings are too large.".into());
        }
        let encrypted = crate::providers::protect(&mut plain, true);
        plain.fill(0);
        let bytes = encrypted.map_err(|_| "Windows could not protect MCP settings.")?;
        let tmp = dir.join(format!("mcp-{}.tmp", std::process::id()));
        let mut file = fs::File::create_new(&tmp).map_err(|_| "Cannot create MCP settings.")?;
        let result = file.write_all(&bytes).and_then(|_| file.sync_all());
        drop(file);
        if result
            .and_then(|_| fs::rename(&tmp, dir.join(FILE)))
            .is_err()
        {
            let _ = fs::remove_file(tmp);
            return Err("Cannot save MCP settings.".into());
        }
        Ok(())
    }
    fn definitions(&self, source: &Value) -> BTreeMap<String, Value> {
        let mut all: BTreeMap<String, Value> = source["mcp"]["servers"]
            .as_object()
            .into_iter()
            .flatten()
            .filter(|(_, s)| s.is_object())
            .map(|(id, s)| (id.clone(), s.clone()))
            .collect();
        for (id, s) in &self.servers {
            let value = if s.kind == "remote" {
                json!({"type":"remote","url":s.url,"headers":s.headers,"oauth":false,"codemode":false})
            } else {
                let command: Vec<_> = std::iter::once(&s.command).chain(s.args.iter()).collect();
                json!({"type":"local","command":command,"environment":s.environment,"codemode":false})
            };
            all.insert(id.clone(), value);
        }
        for (id, on) in &self.switches {
            if let Some(s) = all.get_mut(id) {
                s["disabled"] = json!(!on);
            }
        }
        all
    }
    fn list(&self, source: &Value) -> Value {
        json!(
            self.definitions(source)
                .into_iter()
                .map(|(id, value)| {
                    let local = self.servers.get(&id);
                    json!({"id":id,"name":local.map_or(id.as_str(), |s| &s.name),
                "type":value["type"],"enabled":value["disabled"] != true,
                "source":if local.is_some() {"meowtion"} else {"config"}})
                })
                .collect::<Vec<_>>()
        )
    }
}

pub fn manage(dir: &Path, op: &str, args: &Value) -> Result<Value, String> {
    let _guard = WRITE.lock().map_err(|_| "Reopen Meowtion.")?;
    let mut db = Registry::load(dir)?;
    let source = crate::acp::user_config()?;
    let id = args["id"].as_str().unwrap_or_default();
    let all = db.definitions(&source);
    match op {
        "mcpServers" => return Ok(db.list(&source)),
        "mcpServer" => {
            return db
                .servers
                .get(id)
                .map(|s| json!(s))
                .ok_or("Unknown editable MCP server.".into());
        }
        "toggleMcp" if all.contains_key(id) => {
            db.switches.insert(
                id.into(),
                args["enabled"].as_bool().ok_or("Missing state.")?,
            );
        }
        "removeMcp" if db.servers.contains_key(id) => {
            db.servers.remove(id);
            db.switches.remove(id);
        }
        "saveMcp" if args["id"].is_null() || db.servers.contains_key(id) => {
            let s = server(args)?;
            if db
                .servers
                .iter()
                .any(|(key, old)| key != id && old.name.eq_ignore_ascii_case(&s.name))
            {
                return Err("An MCP server already uses that name.".into());
            }
            let key = if id.is_empty() {
                if all.len() >= 64 {
                    return Err("Use at most 64 MCP servers.".into());
                }
                loop {
                    db.next += 1;
                    let key = format!("meowtion-mcp-{}", db.next);
                    if !all.contains_key(&key) {
                        break key;
                    }
                }
            } else {
                id.to_owned()
            };
            // Adding a server never executes it. Enabling is an explicit second step.
            db.switches.entry(key.clone()).or_insert(false);
            db.servers.insert(key, s);
        }
        _ => return Err("Unknown MCP server.".into()),
    }
    db.store(dir)?;
    Ok(db.list(&source))
}

pub fn apply(
    dir: &Path,
    source: &Value,
    config: &mut Value,
    access: crate::acp::Access,
) -> Result<(), String> {
    let db = Registry::load(dir)?;
    let all = db.definitions(source);
    // Keep the notebook's existing default-deny boundaries when adding native
    // V2 rules. A permissions array must not accidentally restore engine defaults.
    let mut permissions = vec![json!({"action":"*","resource":"*","effect":"deny"})];
    if let Some(legacy) = config["permission"].as_object() {
        for (action, rule) in legacy.iter().filter(|(key, _)| key.as_str() != "*") {
            let action = match action.as_str() {
                "bash" => "shell",
                "task" => "subagent",
                action => action,
            };
            if let Some(effect) = rule.as_str() {
                permissions.push(json!({"action":action,"resource":"*","effect":effect}));
            } else if let Some(resources) = rule.as_object() {
                if let Some(effect) = resources.get("*") {
                    permissions.push(json!({"action":action,"resource":"*","effect":effect}));
                }
                for (resource, effect) in resources.iter().filter(|(key, _)| key.as_str() != "*") {
                    permissions.push(json!({"action":action,"resource":resource,"effect":effect}));
                }
            }
        }
    }
    for id in all.keys() {
        let normalized: String = id
            .chars()
            .map(|c| {
                if c.is_ascii_alphanumeric() || c == '_' || c == '-' {
                    c
                } else {
                    '_'
                }
            })
            .collect();
        let action = format!("{normalized}_*");
        let effect = access.mcp();
        config["permission"][&action] = json!(effect);
        permissions.push(json!({"action":action,"resource":"*","effect":effect}));
        permissions
            .push(json!({"action":"opencode_list_mcp_resources","resource":id,"effect":effect}));
        permissions.push(json!({"action":"opencode_read_mcp_resource","resource":format!("{id}:*"),"effect":effect}));
    }
    if !all.is_empty() {
        config["mcp"] = json!({"servers":all});
        config["permissions"] = json!(permissions);
    }
    Ok(())
}

fn configured(dir: &Path, id: &str) -> Result<Server, String> {
    let _guard = WRITE.lock().map_err(|_| "Reopen Meowtion.")?;
    let db = Registry::load(dir)?;
    if let Some(s) = db.servers.get(id) {
        return Ok(s.clone());
    }
    let source = crate::acp::user_config()?;
    let v = &source["mcp"]["servers"][id];
    let mut args = v.clone();
    if !args.is_object() {
        return Err("Unknown MCP server.".into());
    }
    args["name"] = json!(id);
    if v["type"] == "local" {
        let command = v["command"]
            .as_array()
            .ok_or("Invalid configured command.")?;
        args["command"] = command.first().cloned().unwrap_or(Value::Null);
        args["args"] = json!(command.iter().skip(1).collect::<Vec<_>>());
    }
    server(&args)
}

fn expand(value: &str) -> Result<String, String> {
    let mut out = String::new();
    let mut rest = value;
    while let Some((before, tail)) = rest.split_once("{env:") {
        let (key, after) = tail
            .split_once('}')
            .ok_or("Invalid environment reference.")?;
        if key.is_empty() || !key.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
            return Err("Invalid environment reference.".into());
        }
        out.push_str(before);
        out.push_str(&std::env::var(key).map_err(
            |_| "A referenced environment variable is not set. Restart Meowtion after setting it.",
        )?);
        rest = after;
    }
    out.push_str(rest);
    Ok(out)
}

fn initialize() -> Value {
    json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{
        "protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"Meowtion connection check","version":env!("CARGO_PKG_VERSION")}}})
}
fn initialized() -> Value {
    json!({"jsonrpc":"2.0","method":"notifications/initialized"})
}
fn tools(cursor: Option<&str>) -> Value {
    json!({"jsonrpc":"2.0","id":2,"method":"tools/list","params":cursor.map(|v| json!({"cursor":v})).unwrap_or(json!({}))})
}
fn response(v: &Value, id: u64) -> Result<Option<Value>, String> {
    if v["id"].as_u64() != Some(id) || v.get("method").is_some() {
        return Ok(None);
    }
    if v.get("error").is_some() {
        return Err("The server rejected the MCP handshake or tool listing.".into());
    }
    v.get("result")
        .cloned()
        .map(Some)
        .ok_or("The server returned an invalid MCP response.".into())
}
fn initialized_result(value: &Value) -> Result<String, String> {
    let protocol = value["protocolVersion"]
        .as_str()
        .filter(|v| {
            matches!(
                *v,
                "2024-11-05" | "2025-03-26" | "2025-06-18" | "2025-11-25"
            )
        })
        .ok_or("The server returned an unsupported MCP protocol version.")?;
    if !value["serverInfo"]["name"].is_string() || !value["capabilities"].is_object() {
        return Err("The server returned an invalid MCP initialization.".into());
    }
    Ok(protocol.into())
}
fn add_tools(value: &Value, names: &mut Vec<String>) -> Result<Option<String>, String> {
    for tool in value["tools"]
        .as_array()
        .ok_or("The server returned an invalid tool list.")?
    {
        let name = tool["name"]
            .as_str()
            .filter(|s| text(s, 256))
            .ok_or("Invalid MCP tool name.")?;
        if names.len() >= 4096 {
            return Err("This check supports at most 4096 tools.".into());
        }
        names.push(name.into());
    }
    match value.get("nextCursor") {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(cursor)) if text(cursor, 4096) => Ok(Some(cursor.clone())),
        _ => Err("The server returned an invalid pagination cursor.".into()),
    }
}

async fn write_json(out: &mut (impl AsyncWriteExt + Unpin), value: &Value) -> Result<(), String> {
    let line = format!("{value}\n");
    out.write_all(line.as_bytes())
        .await
        .map_err(|_| "The MCP process closed its input.")?;
    out.flush()
        .await
        .map_err(|_| "The MCP process closed its input.".into())
}
async fn read_json(
    input: &mut (impl AsyncBufReadExt + Unpin),
    out: &mut (impl AsyncWriteExt + Unpin),
    id: u64,
) -> Result<Value, String> {
    for _ in 0..256 {
        let mut bytes = Vec::new();
        let len = (&mut *input)
            .take((LIMIT + 1) as u64)
            .read_until(b'\n', &mut bytes)
            .await
            .map_err(|_| "Could not read the MCP process.")?;
        if len == 0 {
            return Err("The MCP process exited before completing the check.".into());
        }
        if len > LIMIT {
            return Err("The MCP response is too large.".into());
        }
        let v: Value = serde_json::from_slice(&bytes)
            .map_err(|_| "The MCP process wrote non-JSON data to stdout.")?;
        if let Some(result) = response(&v, id)? {
            return Ok(result);
        }
        if v.get("id").is_some() && v["method"].is_string() {
            let reply = if v["method"] == "ping" {
                json!({"jsonrpc":"2.0","id":v["id"],"result":{}})
            } else {
                json!({"jsonrpc":"2.0","id":v["id"],"error":{"code":-32601,"message":"Unavailable during a connection check"}})
            };
            write_json(out, &reply).await?;
        }
        // Do not fulfill sampling, elicitation, roots or any tool request during a check.
    }
    Err("Too many messages during the MCP check.".into())
}

async fn local_check(s: &Server, dir: &Path) -> Result<Vec<String>, String> {
    let check_home = dir.join("mcp-check");
    fs::create_dir_all(&check_home).map_err(|_| "Cannot create the MCP check directory.")?;
    let mut command = tokio::process::Command::new(&s.command);
    command
        .args(
            s.args
                .iter()
                .map(|v| expand(v))
                .collect::<Result<Vec<_>, _>>()?,
        )
        .current_dir(&check_home)
        .env_clear();
    for key in [
        "PATH",
        "SystemRoot",
        "WINDIR",
        "COMSPEC",
        "PATHEXT",
        "SystemDrive",
        "NUMBER_OF_PROCESSORS",
    ] {
        if let Some(v) = std::env::var_os(key) {
            command.env(key, v);
        }
    }
    command
        .env("HOME", &check_home)
        .env("USERPROFILE", &check_home)
        .env("APPDATA", check_home.join("Roaming"))
        .env("LOCALAPPDATA", check_home.join("Local"))
        .env("TEMP", &check_home)
        .env("TMP", &check_home);
    for (key, value) in &s.environment {
        command.env(key, expand(value)?);
    }
    command
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(0x08000000);
    let mut child = command
        .spawn()
        .map_err(|_| "Could not start the executable. Check its path and installation.")?;
    #[cfg(windows)]
    let _tree = ProcessTree::attach(&child)?;
    let result = async {
        let mut out = child.stdin.take().ok_or("The MCP process has no input.")?;
        let mut input = BufReader::new(
            child
                .stdout
                .take()
                .ok_or("The MCP process has no output.")?,
        );
        write_json(&mut out, &initialize()).await?;
        let init = read_json(&mut input, &mut out, 1).await?;
        initialized_result(&init)?;
        write_json(&mut out, &initialized()).await?;
        if init["capabilities"].get("tools").is_none() {
            return Ok(Vec::new());
        }
        let mut names = Vec::new();
        let mut cursor = None;
        for _ in 0..64 {
            write_json(&mut out, &tools(cursor.as_deref())).await?;
            cursor = add_tools(&read_json(&mut input, &mut out, 2).await?, &mut names)?;
            if cursor.is_none() {
                return Ok(names);
            }
        }
        Err("Too many MCP tool-list pages.".into())
    }
    .await;
    let _ = child.kill().await;
    let _ = child.wait().await;
    result
}

struct HttpCheck {
    client: reqwest::Client,
    url: reqwest::Url,
    headers: reqwest::header::HeaderMap,
    session: Option<reqwest::header::HeaderValue>,
    protocol: String,
}
impl HttpCheck {
    async fn send(&mut self, value: &Value, id: Option<u64>) -> Result<Option<Value>, String> {
        let mut request = self
            .client
            .post(self.url.clone())
            .headers(self.headers.clone())
            .header("Accept", "application/json, text/event-stream")
            .header("Content-Type", "application/json")
            .header("MCP-Protocol-Version", &self.protocol)
            .body(value.to_string());
        if let Some(session) = &self.session {
            request = request.header("Mcp-Session-Id", session);
        }
        let mut res = request
            .send()
            .await
            .map_err(|_| "Could not reach the MCP endpoint.")?;
        if matches!(res.status().as_u16(), 401 | 403) {
            return Err("Authentication required. Configure the server's authentication headers using environment references.".into());
        }
        if res.status().is_redirection() {
            return Err(
                "This endpoint redirects. Use its final MCP URL; headers were not forwarded."
                    .into(),
            );
        }
        if !res.status().is_success() {
            return Err(
                "The endpoint rejected the MCP request. Check its URL and transport.".into(),
            );
        }
        if let Some(session) = res.headers().get("mcp-session-id") {
            self.session = Some(session.clone());
        }
        let Some(id) = id else {
            return Ok(None);
        };
        let sse = res
            .headers()
            .get("content-type")
            .and_then(|v| v.to_str().ok())
            .is_some_and(|v| v.starts_with("text/event-stream"));
        let mut bytes = Vec::new();
        while let Some(chunk) = res
            .chunk()
            .await
            .map_err(|_| "Could not read the MCP response.")?
        {
            if bytes.len() + chunk.len() > LIMIT {
                return Err("The MCP response is too large.".into());
            }
            bytes.extend_from_slice(&chunk);
            if sse {
                if let Some(v) = sse_result(&bytes, id)? {
                    return Ok(Some(v));
                }
            }
        }
        if sse {
            return Err("The MCP event stream ended without a response.".into());
        }
        let v: Value =
            serde_json::from_slice(&bytes).map_err(|_| "The endpoint did not return MCP JSON.")?;
        response(&v, id)?
            .map(Some)
            .ok_or("The endpoint returned the wrong MCP response ID.".into())
    }
    async fn finish(&mut self) {
        if let Some(session) = self.session.take() {
            let _ = self
                .client
                .delete(self.url.clone())
                .headers(self.headers.clone())
                .header("Mcp-Session-Id", session)
                .header("MCP-Protocol-Version", &self.protocol)
                .timeout(Duration::from_secs(2))
                .send()
                .await;
        }
    }
}
impl Drop for HttpCheck {
    fn drop(&mut self) {
        // Timeout/cancellation must also close any temporary server-side session.
        if let Some(session) = self.session.take() {
            let (client, url, headers, protocol) = (
                self.client.clone(),
                self.url.clone(),
                self.headers.clone(),
                self.protocol.clone(),
            );
            tokio::spawn(async move {
                let _ = client
                    .delete(url)
                    .headers(headers)
                    .header("Mcp-Session-Id", session)
                    .header("MCP-Protocol-Version", protocol)
                    .timeout(Duration::from_secs(2))
                    .send()
                    .await;
            });
        }
    }
}

#[cfg(windows)]
struct ProcessTree(isize);
#[cfg(windows)]
impl ProcessTree {
    fn attach(child: &tokio::process::Child) -> Result<Self, String> {
        use windows_sys::Win32::System::JobObjects::*;
        // SAFETY: job settings have the exact ABI size; Tokio owns the child
        // process handle. Closing this RAII handle terminates its descendants.
        unsafe {
            let job = Self(CreateJobObjectW(std::ptr::null(), std::ptr::null()) as isize);
            if job.0 == 0 {
                return Err("Cannot isolate the MCP connection check.".into());
            }
            let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
            limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            if SetInformationJobObject(
                job.0 as _,
                JobObjectExtendedLimitInformation,
                (&raw const limits).cast(),
                std::mem::size_of_val(&limits) as u32,
            ) == 0
                || AssignProcessToJobObject(
                    job.0 as _,
                    child
                        .raw_handle()
                        .ok_or("Missing MCP process handle.")?
                        .cast(),
                ) == 0
            {
                return Err("Cannot isolate the MCP connection check.".into());
            }
            Ok(job)
        }
    }
}
#[cfg(windows)]
impl Drop for ProcessTree {
    fn drop(&mut self) {
        if self.0 != 0 {
            unsafe {
                windows_sys::Win32::Foundation::CloseHandle(self.0 as _);
            }
        }
    }
}
fn sse_result(bytes: &[u8], id: u64) -> Result<Option<Value>, String> {
    let text = std::str::from_utf8(bytes).map_err(|_| "Invalid UTF-8 in MCP event stream.");
    let Ok(text) = text else {
        return Ok(None);
    }; // a chunk can split a Unicode scalar
    let text = text.replace("\r\n", "\n");
    let mut events = text.split("\n\n").collect::<Vec<_>>();
    events.pop(); // never parse an incomplete event
    for event in events {
        let data = event
            .lines()
            .filter_map(|l| {
                l.strip_prefix("data:")
                    .map(|v| v.strip_prefix(' ').unwrap_or(v))
            })
            .collect::<Vec<_>>()
            .join("\n");
        if data.is_empty() {
            continue;
        }
        let v: Value =
            serde_json::from_str(&data).map_err(|_| "Invalid JSON in MCP event stream.")?;
        if let Some(result) = response(&v, id)? {
            return Ok(Some(result));
        }
    }
    Ok(None)
}
async fn remote_check(s: &Server) -> Result<Vec<String>, String> {
    let mut headers = reqwest::header::HeaderMap::new();
    for (key, v) in &s.headers {
        headers.insert(
            reqwest::header::HeaderName::from_bytes(key.as_bytes())
                .map_err(|_| "Invalid header name.")?,
            reqwest::header::HeaderValue::from_str(&expand(v)?)
                .map_err(|_| "Invalid expanded header value.")?,
        );
    }
    let mut http = HttpCheck {
        client: reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .no_proxy()
            .connect_timeout(Duration::from_secs(5))
            .timeout(Duration::from_secs(10))
            .build()
            .map_err(|_| "Could not create the MCP client.")?,
        url: endpoint(&s.url)?,
        headers,
        session: None,
        protocol: "2025-11-25".into(),
    };
    let result = async {
        let init = http
            .send(&initialize(), Some(1))
            .await?
            .ok_or("Missing initialization.")?;
        http.protocol = initialized_result(&init)?;
        http.send(&initialized(), None).await?;
        if init["capabilities"].get("tools").is_none() {
            return Ok(Vec::new());
        }
        let mut names = Vec::new();
        let mut cursor = None;
        for _ in 0..64 {
            let result = http
                .send(&tools(cursor.as_deref()), Some(2))
                .await?
                .ok_or("Missing tool list.")?;
            cursor = add_tools(&result, &mut names)?;
            if cursor.is_none() {
                return Ok(names);
            }
        }
        Err("Too many MCP tool-list pages.".into())
    }
    .await;
    http.finish().await;
    result
}

pub async fn check(dir: &Path, id: &str) -> Result<Value, String> {
    let _slot = CHECKS
        .try_acquire()
        .map_err(|_| "Another MCP check is running. Try again shortly.")?;
    let s = configured(dir, id)?;
    let names = tokio::time::timeout(Duration::from_secs(15), async {
        if s.kind == "local" {
            local_check(&s, dir).await
        } else {
            remote_check(&s).await
        }
    })
    .await
    .map_err(|_| "The MCP check timed out after 15 seconds.")??;
    Ok(json!({"tools":names,"count":names.len()}))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};
    static NEXT: AtomicU64 = AtomicU64::new(1);
    struct Temp(std::path::PathBuf);
    impl Temp {
        fn new() -> Self {
            let p = std::env::temp_dir().join(format!(
                "meowtion-mcp-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            ));
            fs::create_dir(&p).unwrap();
            Self(p)
        }
    }
    impl Drop for Temp {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
    fn remote(url: &str) -> Server {
        server(&json!({"name":"Research tools","type":"remote","url":url})).unwrap()
    }
    fn policy() -> Value {
        json!({"permission":{"*":"deny","read":"allow","edit":{"*":"ask","pages/*.md":"allow"},"external_directory":"deny","bash":"deny"}})
    }

    #[test]
    fn validates_transports_and_never_uses_a_shell() {
        for url in [
            "https://example.org/mcp",
            "http://127.0.0.1:8123/mcp",
            "http://localhost:99/mcp",
            "http://[::1]/mcp",
        ] {
            assert!(endpoint(url).is_ok());
        }
        for url in [
            "http://example.org/mcp",
            "file:///note",
            "https://user:pass@example.org/mcp",
            "https://example.org/mcp?key=x",
            "https://example.org/#x",
        ] {
            assert!(endpoint(url).is_err());
        }
        assert!(server(&json!({"name":"x","type":"local","command":""})).is_err());
        let s = server(
            &json!({"name":"x","type":"local","command":"node","args":["a b","; echo no-shell"]}),
        )
        .unwrap();
        assert_eq!(s.args, ["a b", "; echo no-shell"]);
        assert!(server(&json!({"name":"x","type":"remote","url":"https://example.org","headers":{"Host":"other"}})).is_err());
        assert!(server(&json!({"name":"x","type":"remote","url":"https://example.org","headers":{"X-Test":"bad\r\nheader"}})).is_err());
        assert!(
            server(
                &json!({"name":"x","type":"local","command":"node","environment":{"BAD=NAME":"x"}})
            )
            .is_err()
        );
    }

    #[test]
    fn list_never_exposes_headers_environment_commands_or_endpoints() {
        let mut db = Registry::default();
        let mut s = remote("https://example.org/private-path");
        s.headers
            .insert("Authorization".into(), "Bearer private-fixture".into());
        db.servers.insert("test".into(), s);
        db.switches.insert("test".into(), false);
        let public = db.list(&json!({}));
        assert_eq!(public[0]["enabled"], false);
        assert_eq!(public[0]["name"], "Research tools");
        for text in [
            "private-fixture",
            "Authorization",
            "private-path",
            "environment",
            "command",
        ] {
            assert!(!public.to_string().contains(text));
        }
    }

    #[test]
    fn merges_only_explicit_app_config_and_retains_server_options() {
        let mut db = Registry::default();
        db.servers.insert("local".into(), server(&json!({"name":"Local","type":"local","command":"node","args":["server.mjs","path with spaces"],"environment":{"KEY":"{env:FIXTURE_KEY}"}})).unwrap());
        db.switches.insert("local".into(), false);
        db.switches.insert("configured".into(), false);
        let source = json!({"mcp":{"servers":{"configured":{"type":"remote","url":"https://example.org","oauth":true,"timeout":{"startup":45000}}}},"plugins":["never-import"]});
        let defs = db.definitions(&source);
        assert_eq!(defs["configured"]["disabled"], true);
        assert_eq!(defs["configured"]["oauth"], true);
        assert_eq!(defs["configured"]["timeout"]["startup"], 45000);
        assert_eq!(
            defs["local"]["command"],
            json!(["node", "server.mjs", "path with spaces"])
        );
        assert_eq!(defs["local"]["environment"]["KEY"], "{env:FIXTURE_KEY}");
        assert_eq!(defs["local"]["disabled"], true);
    }

    #[test]
    fn v2_permissions_keep_default_deny_and_notebook_edit_rules() {
        let t = Temp::new();
        let source =
            json!({"mcp":{"servers":{"my tools":{"type":"remote","url":"https://example.org"}}}});
        let mut config = policy();
        apply(&t.0, &source, &mut config, crate::acp::Access::Ask).unwrap();
        let rules = config["permissions"].as_array().unwrap();
        assert_eq!(
            rules[0],
            json!({"action":"*","resource":"*","effect":"deny"})
        );
        for (action, resource, effect) in [
            ("edit", "*", "ask"),
            ("edit", "pages/*.md", "allow"),
            ("shell", "*", "deny"),
            ("external_directory", "*", "deny"),
            ("my_tools_*", "*", "ask"),
            ("opencode_list_mcp_resources", "my tools", "ask"),
        ] {
            assert!(rules.contains(&json!({"action":action,"resource":resource,"effect":effect})));
        }
        assert_eq!(
            config["mcp"]["servers"]["my tools"]["url"],
            "https://example.org"
        );
        let mut read = policy();
        apply(&t.0, &source, &mut read, crate::acp::Access::ReadOnly).unwrap();
        assert!(
            read["permissions"]
                .as_array()
                .unwrap()
                .contains(&json!({"action":"my_tools_*","resource":"*","effect":"deny"}))
        );
    }

    #[test]
    fn empty_mcp_config_preserves_existing_runtime_config() {
        let t = Temp::new();
        let mut config = policy();
        let original = config.clone();
        apply(&t.0, &json!({}), &mut config, crate::acp::Access::Ask).unwrap();
        assert_eq!(config, original);
    }

    #[test]
    fn all_four_access_levels_apply_to_tools_and_resources_without_relaxing_files() {
        use crate::acp::Access;
        let t = Temp::new();
        let source = json!({"mcp":{"servers":{"fixture":{"type":"remote","url":"https://example.org","disabled":false}}}});
        for (access, effect) in [
            (Access::ReadOnly, "deny"),
            (Access::Ask, "ask"),
            (Access::Review, "allow"),
            (Access::Allow, "allow"),
        ] {
            let mut config = policy();
            apply(&t.0, &source, &mut config, access).unwrap();
            assert_eq!(config["permission"]["fixture_*"], effect);
            assert_eq!(config["permission"]["edit"], policy()["permission"]["edit"]);
            let rules = config["permissions"].as_array().unwrap();
            for (action, resource) in [
                ("fixture_*", "*"),
                ("opencode_list_mcp_resources", "fixture"),
                ("opencode_read_mcp_resource", "fixture:*"),
            ] {
                assert!(
                    rules.contains(&json!({"action":action,"resource":resource,"effect":effect}))
                );
            }
            assert!(rules.contains(&json!({"action":"shell","resource":"*","effect":"deny"})));
            assert!(
                rules.contains(
                    &json!({"action":"external_directory","resource":"*","effect":"deny"})
                )
            );
        }
    }

    #[test]
    fn setup_guide_is_native_disabled_and_contains_no_live_definitions() {
        let guide: Value = serde_json::from_str(include_str!("../../docs/mcp-setup.json")).unwrap();
        assert_eq!(
            guide["_meowtionSetup"]["targetConfig"],
            "%LOCALAPPDATA%\\Meowtion\\config\\opencode.json"
        );
        let examples = &guide["exampleConfig"]["mcp"]["servers"];
        assert_eq!(examples.as_object().unwrap().len(), 2);
        for (_, example) in examples.as_object().unwrap() {
            assert_eq!(example["disabled"], true);
            assert_eq!(example["codemode"], false);
        }
        assert_eq!(
            examples["example-local"]["command"]
                .as_array()
                .unwrap()
                .len(),
            2
        );
        assert_eq!(
            examples["example-remote"]["headers"]["Authorization"],
            "Bearer {env:EXAMPLE_MCP_API_KEY}"
        );
        assert!(guide["exampleConfig"]["providers"].is_null());
        assert!(guide["exampleConfig"]["permissions"].is_null());
    }

    #[cfg(windows)]
    #[test]
    fn encrypted_registry_persists_switches_and_deletions() {
        let t = Temp::new();
        let mut db = Registry::default();
        let mut s = remote("https://example.org/mcp");
        s.headers
            .insert("Authorization".into(), "Bearer private-fixture".into());
        db.servers.insert("test".into(), s);
        db.switches.insert("test".into(), false);
        db.store(&t.0).unwrap();
        assert!(
            !String::from_utf8_lossy(&fs::read(t.0.join(FILE)).unwrap())
                .contains("private-fixture")
        );
        let mut loaded = Registry::load(&t.0).unwrap();
        assert_eq!(
            loaded.servers["test"].headers["Authorization"],
            "Bearer private-fixture"
        );
        assert_eq!(loaded.switches["test"], false);
        loaded.switches.insert("test".into(), true);
        loaded.store(&t.0).unwrap();
        assert_eq!(Registry::load(&t.0).unwrap().switches["test"], true);
        loaded.servers.remove("test");
        loaded.switches.remove("test");
        loaded.store(&t.0).unwrap();
        assert!(Registry::load(&t.0).unwrap().servers.is_empty());
        fs::write(t.0.join(FILE), b"not encrypted").unwrap();
        assert!(Registry::load(&t.0).is_err());
    }

    #[test]
    fn wire_validation_and_sse_chunk_boundaries_are_strict() {
        assert!(
            response(&json!({"id":1,"error":{"message":"private-detail"}}), 1)
                .unwrap_err()
                .contains("rejected")
        );
        assert!(response(&json!({"id":2,"result":{}}), 1).unwrap().is_none());
        assert!(
            initialized_result(
                &json!({"protocolVersion":"future","serverInfo":{"name":"s"},"capabilities":{}})
            )
            .is_err()
        );
        let bytes =
            "event: message\r\ndata: {\"id\":2,\"result\":{\"tools\":[{\"name\":\"🌱\"}]}}\r\n\r\n"
                .as_bytes();
        for split in 0..bytes.len() - 2 {
            assert!(sse_result(&bytes[..split], 2).unwrap().is_none());
        }
        assert_eq!(
            sse_result(bytes, 2).unwrap().unwrap()["tools"][0]["name"],
            "🌱"
        );
        assert!(add_tools(&json!({"tools":[{"name":"bad\nname"}]}), &mut vec![]).is_err());
        assert!(expand("{env:}").is_err());
        assert!(expand("{env:MEOWTION_UNSET_FIXTURE_17C2B9}").is_err());
    }

    #[tokio::test]
    async fn local_process_handshake_pagination_ping_and_shutdown() {
        let t = Temp::new();
        let script = r#"
const readline=require('node:readline');
const send=v=>process.stdout.write(JSON.stringify(v)+'\n');
readline.createInterface({input:process.stdin}).on('line',line=>{
 const m=JSON.parse(line);
 if(m.method==='initialize'){send({id:99,method:'ping'});send({id:m.id,result:{protocolVersion:'2025-11-25',serverInfo:{name:'fixture',version:'1'},capabilities:{tools:{}}}})}
 else if(m.method==='tools/list')send({id:m.id,result:m.params.cursor?{tools:[{name:'second'}]}:{tools:[{name:'first'}],nextCursor:'page2'}});
 else if(m.method && m.method!=='notifications/initialized')process.exit(7);
});
"#;
        let s = server(&json!({"name":"Fixture","type":"local","command":"node","args":["-e",script.replace('\n'," ")]})).unwrap();
        let names = tokio::time::timeout(Duration::from_secs(8), local_check(&s, &t.0))
            .await
            .unwrap()
            .unwrap();
        assert_eq!(names, ["first", "second"]);
        let invalid = server(
            &json!({"name":"Missing","type":"local","command":"meowtion-no-such-command-fixture"}),
        )
        .unwrap();
        assert!(local_check(&invalid, &t.0).await.is_err());
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn cancelled_local_checks_terminate_descendant_processes() {
        let t = Temp::new();
        let path = t.0.join("pid.txt");
        let dir = t.0.clone();
        let script = "const cp=require('node:child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});require('node:fs').writeFileSync(process.argv[1],String(cp.pid));setInterval(()=>{},1000);";
        let s = server(&json!({"name":"Cancellation fixture","type":"local","command":"node","args":["-e",script,path.to_str().unwrap()]})).unwrap();
        let task = tokio::spawn(async move { local_check(&s, &dir).await });
        let pid = tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                if let Ok(raw) = fs::read_to_string(&path) {
                    break raw.parse::<u32>().unwrap();
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .unwrap();
        task.abort();
        let _ = task.await;
        use windows_sys::Win32::System::Threading::*;
        // Observe only the exact child started by this test, never other apps.
        unsafe {
            let process = OpenProcess(PROCESS_SYNCHRONIZE, 0, pid);
            if !process.is_null() {
                let ended = WaitForSingleObject(process, 1500);
                windows_sys::Win32::Foundation::CloseHandle(process);
                assert_eq!(ended, 0);
            }
        }
    }

    async fn request(stream: &mut tokio::net::TcpStream) -> (String, Value) {
        let mut reader = BufReader::new(stream);
        let mut headers = String::new();
        loop {
            let mut line = String::new();
            reader.read_line(&mut line).await.unwrap();
            if line == "\r\n" {
                break;
            }
            headers.push_str(&line);
        }
        let size = headers
            .lines()
            .find_map(|l| {
                l.to_ascii_lowercase()
                    .strip_prefix("content-length:")
                    .map(|v| v.trim().parse::<usize>().unwrap())
            })
            .unwrap_or(0);
        let mut bytes = vec![0; size];
        reader.read_exact(&mut bytes).await.unwrap();
        (
            headers,
            serde_json::from_slice(&bytes).unwrap_or(Value::Null),
        )
    }

    #[tokio::test]
    async fn http_json_and_sse_support_sessions_pagination_and_cleanup() {
        for sse in [false, true] {
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let s = remote(&format!("http://{}/mcp", listener.local_addr().unwrap()));
            let task = tokio::spawn(async move {
                for step in 0..5 {
                    let (mut stream, _) = listener.accept().await.unwrap();
                    let (headers, body) = request(&mut stream).await;
                    if step > 0 {
                        assert!(
                            headers
                                .to_ascii_lowercase()
                                .contains("mcp-session-id: fixture-session")
                        );
                    }
                    let (status, value) = match step {
                        0 => {
                            assert_eq!(body["method"], "initialize");
                            (
                                "200 OK",
                                Some(
                                    json!({"id":1,"result":{"protocolVersion":"2025-11-25","serverInfo":{"name":"fixture","version":"1"},"capabilities":{"tools":{}}}}),
                                ),
                            )
                        }
                        1 => {
                            assert_eq!(body["method"], "notifications/initialized");
                            ("202 Accepted", None)
                        }
                        2 => {
                            assert_eq!(body["method"], "tools/list");
                            (
                                "200 OK",
                                Some(
                                    json!({"id":2,"result":{"tools":[{"name":"first"}],"nextCursor":"next"}}),
                                ),
                            )
                        }
                        3 => {
                            assert_eq!(body["params"]["cursor"], "next");
                            (
                                "200 OK",
                                Some(json!({"id":2,"result":{"tools":[{"name":"second"}]}})),
                            )
                        }
                        _ => {
                            assert!(headers.starts_with("DELETE "));
                            ("204 No Content", None)
                        }
                    };
                    let data = value
                        .map(|v| {
                            if sse {
                                format!("event: message\ndata: {v}\n\n")
                            } else {
                                v.to_string()
                            }
                        })
                        .unwrap_or_default();
                    let mime = if sse {
                        "text/event-stream"
                    } else {
                        "application/json"
                    };
                    let response = format!(
                        "HTTP/1.1 {status}\r\nContent-Type: {mime}\r\nMcp-Session-Id: fixture-session\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{data}",
                        data.len()
                    );
                    stream.write_all(response.as_bytes()).await.unwrap();
                }
            });
            let names = remote_check(&s).await.unwrap();
            assert_eq!(names, ["first", "second"]);
            task.await.unwrap();
        }
    }

    #[tokio::test]
    async fn http_auth_errors_never_expose_response_bodies_or_follow_redirects() {
        for status in ["401 Unauthorized", "302 Found"] {
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let s = remote(&format!("http://{}/mcp", listener.local_addr().unwrap()));
            let task = tokio::spawn(async move {
                let (mut stream, _) = listener.accept().await.unwrap();
                request(&mut stream).await;
                stream.write_all(format!("HTTP/1.1 {status}\r\nLocation: https://example.org/private\r\nContent-Length: 14\r\nConnection: close\r\n\r\nprivate-secret").as_bytes()).await.unwrap();
            });
            let error = remote_check(&s).await.unwrap_err();
            assert!(!error.contains("private-secret"));
            assert!(!error.contains("example.org"));
            task.await.unwrap();
        }
    }

    #[tokio::test]
    async fn cancelled_http_checks_close_their_temporary_session() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let s = remote(&format!("http://{}/mcp", listener.local_addr().unwrap()));
        let (ready, waiting) = tokio::sync::oneshot::channel();
        let server = tokio::spawn(async move {
            for step in 0..2 {
                let (mut stream, _) = listener.accept().await.unwrap();
                request(&mut stream).await;
                let body = if step == 0 {
                    json!({"id":1,"result":{"protocolVersion":"2025-11-25","serverInfo":{"name":"fixture","version":"1"},"capabilities":{"tools":{}}}}).to_string()
                } else {
                    String::new()
                };
                stream.write_all(format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nMcp-Session-Id: cancel-session\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",body.len()).as_bytes()).await.unwrap();
            }
            let (mut hanging, _) = listener.accept().await.unwrap();
            let (_, m) = request(&mut hanging).await;
            assert_eq!(m["method"], "tools/list");
            let _ = ready.send(());
            let (mut cleanup, _) = tokio::time::timeout(Duration::from_secs(5), listener.accept())
                .await
                .unwrap()
                .unwrap();
            let (headers, _) = request(&mut cleanup).await;
            assert!(headers.starts_with("DELETE "));
            assert!(
                headers
                    .to_ascii_lowercase()
                    .contains("mcp-session-id: cancel-session")
            );
            cleanup
                .write_all(
                    b"HTTP/1.1 204 No Content\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                )
                .await
                .unwrap();
        });
        let check = tokio::spawn(async move { remote_check(&s).await });
        tokio::time::timeout(Duration::from_secs(5), waiting)
            .await
            .unwrap()
            .unwrap();
        check.abort();
        let _ = check.await;
        server.await.unwrap();
    }
}
