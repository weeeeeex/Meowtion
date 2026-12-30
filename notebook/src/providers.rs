//! Private per-user provider overrides. Only public labels, local endpoints and
//! model IDs cross back into the webview. Never modify the imported profile.
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    io::Write,
    path::Path,
    sync::Mutex,
};

const FILE: &str = "providers.dpapi";
static WRITE: Mutex<()> = Mutex::new(());

#[derive(Serialize, Deserialize, Default)]
struct Registry {
    local: BTreeMap<String, Connection>,
    switches: BTreeMap<String, bool>,
    next: u64,
}
#[derive(Serialize, Deserialize)]
struct Connection {
    name: String,
    url: String,
    key: String,
    models: Vec<String>,
}

#[cfg(windows)]
pub(crate) fn protect(data: &mut [u8], encrypt: bool) -> Result<Vec<u8>, String> {
    use std::ptr::{null, null_mut};
    use windows_sys::Win32::{Foundation::LocalFree, Security::Cryptography::*};
    let input = CRYPT_INTEGER_BLOB {
        cbData: data
            .len()
            .try_into()
            .map_err(|_| "Provider file too large")?,
        pbData: data.as_mut_ptr(),
    };
    let mut out = CRYPT_INTEGER_BLOB::default();
    // SAFETY: the input slice is valid through the synchronous call. DPAPI
    // allocates the output using LocalAlloc. No machine-wide protection flag.
    unsafe {
        let ok = if encrypt {
            CryptProtectData(
                &input,
                null(),
                null(),
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut out,
            )
        } else {
            CryptUnprotectData(
                &input,
                null_mut(),
                null(),
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut out,
            )
        };
        if ok == 0 || out.pbData.is_null() {
            return Err("Windows could not access your saved API settings.".into());
        }
        let bytes = std::slice::from_raw_parts_mut(out.pbData, out.cbData as usize);
        let result = bytes.to_vec();
        bytes.fill(0);
        LocalFree(out.pbData.cast());
        Ok(result)
    }
}

#[cfg(not(windows))]
pub(crate) fn protect(_: &mut [u8], _: bool) -> Result<Vec<u8>, String> {
    Err("This key store requires Windows.".into())
}

fn valid(s: &str, limit: usize) -> bool {
    !s.is_empty() && s.len() <= limit && !s.contains(['{', '}']) && !s.chars().any(char::is_control)
}
fn connection(args: &Value, previous: Option<&Connection>) -> Result<Connection, String> {
    let field = |id: &str| args[id].as_str().unwrap_or_default().trim().to_owned();
    let name = field("name");
    let url = field("baseUrl");
    let mut key = field("apiKey");
    let endpoint = tauri::Url::parse(&url).map_err(|_| "Invalid base URL")?;
    let local = matches!(
        endpoint.host_str(),
        Some("localhost" | "127.0.0.1" | "[::1]")
    );
    if !valid(&name, 128)
        || !valid(&url, 2048)
        || !endpoint.has_host()
        || !endpoint.username().is_empty()
        || endpoint.password().is_some()
        || endpoint.fragment().is_some()
        || endpoint.query().is_some()
        || !(endpoint.scheme() == "https" || (local && endpoint.scheme() == "http"))
    {
        return Err("Expected a provider name and a secure endpoint".into());
    }
    if key.is_empty()
        && let Some(old) = previous
        && !old.key.is_empty()
    {
        if old.url != url {
            return Err("Re-enter the API key for this endpoint".into());
        }
        key.clone_from(&old.key);
    }
    if !(local && key.is_empty()) && !valid(&key, 16384) {
        return Err("Invalid API key".into());
    }
    let mut models = vec![];
    for m in args["models"].as_array().ok_or("Missing models")? {
        let id = m.as_str().unwrap_or_default().trim().to_owned();
        if !valid(&id, 256)
            || id.chars().any(char::is_whitespace)
            || matches!(id.as_str(), "__proto__" | "constructor" | "prototype")
        {
            return Err("Invalid model ID".into());
        }
        if !models.contains(&id) {
            models.push(id)
        }
    }
    if models.is_empty() || models.len() > 256 {
        return Err("Expected 1–256 model IDs".into());
    }
    Ok(Connection {
        name,
        url,
        key,
        models,
    })
}

fn imported(config: &Value) -> BTreeMap<&str, &Value> {
    ["providers", "provider"]
        .into_iter()
        .filter_map(|k| config[k].as_object())
        .flat_map(|map| map.iter().map(|(key, value)| (key.as_str(), value)))
        .collect()
}
pub fn enabled(config: &Value, id: &str) -> bool {
    !config["disabled_providers"]
        .as_array()
        .is_some_and(|a| a.iter().any(|x| x == id))
        && config["enabled_providers"]
            .as_array()
            .is_none_or(|a| a.iter().any(|x| x == id))
}

