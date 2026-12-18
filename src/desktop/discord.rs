//! Non-blocking Discord Rich Presence worker.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use crossbeam_channel::{Receiver, Sender};
use discord_rich_presence::{
    DiscordIpc, DiscordIpcClient,
    activity::{Activity, ActivityType, Assets, Button, StatusDisplayType, Timestamps},
};
use serde::Serialize;
use serde_json::{Value, json};

use crate::config::{DiscordDisplay, DiscordStatusLine};

#[derive(Debug, Clone)]
pub struct NowPlaying {
    pub title: String,
    pub artist: String,
    pub artwork_url: Option<String>,
    pub track_url: Option<String>,
    pub duration_secs: i64,
    pub elapsed_secs: i64,
    pub playing: bool,
    pub lyric: Option<String>,
}

/// Display preferences applied by the worker to every presence update.
#[derive(Debug, Clone)]
pub struct Config {
    pub client_id: Option<String>,
    pub display: DiscordDisplay,
    pub status_line: DiscordStatusLine,
    pub lyrics: bool,
    pub hide_on_pause: bool,
    pub button: bool,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            client_id: None,
            display: DiscordDisplay::Track,
            status_line: DiscordStatusLine::Track,
            lyrics: true,
            hide_on_pause: false,
            button: true,
        }
    }
}

/// Snapshot of the IPC connection for the settings page.
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub configured: bool,
    pub connected: bool,
    pub error: Option<String>,
}

enum Command {
    Configure(Option<Config>),
    Activity(NowPlaying),
    Clear,
    Shutdown,
}

fn next_retry_delay(current: Duration) -> Duration {
    Duration::from_secs(current.as_secs().saturating_mul(2).min(60))
}

const RETRY_INITIAL: Duration = Duration::from_secs(2);
const RETRY_TICK: Duration = Duration::from_secs(1);

struct WorkerState {
    config: Option<Config>,
    client: Option<DiscordIpcClient>,
    latest: Option<NowPlaying>,
    retry_at: Instant,
    retry_delay: Duration,
    status: Arc<Mutex<Status>>,
}

/// Sends presence updates to a dedicated thread so Discord IPC never stalls UI.
pub struct Presence {
    tx: Sender<Command>,
    status: Arc<Mutex<Status>>,
}

impl Presence {
    pub fn spawn() -> Self {
        let (tx, rx) = crossbeam_channel::unbounded();
        let status = Arc::new(Mutex::new(Status::default()));
        let worker_status = status.clone();
        thread::Builder::new()
            .name("fastcloud-discord".to_owned())
            .spawn(move || run(rx, worker_status))
            .unwrap_or_else(|error| {
                log::warn!("Discord worker unavailable: {error}");
                thread::spawn(|| {})
            });
        Self { tx, status }
    }

    pub fn configure(&self, config: Option<Config>) {
        let _ = self.tx.send(Command::Configure(config));
    }

    pub fn update(&self, track: NowPlaying) {
        let _ = self.tx.send(Command::Activity(track));
    }

    pub fn clear(&self) {
        let _ = self.tx.send(Command::Clear);
    }

    pub fn status(&self) -> Status {
        self.status
            .lock()
            .map(|status| status.clone())
            .unwrap_or_default()
    }
}

impl Drop for Presence {
    fn drop(&mut self) {
        let _ = self.tx.send(Command::Shutdown);
    }
}

fn publish(state: &WorkerState, configured: bool, connected: bool, error: Option<String>) {
    if let Ok(mut status) = state.status.lock() {
        *status = Status {
            configured,
            connected,
            error,
        };
    }
}

fn normalized_config(mut config: Config) -> Option<Config> {
    config.client_id = config
        .client_id
        .map(|id| id.trim().to_owned())
        .filter(|id| !id.is_empty());
    config.client_id.is_some().then_some(config)
}

