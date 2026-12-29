use aes_gcm::aead::{Aead, AeadCore, KeyInit, OsRng, Payload, rand_core::RngCore};
use aes_gcm::{Aes256Gcm, Nonce};
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use reqwest::{Client, Method, redirect::Policy};
use serde_json::{Value, json};
use std::{
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use tauri::{AppHandle, Manager};
use tokio::{
    fs,
    net::TcpListener,
    process::{Child, Command},
    sync::Mutex,
};

static ENGINE: Mutex<Option<Engine>> = Mutex::const_new(None);

struct Engine {
    child: Child,
    client: Client,
    port: u16,
    key: String,
    device: String,
    root: PathBuf,
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn folder_id(id: &str) -> bool {
    id.strip_prefix("rfile-").is_some_and(|tail| {
        tail.len() == 16
            && tail
                .bytes()
                .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
    })
}

fn device_id(id: &str) -> bool {
    id.len() == 63
        && id.split('-').all(|part| {
            part.len() == 7
                && part
                    .bytes()
                    .all(|c| c.is_ascii_uppercase() || (b'2'..=b'7').contains(&c))
        })
}

fn invitation(code: &str) -> Option<(String, Aes256Gcm)> {
    let encoded = code.trim().strip_prefix("RFILE2.")?;
    if encoded.len() > 640 {
        return None;
    }
    let value: Value = serde_json::from_slice(&URL_SAFE_NO_PAD.decode(encoded).ok()?).ok()?;
    let endpoint = value["endpoint"].as_str()?;
    let subdomain = endpoint
        .strip_prefix("https://")?
        .strip_suffix(".trycloudflare.com")?;
    if subdomain.is_empty()
        || !subdomain
            .bytes()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')
    {
        return None;
    }
    let key = value["key"].as_str()?;
    if key.len() != 64 || !key.bytes().all(|c| c.is_ascii_hexdigit()) {
        return None;
    }
    let key = (0..64)
        .step_by(2)
        .map(|index| u8::from_str_radix(&key[index..index + 2], 16))
        .collect::<Result<Vec<_>, _>>()
        .ok()?;
    Some((
        format!("{endpoint}/pair"),
        Aes256Gcm::new_from_slice(&key).ok()?,
    ))
}

async fn redeem(client: &Client, code: &str, device: &str, phase: &str) -> Option<Value> {
    let (url, cipher) = invitation(code)?;
    let mut nonce = [0; 16];
    OsRng.fill_bytes(&mut nonce);
    let nonce = hex(&nonce);
    let iv = Aes256Gcm::generate_nonce(&mut OsRng);
    let body = json!({"nonce":nonce,"deviceID":device,"phase":phase}).to_string();
    let mut sealed = cipher
        .encrypt(
            &iv,
            Payload {
                msg: body.as_bytes(),
                aad: b"rfile-request",
            },
        )
        .ok()?;
    let tag = sealed.split_off(sealed.len() - 16);
    let envelope = URL_SAFE_NO_PAD.encode([&iv[..], &tag, &sealed].concat());
    let mut response = client
        .post(url)
        .timeout(Duration::from_secs(15))
        .json(&json!({"envelope":envelope}))
        .send()
        .await
        .ok()?
        .error_for_status()
        .ok()?;
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.ok()? {
        if body.len() + chunk.len() > 65536 {
            return None;
        }
        body.extend_from_slice(&chunk);
    }
    let reply: Value = serde_json::from_slice(&body).ok()?;
    let bytes = URL_SAFE_NO_PAD.decode(reply["envelope"].as_str()?).ok()?;
    if bytes.len() <= 28 {
        return None;
    }
    let aad = format!("rfile-reply:{nonce}");
    let data = cipher
        .decrypt(
            Nonce::from_slice(&bytes[..12]),
            Payload {
                msg: &[&bytes[28..], &bytes[12..28]].concat(),
                aad: aad.as_bytes(),
            },
        )
        .ok()?;
    serde_json::from_slice(&data).ok()
}

fn commit_phase(preview: &Value, local: &str) -> Option<&'static str> {
    let peer = preview["deviceID"].as_str()?;
    if peer == local || !device_id(peer) || !folder_id(preview["folderID"].as_str()?) {
        return None;
    }
    Some(if preview["wholeFolder"] == true {
        "commit-folder"
    } else {
        "commit"
    })
}

// Match the desktop watcher and pull delays, in seconds.
fn fast_sync_settings() -> Value {
    json!({"fsWatcherDelayS": 0.25, "pullerDelayS": 0.25})
}

fn needs_fast_sync(folder: &Value) -> bool {
    folder["fsWatcherEnabled"] == true
        && fast_sync_settings()
            .as_object()
            .is_some_and(|fields| fields.iter().any(|(name, value)| folder[name] != *value))
}

impl Engine {
    async fn start(state: &Path, root: PathBuf) -> Option<Self> {
        let maps = fs::read_to_string("/proc/self/maps").await.ok()?;
        let executable = maps
            .lines()
            .filter_map(|line| line.split_once('/'))
            .find_map(|(_, path)| path.strip_suffix("/librclone_manager_lib.so"))?;
        let binary = PathBuf::from(format!("/{executable}/libsyncthing.so"));
        fs::create_dir_all(state).await.ok()?;
        let listener = TcpListener::bind("127.0.0.1:0").await.ok()?;
        let port = listener.local_addr().ok()?.port();
        drop(listener);
        let mut key = [0; 32];
        OsRng.fill_bytes(&mut key);
        let key = hex(&key);
        let client = Client::builder()
            .redirect(Policy::none())
            .timeout(Duration::from_secs(5))
            .build()
            .ok()?;
        let child = Command::new(binary)
            .args([
                "serve",
                "--no-restart",
                "--no-browser",
                "--no-upgrade",
                "--home",
            ])
            .arg(state)
            .arg("--gui-address")
            .arg(format!("http://127.0.0.1:{port}"))
            .env("STNODEFAULTFOLDER", "1")
            .env("STGUIAPIKEY", &key)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .spawn()
            .ok()?;
        let mut engine = Self {
            child,
            client,
            port,
            key,
            device: String::new(),
            root,
        };
        for _ in 0..60 {
            if engine.child.try_wait().ok()?.is_some() {
                return None;
            }
            if let Some(status) = engine.api("system/status", Method::GET, None).await
                && let Some(id) = status["myID"].as_str().filter(|id| device_id(id))
            {
                engine.device = id.into();
                if let Some(Value::Array(folders)) =
                    engine.api("config/folders", Method::GET, None).await
                {
                    for folder in folders {
                        if engine.owns(&folder) && needs_fast_sync(&folder) {
                            let path = format!("config/folders/{}", folder["id"].as_str()?);
                            let _ = engine
                                .api(&path, Method::PATCH, Some(fast_sync_settings()))
                                .await;
                        }
                    }
                }
                return Some(engine);
            }
            tokio::time::sleep(Duration::from_millis(200)).await;
        }
        None
    }

    async fn api(&self, path: &str, method: Method, body: Option<Value>) -> Option<Value> {
        let mut req = self
            .client
            .request(
                method,
                format!("http://127.0.0.1:{}/rest/{path}", self.port),
            )
            .header("X-API-Key", &self.key);
        if let Some(body) = body {
            req = req.json(&body);
        }
        let bytes = req
            .send()
            .await
            .ok()?
            .error_for_status()
            .ok()?
            .bytes()
            .await
            .ok()?;
        if bytes.is_empty() {
            return Some(Value::Null);
        }
        serde_json::from_slice(&bytes).ok()
    }

    fn owns(&self, folder: &Value) -> bool {
        let Some(id) = folder["id"].as_str().filter(|id| folder_id(id)) else {
            return false;
        };
        folder["path"]
            .as_str()
            .is_some_and(|path| Path::new(path) == self.root.join(id))
    }

    async fn attach(&self, reply: Value) -> Option<String> {
        let device = reply["deviceID"]
            .as_str()
            .filter(|id| device_id(id) && *id != self.device)?;
        let id = reply["folderID"].as_str().filter(|id| folder_id(id))?;
        let mut config = self.api("config", Method::GET, None).await?;
        let folders = config["folders"].as_array()?;
        if let Some(folder) = folders.iter().find(|folder| folder["id"] == id) {
            return (self.owns(folder)
                && folder["devices"]
                    .as_array()?
                    .iter()
                    .any(|entry| entry["deviceID"] == device))
            .then(|| id.to_owned());
        }
        let devices = config["devices"].as_array_mut()?;
        if !devices.iter().any(|entry| entry["deviceID"] == device) {
            let mut peer = self
                .api("config/defaults/device", Method::GET, None)
                .await?;
            peer["deviceID"] = json!(device);
            peer["addresses"] = json!(["dynamic"]);
            devices.push(peer);
        }
        let path = self.root.join(id);
        fs::create_dir_all(&path).await.ok()?;
        let mut folder = self
            .api("config/defaults/folder", Method::GET, None)
            .await?;
        folder["id"] = json!(id);
        folder["label"] = json!(format!("R-file {}", &id[14..]));
        folder["path"] = json!(path);
        folder["type"] = json!("sendreceive");
        folder["ignorePerms"] = json!(true);
        folder["fsWatcherEnabled"] = json!(true);
        folder
            .as_object_mut()?
            .extend(fast_sync_settings().as_object()?.clone());
        folder["devices"] = json!([{"deviceID":self.device},{"deviceID":device}]);
        folder["versioning"]["type"] = json!("simple");
        folder["versioning"]["params"] = json!({"keep":"5"});
        config["folders"].as_array_mut()?.push(folder);
        self.api("config", Method::PUT, Some(config)).await?;
        Some(id.into())
    }

    async fn panel(&self, state: &Path, mut history: Vec<Value>) -> Option<Value> {
        let (folders, connections, events) = tokio::join!(
            self.api("config/folders", Method::GET, None),
            self.api("system/connections", Method::GET, None),
            self.api(
                "events?events=ItemFinished&limit=50&timeout=1",
                Method::GET,
                None
            ),
        );
        let connections = connections.unwrap_or_default();
        let folders = folders?
            .as_array()?
            .iter()
            .filter(|folder| self.owns(folder))
            .map(|folder| {
                let connected = folder["devices"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(|entry| entry["deviceID"].as_str())
                    .any(|device| {
                        device != self.device
                            && connections["connections"][device]["connected"] == true
                    });
                json!({"id":folder["id"],"label":folder["label"],"connected":connected})
            })
            .collect::<Vec<_>>();
        let previous = history.clone();
        let transfers = events.as_ref().and_then(Value::as_array).into_iter().flatten()
            .filter(|event| event["type"] == "ItemFinished" && folders.iter().any(|folder| folder["id"] == event["data"]["folder"]))
            .map(|event| json!({
                "kind": if event["data"]["error"].as_str().is_some_and(|s| !s.is_empty()) {"error"} else {"finished"},
                "folder":event["data"]["folder"],"item":event["data"]["item"],"time":event["time"]
            }));
        for transfer in transfers {
            if !history.contains(&transfer) {
                history.push(transfer);
            }
        }
        if history != previous {
            write_history(state, &mut history).await;
        }
        Some(json!({"folders":folders,"history":history}))
    }
}

async fn write_history(state: &Path, history: &mut Vec<Value>) {
    history.sort_by_cached_key(|entry| {
        std::cmp::Reverse(
            entry["time"]
                .as_str()
                .and_then(|time| chrono::DateTime::parse_from_rfc3339(time).ok()),
        )
    });
    history.truncate(100);
    if let Ok(bytes) = serde_json::to_vec(history) {
        let temp = state.join("rfile-history.next");
        if fs::write(&temp, bytes).await.is_ok() {
            let _ = fs::rename(temp, state.join("rfile-history.json")).await;
        }
    }
}

#[tauri::command]
pub async fn rfile_sync(app: AppHandle, action: String, payload: Option<String>) -> Option<Value> {
    let data = app.path().app_data_dir().ok()?;
    let state = data.join("device-sync");
    let root = data.join("R-File Sync");
    let mut slot = ENGINE.lock().await;
    if let Some(engine) = slot.as_mut()
        && engine.child.try_wait().ok()?.is_some()
    {
        *slot = None;
    }
    let mut history: Vec<Value> = fs::read(state.join("rfile-history.json"))
        .await
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default();
    let value = payload.as_deref().unwrap_or("");
    if action == "open" && value.is_empty() {
        fs::create_dir_all(&root).await.ok()?;
        return Some(json!(root));
    }
    if slot.is_none() {
        if action == "resume" && !state.join("config.xml").exists() {
            return Some(json!(true));
        }
        if action == "panel" && !state.join("config.xml").exists() {
            return Some(json!({"folders":[],"history":history}));
        }
        if action == "join" {
            invitation(value)?;
        }
        *slot = Engine::start(&state, root).await;
    }
    let engine = slot.as_ref()?;
    match action.as_str() {
        "resume" => Some(json!(true)),
        "join" => {
            let preview = redeem(&engine.client, value, &engine.device, "preview").await?;
            let phase = commit_phase(&preview, &engine.device)?;
            let reply = redeem(&engine.client, value, &engine.device, phase).await?;
            if ["deviceID", "folderID", "names", "wholeFolder"]
                .iter()
                .any(|&key| preview[key] != reply[key])
            {
                return None;
            }
            let folder = engine.attach(reply).await?;
            history.push(
                json!({"kind":"paired","folder":folder,"time":chrono::Utc::now().to_rfc3339()}),
            );
            write_history(&state, &mut history).await;
            Some(json!(true))
        }
        "panel" => engine.panel(&state, history).await,
        "open" | "disconnect" if folder_id(value) => {
            let path = format!("config/folders/{value}");
            let folder = engine.api(&path, Method::GET, None).await?;
            if !engine.owns(&folder) || folder["id"] != value {
                return None;
            }
            if action == "open" {
                return Some(folder["path"].clone());
            }
            engine.api(&path, Method::DELETE, None).await?;
            history.push(json!({"kind":"disconnected","folder":value,"time":chrono::Utc::now().to_rfc3339()}));
            write_history(&state, &mut history).await;
            Some(json!(true))
        }
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn watcher_tuning_preserves_disabled_watchers_and_skips_current_settings() {
        assert!(!needs_fast_sync(&Value::Null));
        assert!(!needs_fast_sync(&json!({"fsWatcherEnabled":false})));
        let mut folder = json!({"fsWatcherEnabled":true,"fsWatcherDelayS":10,"pullerDelayS":1});
        assert!(needs_fast_sync(&folder));
        folder
            .as_object_mut()
            .unwrap()
            .extend(fast_sync_settings().as_object().unwrap().clone());
        assert!(!needs_fast_sync(&folder));
        folder["pullerDelayS"] = json!(1);
        assert!(needs_fast_sync(&folder));
    }

    #[test]
    fn selects_the_desktop_commit_phase_only_for_valid_remote_previews() {
        let peer = ["AAAAAAA"; 8].join("-");
        let mut preview = json!({"deviceID":peer,"folderID":"rfile-1234567890abcdef"});
        assert_eq!(commit_phase(&preview, "other"), Some("commit"));
        preview["wholeFolder"] = json!(true);
        assert_eq!(commit_phase(&preview, "other"), Some("commit-folder"));
        assert_eq!(commit_phase(&preview, &peer), None);
        preview["folderID"] = json!("../other");
        assert_eq!(commit_phase(&preview, "other"), None);
        assert_eq!(commit_phase(&Value::Null, "other"), None);
    }

    #[test]
    fn rejects_non_cloudflare_urls_and_invalid_folder_ids() {
        for endpoint in [
            "http://demo.trycloudflare.com",
            "https://demo.trycloudflare.com.evil.test",
            "https://demo.trycloudflare.com/path",
            "https://user@demo.trycloudflare.com",
        ] {
            let code = format!(
                "RFILE2.{}",
                URL_SAFE_NO_PAD
                    .encode(json!({"endpoint":endpoint,"key":"00".repeat(32)}).to_string())
            );
            assert!(invitation(&code).is_none());
        }
        let code = format!(
            "RFILE2.{}",
            URL_SAFE_NO_PAD.encode(
                json!({"endpoint":"https://demo.trycloudflare.com","key":"00".repeat(32)})
                    .to_string()
            )
        );
        assert!(invitation(&code).is_some());
        assert!(folder_id("rfile-0123456789abcdef"));
        assert!(!folder_id("rfile-../abcdefghijk"));
    }
}
