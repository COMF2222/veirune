//! Non-blocking Discord Rich Presence worker.

use std::collections::VecDeque;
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
    pub playback_rate: f32,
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
    pub paused_label: String,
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
            paused_label: "Paused".into(),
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
const DEBOUNCE: Duration = Duration::from_millis(300);
const HEARTBEAT: Duration = Duration::from_secs(15);
const RATE_WINDOW: Duration = Duration::from_secs(20);
const RATE_LIMIT: usize = 5;

struct WorkerState {
    config: Option<Config>,
    client: Option<DiscordIpcClient>,
    latest: Option<NowPlaying>,
    pending: bool,
    pending_since: Instant,
    activity_visible: bool,
    refresh_at: Instant,
    sent_times: VecDeque<Instant>,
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

fn mark_pending(state: &mut WorkerState) {
    if !state.pending {
        state.pending = true;
        state.pending_since = Instant::now();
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
    let now = Instant::now();
    let mut state = WorkerState {
        config: None,
        client: None,
        latest: None,
        pending: false,
        pending_since: now,
        activity_visible: false,
        refresh_at: now,
        sent_times: VecDeque::new(),
        retry_at: now,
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
                        state.pending = false;
                        state.activity_visible = false;
                        state.sent_times.clear();
                        publish(&state, false, false, None);
                    } else if same_client {
                        mark_pending(&mut state);
                        publish(&state, true, true, state_status_error(&state));
                    } else {
                        close(&mut state.client);
                        state.activity_visible = false;
                        state.sent_times.clear();
                        state.pending = true;
                        state.pending_since = Instant::now();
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
                    mark_pending(&mut state);
                }
                Command::Clear => {
                    state.latest = None;
                    mark_pending(&mut state);
                }
                Command::Shutdown => {
                    close(&mut state.client);
                    break;
                }
            },
        }

        let now = Instant::now();
        if state.config.is_some() && state.client.is_none() && now >= state.retry_at {
            reconnect(&mut state);
        }
        deliver(&mut state);
    }
}