fn run(rx: Receiver<Command>, status: Arc<Mutex<Status>>) {
    let mut state = WorkerState {
        config: None,
        client: None,
        latest: None,
        retry_at: Instant::now(),
        retry_delay: RETRY_INITIAL,
        status,
    };
    loop {
        match rx.recv_timeout(RETRY_TICK) {
            Err(crossbeam_channel::RecvTimeoutError::Disconnected) => {
                close(&mut state.client);
                break;
            }
            Err(crossbeam_channel::RecvTimeoutError::Timeout) => {}
            Ok(command) => match command {
                Command::Configure(config) => {
                    let next = config.and_then(normalized_config);
                    let same_client = state
                        .config
                        .as_ref()
                        .and_then(|current| current.client_id.as_deref())
                        == next.as_ref().and_then(|next| next.client_id.as_deref())
                        && state.client.is_some();
                    state.config = next;
                    state.retry_at = Instant::now();
                    state.retry_delay = RETRY_INITIAL;
                    if state.config.is_none() {
                        close(&mut state.client);
                        publish(&state, false, false, None);
                    } else if same_client {
                        try_apply(&mut state);
                    } else {
                        close(&mut state.client);
                        publish(&state, true, false, None);
                    }
                }
                Command::Activity(track) => {
                    let was_playing = state.latest.as_ref().is_some_and(|previous| previous.playing);
                    if track.playing && !was_playing {
                        state.retry_at = Instant::now();
                        state.retry_delay = RETRY_INITIAL;
                    }
                    state.latest = Some(track);
                    try_apply(&mut state);
                }
                Command::Clear => {
                    state.latest = None;
                    try_apply(&mut state);
                }
                Command::Shutdown => {
                    close(&mut state.client);
                    break;
                }
            },
        }

        if state.config.is_some() && state.client.is_none() && Instant::now() >= state.retry_at {
            reconnect(&mut state);
        }
    }
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
        .min(i64::MAX as u128) as i64
}

enum RpcError {
    Rejected(String),
    Connection(String),
}

impl RpcError {
    fn message(self) -> String {
        match self {
            Self::Rejected(message) | Self::Connection(message) => message,
        }
    }
}

static NONCE: AtomicU64 = AtomicU64::new(1);

fn connect_with_handshake(client: &mut DiscordIpcClient, client_id: &str) -> Result<(), String> {
    client.connect_ipc().map_err(|error| error.to_string())?;
    client
        .send(json!({"v": 1, "client_id": client_id}), 0)
        .map_err(|error| error.to_string())?;
    let (opcode, response) = client.recv().map_err(|error| error.to_string())?;
    if opcode == 1 && response.get("evt").and_then(Value::as_str) == Some("READY") {
        return Ok(());
    }
    let message = response
        .pointer("/data/message")
        .and_then(Value::as_str)
        .unwrap_or("Discord rejected the handshake");
    let code = response
        .pointer("/data/code")
        .and_then(Value::as_i64)
        .unwrap_or(0);
    Err(format!("{message} ({code})"))
}

fn rpc_command(client: &mut DiscordIpcClient, mut payload: Value) -> Result<(), RpcError> {
    let nonce = format!(
        "veirune-{}-{}",
        std::process::id(),
        NONCE.fetch_add(1, Ordering::Relaxed)
    );
    payload["nonce"] = Value::String(nonce.clone());
    client
        .send(payload, 1)
        .map_err(|error| RpcError::Connection(error.to_string()))?;
    for _ in 0..8 {
        let (opcode, response) = client
            .recv()
            .map_err(|error| RpcError::Connection(error.to_string()))?;
        if opcode == 2 {
            return Err(RpcError::Connection("Discord closed the IPC connection".into()));
        }
        if response.get("nonce").and_then(Value::as_str) != Some(nonce.as_str()) {
            continue;
        }
        if response.get("evt").and_then(Value::as_str) == Some("ERROR") {
            let message = response
                .pointer("/data/message")
                .and_then(Value::as_str)
                .unwrap_or("Discord rejected the activity");
            let code = response
                .pointer("/data/code")
                .and_then(Value::as_i64)
                .unwrap_or(0);
            return Err(RpcError::Rejected(format!("{message} ({code})")));
        }
        return Ok(());
    }
    Err(RpcError::Rejected(
        "Discord did not acknowledge the activity".into(),
    ))
}