impl Registry {
    fn load(dir: &Path) -> Result<Self, String> {
        let mut data = match fs::read(dir.join(FILE)) {
            Ok(data) => data,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Self::default()),
            Err(_) => return Err("Cannot read API settings".into()),
        };
        let mut plain = protect(&mut data, false)?;
        let value = serde_json::from_slice(&plain).map_err(|_| "Cannot parse API settings".into());
        plain.fill(0);
        value
    }
    fn store(&self, dir: &Path) -> Result<(), String> {
        let mut data = serde_json::to_vec(self).map_err(|_| "Cannot encode API settings")?;
        let bytes = protect(&mut data, true)?;
        data.fill(0);
        let tmp = dir.join(format!("providers-{}.tmp", std::process::id()));
        let mut f = fs::File::create_new(&tmp).map_err(|_| "Cannot create API settings")?;
        let written = f.write_all(&bytes).and_then(|_| f.sync_all());
        drop(f);
        if written
            .and_then(|_| fs::rename(&tmp, dir.join(FILE)))
            .is_err()
        {
            let _ = fs::remove_file(tmp);
            return Err("Cannot save API settings".into());
        }
        Ok(())
    }
    fn list(&self, config: &Value) -> Value {
        let mut rows = vec![];
        for (id, item) in &self.local {
            rows.push(json!({"id":id,"source":"local","name":item.name,"baseUrl":item.url,"hasKey":!item.key.is_empty(),"models":item.models,"enabled":self.switches.get(id).copied().unwrap_or(true)}));
        }
        for (id, item) in imported(config) {
            let models: Vec<_> = item["models"]
                .as_object()
                .into_iter()
                .flat_map(|map| map.keys())
                .collect();
            rows.push(json!({"id":id,"source":"opencode","name":item["name"].as_str().unwrap_or(id),"models":models,"enabled":self.switches.get(id).copied().unwrap_or_else(||enabled(config,id))}));
        }
        Value::Array(rows)
    }
}

pub fn manage(dir: &Path, op: &str, args: &Value) -> Result<Value, String> {
    let _write = WRITE.lock().map_err(|_| "Reopen Meowtion")?;
    let mut db = Registry::load(dir)?;
    let config = crate::acp::user_config()?;
    let external = imported(&config);
    let id = args["id"].as_str().unwrap_or_default();
    match op {
        "providers" => return Ok(db.list(&config)),
        "toggleProvider" if db.local.contains_key(id) || external.contains_key(id) => {
            db.switches.insert(
                id.to_owned(),
                args["enabled"].as_bool().ok_or("Missing state")?,
            );
        }
        "removeProvider" if db.local.contains_key(id) => {
            db.local.remove(id);
            db.switches.remove(id);
        }
        "saveProvider" if args["id"].is_null() || db.local.contains_key(id) => {
            let item = connection(args, db.local.get(id))?;
            let key = if id.is_empty() {
                loop {
                    db.next += 1;
                    let key = format!("notionify-{}", db.next);
                    if !external.contains_key(key.as_str()) && !db.local.contains_key(&key) {
                        break key;
                    }
                }
            } else {
                id.to_owned()
            };
            db.local.insert(key, item);
        }
        _ => return Err("Unknown local API provider".into()),
    }
    db.store(dir)?;
    Ok(Value::Null)
}

pub fn merged(dir: &Path, with_keys: bool) -> Result<Value, String> {
    let mut source = crate::acp::user_config()?;
    let db = Registry::load(dir)?;
    if db.local.is_empty() && db.switches.is_empty() {
        return Ok(source);
    }
    let mut switches = db.switches;
    for (id, c) in db.local {
        if imported(&source).contains_key(id.as_str()) {
            return Err("Provider name collision".into());
        }
        let models: BTreeMap<_, _> = c.models.iter().map(|m| (m, json!({"name":m}))).collect();
        let mut options = json!({"baseURL":c.url.trim_end_matches('/')});
        if with_keys {
            options["apiKey"] = if c.key.is_empty() {
                json!("local")
            } else {
                json!(c.key)
            }
        }
        source["provider"][&id] = json!({"name":c.name,"npm":"@ai-sdk/openai-compatible","models":models,"options":options});
        switches.entry(id).or_insert(true);
    }
    for (field, positive) in [("enabled_providers", true), ("disabled_providers", false)] {
        if positive && !source[field].is_array() {
            continue;
        }
        let mut ids: BTreeSet<String> = source[field]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|s| s.as_str().map(String::from))
            .collect();
        for (id, on) in &switches {
            if *on == positive {
                ids.insert(id.clone());
            } else {
                ids.remove(id);
            }
        }
        source[field] = json!(ids);
    }
    for field in ["model", "small_model"] {
        if source[field]
            .as_str()
            .and_then(|s| s.split_once('/'))
            .is_some_and(|(id, _)| !enabled(&source, id))
        {
            source.as_object_mut().unwrap().remove(field);
        }
    }
    if source["model"].is_null() {
        let first = imported(&source).into_iter().find_map(|(id, p)| {
            if !enabled(&source, id) {
                return None;
            }
            let (m, _) = p["models"]
                .as_object()?
                .iter()
                .find(|(key, v)| v["disabled"] != true && !key.starts_with("whisper-"))?;
            Some(format!("{id}/{m}"))
        });
        if let Some(id) = first {
            source["model"] = json!(id);
        }
    }
    Ok(source)
}

#[test]
fn keys_stay_local_and_bound_to_endpoints() {
    let mut args = json!({"name":"Provider","baseUrl":"https://example.org/v1","apiKey":"test-only-secret","models":["model/a"]});
    let item = connection(&args, None).unwrap();
    args["apiKey"] = json!("");
    assert_eq!(connection(&args, Some(&item)).unwrap().key, item.key);
    args["baseUrl"] = json!("https://other.example.org/v1");
    assert!(connection(&args, Some(&item)).is_err());
    args["baseUrl"] = json!("http://localhost:11434/v1");
    assert!(connection(&args, None).is_ok());
    args["baseUrl"] = json!("http://example.org/v1");
    assert!(connection(&args, None).is_err());
    let mut db = Registry::default();
    db.local.insert("example".into(), item);
    let source = json!({"provider":{"test":{"options":{"apiKey":"test-only-secret"}}}});
    assert!(!db.list(&source).to_string().contains("test-only-secret"));
    #[cfg(windows)]
    {
        let mut plain = serde_json::to_vec(&db).unwrap();
        let mut data = protect(&mut plain, true).unwrap();
        assert!(!String::from_utf8_lossy(&data).contains("test-only-secret"));
        assert_eq!(protect(&mut data, false).unwrap(), plain);
    }
}