fn state_status_error(state: &WorkerState) -> Option<String> {
    state
        .status
        .lock()
        .ok()
        .and_then(|status| status.error.clone())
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

static NONCE: AtomicU64 = AtomicU64::new(1);

fn diagnostic(message: &str) {
    let Ok(paths) = crate::config::app_paths() else {
        return;
    };
    let path = paths.root.join("discord-presence.log");
    if std::fs::metadata(&path).is_ok_and(|meta| meta.len() > 256 * 1024) {
        let _ = std::fs::write(&path, "");
    }
    if let Ok(mut file) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
    {
        use std::io::Write;
        let _ = writeln!(file, "{} {}", now_ms(), message);
    }
}

fn connect_with_handshake(client: &mut DiscordIpcClient, client_id: &str) -> Result<(), String> {
    client.connect_ipc().map_err(|error| error.to_string())?;
    client
        .send(json!({"v": 1, "client_id": client_id}), 0)
        .map_err(|error| error.to_string())?;
    let (opcode, response) = client.recv().map_err(|error| error.to_string())?;
    diagnostic(&format!(
        "handshake opcode={opcode} reply={}",
        response.to_string().chars().take(300).collect::<String>()
    ));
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
            diagnostic(&format!("reply error code={code} message={message}"));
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
        diagnostic("clear activity");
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
    for (index, variant) in variants.into_iter().enumerate() {
        if index == 0 {
            diagnostic(&format!(
                "activity {}",
                variant.to_string().chars().take(600).collect::<String>()
            ));
        }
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
                    diagnostic(&format!("activity accepted as variant {index} after: {error}"));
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

fn deliver(state: &mut WorkerState) {
    if state.config.is_none() {
        return;
    }
    let now = Instant::now();
    while state
        .sent_times
        .front()
        .is_some_and(|at| now.duration_since(*at) >= RATE_WINDOW)
    {
        state.sent_times.pop_front();
    }
    let want_visible = {
        let Some(config) = state.config.as_ref() else {
            return;
        };
        state
            .latest
            .as_ref()
            .and_then(|track| activity_for(track, now_ms(), config))
            .is_some()
    };
    let heartbeat_due =
        state.activity_visible && want_visible && now >= state.refresh_at && !state.pending;
    if !state.pending && !heartbeat_due {
        return;
    }
    if state.pending {
        if now.duration_since(state.pending_since) < DEBOUNCE {
            return;
        }
        if !want_visible && !state.activity_visible {
            state.pending = false;
            return;
        }
    }
    if state.sent_times.len() >= RATE_LIMIT || state.client.is_none() {
        return;
    }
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
        Ok(()) => {
            state.sent_times.push_back(now);
            state.pending = false;
            state.activity_visible = want_visible;
            state.refresh_at = now + HEARTBEAT;
            publish(state, true, true, None);
        }
        Err(RpcError::Connection(error)) => {
            log::warn!("Discord Rich Presence update failed: {error}");
            close(&mut state.client);
            state.activity_visible = false;
            publish(state, true, false, Some(error));
            schedule_retry(state);
        }
        Err(RpcError::Rejected(error)) => {
            log::warn!("Discord rejected Rich Presence activity: {error}");
            state.pending = false;
            state.refresh_at = now + HEARTBEAT;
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
    state.client = Some(next);
    state.activity_visible = false;
    state.retry_delay = RETRY_INITIAL;
    state.pending = true;
    state.pending_since = Instant::now() - DEBOUNCE;
    publish(state, true, true, state_status_error(state));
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
    let mut out = String::new();
    let mut units = 0;
    for ch in cleaned.trim().chars() {
        units += ch.len_utf16();
        if units > 128 {
            break;
        }
        out.push(ch);
    }
    while out.chars().count() < 2 {
        out.push('\u{200b}');
    }
    Some(out)
}

fn track_url(raw: &str) -> Option<String> {
    let clean = raw.split('?').next().unwrap_or_default().trim();
    (!clean.is_empty() && clean.len() <= 512).then(|| clean.to_owned())
}

fn large_artwork(url: &str) -> String {
    let Some(dot) = url.rfind('.') else {
        return url.to_owned();
    };
    let (head, ext) = url.split_at(dot);
    let Some(dash) = head.rfind('-') else {
        return url.to_owned();
    };
    let size = &head[dash + 1..];
    if size.is_empty() || size.contains(['.', '/']) || ext.len() < 2 {
        return url.to_owned();
    }
    format!("{}-t500x500{ext}", &head[..dash])
}

fn activity_for(track: &NowPlaying, now_ms: i64, config: &Config) -> Option<Activity<'static>> {
    if !track.playing && config.hide_on_pause {
        return None;
    }
    let title = clean_text(&track.title);
    let artist = clean_text(&track.artist);
    let lyric = if config.lyrics && track.playing {
        track.lyric.as_deref().and_then(clean_text)
    } else {
        None
    };
    let paused = clean_text(&config.paused_label).unwrap_or_else(|| "Paused".into());

    let name = match (config.display, config.status_line) {
        (DiscordDisplay::Activity, _) | (_, DiscordStatusLine::App) => None,
        (DiscordDisplay::Track, DiscordStatusLine::Track) => title.clone().or_else(|| artist.clone()),
        _ => artist.clone().or_else(|| title.clone()),
    };

    let mut activity = Activity::new().activity_type(ActivityType::Listening);
    if let Some(name) = name {
        activity = activity.name(name);
    }

    match config.display {
        DiscordDisplay::Track => {
            if let Some(details) = title.clone().or_else(|| artist.clone()) {
                activity = activity.details(details);
            }
            let state = match (&lyric, track.playing) {
                (Some(line), _) => Some(line.clone()),
                (None, true) => artist.clone(),
                (None, false) => Some(paused.clone()),
            };
            if let Some(state) = state {
                activity = activity.state(state);
            }
        }
        DiscordDisplay::Artist => {
            if let Some(details) = artist.clone().or_else(|| title.clone()) {
                activity = activity.details(details);
            }
            let state = match &lyric {
                Some(line) => Some(line.clone()),
                None if !track.playing => Some(paused.clone()),
                None => None,
            };
            if let Some(state) = state {
                activity = activity.state(state);
            }
        }
        DiscordDisplay::Activity => {
            if !track.playing {
                activity = activity.details(paused.clone());
            }
        }
    }

    let status_display = match (config.display, config.status_line) {
        (DiscordDisplay::Activity, _) | (_, DiscordStatusLine::App) => StatusDisplayType::Name,
        (DiscordDisplay::Track, DiscordStatusLine::Artist) if track.playing => {
            StatusDisplayType::State
        }
        _ => StatusDisplayType::Details,
    };
    activity = activity.status_display_type(status_display);

    if let Some(artwork) = track
        .artwork_url
        .as_deref()
        .map(str::trim)
        .filter(|url| url.starts_with("https://") || url.starts_with("http://"))
    {
        let mut assets = Assets::new().large_image(large_artwork(artwork));
        if config.display == DiscordDisplay::Track && lyric.is_some() {
            if let Some(artist) = artist.as_ref() {
                assets = assets.large_text(artist.clone());
            }
        }
        activity = activity.assets(assets);
    }

    if track.playing {
        let rate = if track.playback_rate > 0.0 && track.playback_rate.is_finite() {
            f64::from(track.playback_rate)
        } else {
            1.0
        };
        let start = ((now_ms as f64 / 1000.0) - (track.elapsed_secs.max(0) as f64 / rate)).round() as i64;
        let mut stamps = Timestamps::new().start(start);
        if track.duration_secs > 0 {
            let length = (track.duration_secs as f64 / rate).round() as i64;
            stamps = stamps.end(start + length);
        }
        activity = activity.timestamps(stamps);
    }

    if config.button {
        if let Some(url) = track.track_url.as_deref().and_then(track_url) {
            activity = activity.buttons(vec![Button::new("Listen on SoundCloud", url)]);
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
            playback_rate: 1.0,
        }
    }

    #[test]
    fn pause_hides_only_when_requested_and_resume_keeps_position() {
        let config = Config::default();
        let mut current = track(false);
        let paused = serde_json::to_value(
            activity_for(&current, 1_800_000_000_000, &config).unwrap(),
        )
        .unwrap();
        assert_eq!(paused["state"], "Paused");
        assert!(paused.get("timestamps").is_none());
        current.playing = true;
        let value = serde_json::to_value(
            activity_for(&current, 1_800_000_000_000, &config).unwrap(),
        )
        .unwrap();
        assert_eq!(value["timestamps"]["start"], 1_799_999_935i64);
        assert_eq!(value["timestamps"]["end"], 1_800_000_115i64);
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
        current.track_url = Some("https://soundcloud.com/artist/song?utm_source=test".into());
        let all = serde_json::to_value(
            activity_for(&current, 1_800_000_000_000, &Config::default()).unwrap(),
        )
        .unwrap();
        assert_eq!(all["name"], "Song");
        assert_eq!(all["details"], "Song");
        assert_eq!(all["state"], "Artist");
        assert_eq!(all["status_display_type"], 2);
        assert_eq!(all["buttons"][0]["label"], "Listen on SoundCloud");
        assert_eq!(all["buttons"][0]["url"], "https://soundcloud.com/artist/song");

        let artist = Config {
            display: DiscordDisplay::Artist,
            ..Config::default()
        };
        let value = serde_json::to_value(
            activity_for(&current, 1_800_000_000_000, &artist).unwrap(),
        )
        .unwrap();
        assert_eq!(value["name"], "Artist");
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
        assert!(value.get("name").is_none());
        assert_eq!(value["status_display_type"], 0);

        let activity_only = Config {
            display: DiscordDisplay::Activity,
            ..Config::default()
        };
        let value = serde_json::to_value(
            activity_for(&current, 1_800_000_000_000, &activity_only).unwrap(),
        )
        .unwrap();
        assert!(value.get("name").is_none());
        assert!(value.get("details").is_none());
        assert!(value.get("state").is_none());
        assert_eq!(value["status_display_type"], 0);
        assert_eq!(value["buttons"][0]["url"], "https://soundcloud.com/artist/song");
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
        assert_eq!(value["status_display_type"], 2);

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
    fn long_lines_and_artwork_are_normalized_for_discord() {
        let mut current = track(true);
        current.title = format!("  {}\nsecond line  ", "a".repeat(200));
        current.artwork_url =
            Some("https://i1.sndcdn.com/artworks-abc-large.jpg".into());
        let value =
            serde_json::to_value(activity_for(&current, 0, &Config::default()).unwrap()).unwrap();
        assert_eq!(value["details"].as_str().unwrap().chars().count(), 128);
        assert!(!value["details"].as_str().unwrap().contains('\n'));
        assert_eq!(
            value["assets"]["large_image"],
            "https://i1.sndcdn.com/artworks-abc-t500x500.jpg"
        );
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