fn activity_variants(mut activity: Value) -> Vec<Value> {
    let mut variants = vec![activity.clone()];
    for field in ["status_display_type", "buttons", "assets", "timestamps", "name"] {
        if activity.get(field).is_some() {
            let mut candidate = activity.clone();
            if let Some(object) = candidate.as_object_mut() {
                object.remove(field);
            }
            variants.push(candidate);
        }
    }
    if let Some(object) = activity.as_object_mut() {
        object.remove("status_display_type");
        object.remove("buttons");
        object.remove("assets");
        object.remove("timestamps");
        object.remove("name");
    }
    if activity.get("details").is_none() && activity.get("state").is_none() {
        let mut named = activity.clone();
        if let Some(object) = named.as_object_mut() {
            object.insert("details".into(), Value::String("Veirune".into()));
        }
        variants.push(named);
    }
    variants.push(activity);
    let mut unique = Vec::new();
    for variant in variants {
        if !unique.contains(&variant) {
            unique.push(variant);
        }
    }
    unique
}

fn apply_latest(
    client: &mut DiscordIpcClient,
    config: &Config,
    latest: Option<&NowPlaying>,
    now_ms: i64,
) -> Result<(), RpcError> {
    let Some(activity) = latest.and_then(|track| activity_for(track, now_ms, config)) else {
        return rpc_command(
            client,
            json!({
                "cmd": "SET_ACTIVITY",
                "args": {"pid": std::process::id(), "activity": Value::Null}
            }),
        );
    };
    let activity = serde_json::to_value(activity)
        .map_err(|error| RpcError::Connection(error.to_string()))?;
    let variants = activity_variants(activity);
    let mut previous_error = None;
    for variant in variants {
        let result = rpc_command(
            client,
            json!({
                "cmd": "SET_ACTIVITY",
                "args": {"pid": std::process::id(), "activity": variant}
            }),
        );
        match result {
            Ok(()) => {
                if let Some(error) = previous_error {
                    log::warn!("Discord Rich Presence used a reduced activity after: {error}");
                }
                return Ok(());
            }
            Err(RpcError::Rejected(error)) => previous_error = Some(error),
            Err(error) => return Err(error),
        }
    }
    Err(RpcError::Rejected(
        previous_error.unwrap_or_else(|| "Discord rejected the activity".into()),
    ))
}

fn try_apply(state: &mut WorkerState) {
    let result = {
        let Some(client) = state.client.as_mut() else {
            return;
        };
        let Some(config) = state.config.as_ref() else {
            return;
        };
        apply_latest(client, config, state.latest.as_ref(), now_ms())
    };
    match result {
        Ok(()) => publish(state, true, true, None),
        Err(RpcError::Connection(error)) => {
            log::warn!("Discord Rich Presence update failed: {error}");
            close(&mut state.client);
            publish(state, true, false, Some(error));
            schedule_retry(state);
        }
        Err(RpcError::Rejected(error)) => {
            log::warn!("Discord rejected Rich Presence activity: {error}");
            publish(state, true, true, Some(error));
        }
    }
}

fn reconnect(state: &mut WorkerState) {
    let Some(config) = state.config.clone() else {
        return;
    };
    let Some(client_id) = config.client_id.as_deref() else {
        return;
    };
    let mut next = DiscordIpcClient::new(client_id);
    if let Err(error) = connect_with_handshake(&mut next, client_id) {
        log::warn!("Discord Rich Presence connection failed: {error}");
        let _ = next.close();
        publish(state, true, false, Some(error));
        schedule_retry(state);
        return;
    }
    let applied = apply_latest(&mut next, &config, state.latest.as_ref(), now_ms());
    state.client = Some(next);
    state.retry_delay = RETRY_INITIAL;
    match applied {
        Ok(()) => publish(state, true, true, None),
        Err(RpcError::Rejected(error)) => {
            log::warn!("Discord rejected Rich Presence activity: {error}");
            publish(state, true, true, Some(error));
        }
        Err(RpcError::Connection(error)) => {
            log::warn!("Discord Rich Presence update failed: {error}");
            close(&mut state.client);
            publish(state, true, false, Some(error));
            schedule_retry(state);
        }
    }
}

fn schedule_retry(state: &mut WorkerState) {
    state.retry_at = Instant::now() + state.retry_delay;
    state.retry_delay = next_retry_delay(state.retry_delay);
}

fn close(client: &mut Option<DiscordIpcClient>) {
    if let Some(mut active) = client.take() {
        let _ = active.close();
    }
}

fn clean_text(value: &str) -> Option<String> {
    let cleaned = value.split_whitespace().collect::<Vec<_>>().join(" ");
    if cleaned.is_empty() {
        return None;
    }
    Some(cleaned.chars().take(128).collect())
}

fn activity_for(track: &NowPlaying, now_ms: i64, config: &Config) -> Option<Activity<'static>> {
    if !track.playing && config.hide_on_pause {
        return None;
    }
    let title = clean_text(&track.title);
    let artist = clean_text(&track.artist);
    let lyric = if config.lyrics {
        track.lyric.as_deref().and_then(clean_text)
    } else {
        None
    };
    let mut activity = Activity::new().activity_type(ActivityType::Listening);

    if config.display == DiscordDisplay::Activity {
        return Some(activity.status_display_type(StatusDisplayType::Name));
    }

    let details = match config.display {
        DiscordDisplay::Track => title.clone().or_else(|| artist.clone()),
        DiscordDisplay::Artist => artist.clone().or_else(|| title.clone()),
        DiscordDisplay::Activity => None,
    };
    if let Some(details) = details {
        activity = activity.details(details);
    }
    let state = match config.display {
        DiscordDisplay::Track => lyric.clone().or_else(|| artist.clone()),
        DiscordDisplay::Artist => lyric.clone(),
        DiscordDisplay::Activity => None,
    };
    if let Some(state) = state {
        activity = activity.state(state);
    }

    let status_display = if lyric.is_some() {
        StatusDisplayType::State
    } else {
        match config.status_line {
            DiscordStatusLine::App => StatusDisplayType::Name,
            DiscordStatusLine::Track => StatusDisplayType::Details,
            DiscordStatusLine::Artist => match config.display {
                DiscordDisplay::Track => StatusDisplayType::State,
                _ => StatusDisplayType::Details,
            },
        }
    };
    activity = activity.status_display_type(status_display);

    if let Some(artwork) = track
        .artwork_url
        .as_deref()
        .map(str::trim)
        .filter(|url| url.starts_with("https://") || url.starts_with("http://"))
    {
        let mut assets = Assets::new().large_image(artwork.to_owned());
        if let Some(title) = title.as_ref() {
            assets = assets.large_text(title.clone());
        }
        activity = activity.assets(assets);
    }

    if track.playing {
        let start = now_ms.saturating_sub(track.elapsed_secs.max(0).saturating_mul(1000));
        activity = activity.timestamps(
            Timestamps::new()
                .start(start)
                .end(start.saturating_add(track.duration_secs.max(0).saturating_mul(1000))),
        );
    }

    if config.button {
        if let Some(url) = track
            .track_url
            .as_deref()
            .map(str::trim)
            .filter(|url| {
                (url.starts_with("https://") || url.starts_with("http://")) && url.len() <= 512
            })
        {
            activity = activity.buttons(vec![Button::new("Listen on SoundCloud", url.to_owned())]);
        }
    }

    Some(activity)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn track(playing: bool) -> NowPlaying {
        NowPlaying {
            title: "Song".into(),
            artist: "Artist".into(),
            artwork_url: None,
            track_url: None,
            duration_secs: 180,
            elapsed_secs: 65,
            playing,
            lyric: None,
        }
    }

    #[test]
    fn pause_hides_only_when_requested_and_resume_keeps_position() {
        let config = Config::default();
        let mut current = track(false);
        assert!(activity_for(&current, 1_800_000_000_000, &config).is_some());
        current.playing = true;
        let value = serde_json::to_value(
            activity_for(&current, 1_800_000_000_000, &config).unwrap(),
        )
        .unwrap();
        assert_eq!(value["timestamps"]["start"], 1_799_999_935_000i64);
        assert_eq!(value["timestamps"]["end"], 1_800_000_115_000i64);
        assert_eq!(value["state"], "Artist");

        let hide = Config {
            hide_on_pause: true,
            ..Config::default()
        };
        current.playing = false;
        assert!(activity_for(&current, 1_800_000_000_000, &hide).is_none());
    }

    #[test]
    fn display_modes_and_status_line_shape_the_activity() {
        let mut current = track(true);
        current.track_url = Some("https://soundcloud.com/artist/song".into());
        let all = serde_json::to_value(
            activity_for(&current, 1_800_000_000_000, &Config::default()).unwrap(),
        )
        .unwrap();
        assert_eq!(all["details"], "Song");
        assert_eq!(all["state"], "Artist");
        assert_eq!(all["status_display_type"], 2);
        assert_eq!(all["buttons"][0]["label"], "Listen on SoundCloud");

        let artist = Config {
            display: DiscordDisplay::Artist,
            ..Config::default()
        };
        let value = serde_json::to_value(
            activity_for(&current, 1_800_000_000_000, &artist).unwrap(),
        )
        .unwrap();
        assert_eq!(value["details"], "Artist");
        assert!(value.get("state").is_none());
        assert_eq!(value["status_display_type"], 2);

        let app_status = Config {
            status_line: DiscordStatusLine::App,
            ..Config::default()
        };
        let value = serde_json::to_value(
            activity_for(&current, 1_800_000_000_000, &app_status).unwrap(),
        )
        .unwrap();
        assert_eq!(value["status_display_type"], 0);

        let activity_only = Config {
            display: DiscordDisplay::Activity,
            ..Config::default()
        };
        let value = serde_json::to_value(
            activity_for(&current, 1_800_000_000_000, &activity_only).unwrap(),
        )
        .unwrap();
        assert!(value.get("details").is_none());
        assert!(value.get("state").is_none());
        assert!(value.get("buttons").is_none());
        assert_eq!(value["status_display_type"], 0);
    }

    #[test]
    fn synced_lyrics_replace_the_status_line_and_buttons_can_be_hidden() {
        let mut current = track(true);
        current.lyric = Some("Current line".into());
        current.track_url = Some("https://soundcloud.com/artist/song".into());
        let config = Config::default();
        let value = serde_json::to_value(
            activity_for(&current, 1_800_000_000_000, &config).unwrap(),
        )
        .unwrap();
        assert_eq!(value["state"], "Current line");
        assert_eq!(value["status_display_type"], 1);

        let no_lyrics = Config {
            lyrics: false,
            button: false,
            ..Config::default()
        };
        let value = serde_json::to_value(
            activity_for(&current, 1_800_000_000_000, &no_lyrics).unwrap(),
        )
        .unwrap();
        assert_eq!(value["state"], "Artist");
        assert_eq!(value["status_display_type"], 2);
        assert!(value.get("buttons").is_none());
    }

    #[test]
    fn long_lines_are_trimmed_to_discords_limit() {
        let mut current = track(true);
        current.title = format!("  {}\nsecond line  ", "a".repeat(200));
        let value =
            serde_json::to_value(activity_for(&current, 0, &Config::default()).unwrap()).unwrap();
        assert_eq!(value["details"].as_str().unwrap().chars().count(), 128);
        assert!(!value["details"].as_str().unwrap().contains('\n'));
    }

    #[test]
    fn retry_delay_doubles_until_the_one_minute_cap() {
        assert_eq!(
            next_retry_delay(std::time::Duration::from_secs(2)),
            std::time::Duration::from_secs(4)
        );
        assert_eq!(
            next_retry_delay(std::time::Duration::from_secs(40)),
            std::time::Duration::from_secs(60)
        );
    }
}
