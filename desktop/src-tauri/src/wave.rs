use crate::api::{self, models::Track};
use chrono::{Local, Timelike};
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use std::{collections::{HashMap, HashSet}, path::PathBuf, sync::Arc, time::Duration};

const MAX_LIKES: usize = 500;
const MAX_WAVE_TRACKS: usize = 40;
const RECENT_DAYS: i64 = 28;

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default)]
struct DailyFeedback {
    day: i64,
    plays: u32,
    engaged: u32,
    skips: u32,
    dayparts: [u32; 4],
    engaged_dayparts: [u32; 4],
    skip_dayparts: [u32; 4],
}

enum FeedbackEvent { Play, Engage, Skip }

#[derive(Default)]
struct FeedbackStrength {
    plays: f64,
    engaged: f64,
    skips: f64,
    dayparts: [f64; 4],
    engaged_dayparts: [f64; 4],
    skip_dayparts: [f64; 4],
}

#[derive(Clone, Debug)]
pub struct TrackIdentity {
    id: u64,
    title: String,
    artist: Option<String>,
    performer_keys: Vec<String>,
    version: String,
    duration_ms: u64,
    audio_embedding: Option<Vec<i8>>,
    isrc: Option<String>,
}

fn words(value: &str) -> String {
    value.to_lowercase().replace('ё', "е").chars()
        .map(|ch| if ch.is_alphanumeric() { ch } else { ' ' })
        .collect::<String>().split_whitespace().collect::<Vec<_>>().join(" ")
}

fn performer_keys(value: &str) -> Vec<String> {
    let mut keys = vec![words(value)];
    for alias in value.split('|') {
        let key = words(alias);
        if key.chars().count() >= 4 && !keys.contains(&key) { keys.push(key); }
    }
    keys.retain(|key| !key.is_empty());
    keys
}

pub fn track_identity(track: &Track) -> TrackIdentity {
    let raw = track.title.trim();
    let known = words(track.artist());
    let anchored = [" - ", " – ", " — ", " | ", "-", "–", "—"].into_iter().find_map(|separator| {
        raw.match_indices(separator).find_map(|(index, _)| {
            let left = raw[..index].trim();
            let right = raw[index + separator.len()..].trim();
            if known.is_empty() || left.is_empty() || right.is_empty() { return None; }
            if words(left) == known { Some((track.artist(), right)) }
            else if words(right) == known { Some((track.artist(), left)) }
            else { None }
        })
    });
    let (title_artist, raw_title) = anchored.or_else(|| [" - ", " – ", " — "]
        .iter().find_map(|separator| raw.split_once(separator))
        .filter(|(artist, title)| !artist.trim().is_empty() && !title.trim().is_empty()
            && artist.chars().count() < 80))
        .map_or((None, raw), |(artist, title)| (Some(artist.trim().to_string()), title));
    let full = words(raw_title);
    let variants = ["remix", "live", "slowed", "sped up", "nightcore", "instrumental", "acoustic", "cover", "demo"];
    let is_variant = |value: &str| {
        let padded = format!(" {value} ");
        variants.iter().any(|term| padded.contains(&format!(" {term} ")))
    };
    let mut version_parts = Vec::new();
    let mut clean = raw_title.to_string();
    for (open, close) in [('(', ')'), ('[', ']')] {
        while let Some(start) = clean.find(open) {
            let Some(offset) = clean[start + 1..].find(close) else { break };
            let end = start + 1 + offset + 1;
            let qualifier = words(&clean[start + 1..end - 1]);
            if is_variant(&qualifier) { version_parts.push(qualifier); }
            clean.replace_range(start..end, " ");
        }
    }
    let version = if version_parts.is_empty() {
        variants.into_iter().filter(|term| {
            let padded = format!(" {full} ");
            padded.contains(&format!(" {term} "))
        }).collect::<Vec<_>>().join(" ")
    } else { version_parts.join(" ") };
    let mut title = words(&clean);
    for suffix in ["official audio", "official video", "official music video", "lyrics", "lyric video"] {
        title = title.trim_end_matches(suffix).trim().to_string();
    }
    if title.is_empty() { title = full; }
    let explicit = track.publisher_metadata.as_ref().and_then(|metadata| metadata.artist.as_deref())
        .or(track.metadata_artist.as_deref()).map(str::to_string).filter(|value| !value.trim().is_empty());
    let performer = title_artist.clone().or(explicit.clone())
        .unwrap_or_else(|| track.artist().to_string());
    TrackIdentity {
        id: track.id,
        title, performer_keys: performer_keys(&performer),
        artist: title_artist.or(explicit).map(|value| words(&value)), version,
        duration_ms: track.effective_duration_ms(),
        audio_embedding: None,
        isrc: track.publisher_metadata.as_ref().and_then(|metadata| metadata.isrc.as_ref())
            .map(|code| code.chars().filter(char::is_ascii_alphanumeric).flat_map(char::to_uppercase).collect::<String>())
            .filter(|code| code.len() == 12),
    }
}

pub fn same_recording(a: &TrackIdentity, b: &TrackIdentity) -> bool {
    if a.isrc.is_some() && a.isrc == b.isrc { return true; }
    if a.title.is_empty() || b.title.is_empty() || a.version != b.version { return false; }
    let same_title = a.title == b.title;
    let near_title = a.title.len().min(b.title.len()) >= 9
        && (a.title.contains(&b.title) || b.title.contains(&a.title));
    if !same_title && !near_title { return false; }
    let duration_close = a.duration_ms > 0 && b.duration_ms > 0
        && a.duration_ms.abs_diff(b.duration_ms) <= (a.duration_ms.min(b.duration_ms) / 20).clamp(6_000, 15_000);
    if duration_close && let (Some(left), Some(right)) = (&a.audio_embedding, &b.audio_embedding)
        && left.len() == right.len() && left.len() >= 256 {
        let dot: f64 = left.iter().zip(right).map(|(x, y)| f64::from(*x) * f64::from(*y)).sum();
        let norm = |v: &[i8]| v.iter().map(|x| f64::from(*x).powi(2)).sum::<f64>().sqrt();
        if dot / (norm(left) * norm(right)).max(1.0) >= 0.985 { return true; }
    }
    if !same_title { return false; }
    if let (Some(left), Some(right)) = (&a.artist, &b.artist) {
        if left != right && !a.performer_keys.iter().any(|key| b.performer_keys.contains(key)) { return false; }
    }
    if a.duration_ms == 0 || b.duration_ms == 0 {
        return a.artist.is_some() && b.artist.is_some()
            && a.performer_keys.iter().any(|key| b.performer_keys.contains(key));
    }
    duration_close
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default)]
struct Signal {
    track: Option<Track>,
    plays: u32,
    engaged: u32,
    skips: u32,
    disliked: bool,
    dayparts: [u32; 4],
    engaged_dayparts: [u32; 4],
    skip_dayparts: [u32; 4],
    last_played: i64,
    audio_embedding: Option<Vec<i8>>,
    recent: Vec<DailyFeedback>,
}

impl Signal {
    fn record(&mut self, event: FeedbackEvent, period: usize, now: i64) {
        let day = now.div_euclid(86_400);
        self.recent.retain(|entry| entry.day <= day && entry.day > day - RECENT_DAYS);
        let index = self.recent.iter().position(|entry| entry.day == day).unwrap_or_else(|| {
            self.recent.push(DailyFeedback { day, ..Default::default() });
            self.recent.len() - 1
        });
        let entry = &mut self.recent[index];
        let (total, local, daily, daily_local) = match event {
            FeedbackEvent::Play => (&mut self.plays, &mut self.dayparts[period], &mut entry.plays, &mut entry.dayparts[period]),
            FeedbackEvent::Engage => (&mut self.engaged, &mut self.engaged_dayparts[period], &mut entry.engaged, &mut entry.engaged_dayparts[period]),
            FeedbackEvent::Skip => (&mut self.skips, &mut self.skip_dayparts[period], &mut entry.skips, &mut entry.skip_dayparts[period]),
        };
        *total = total.saturating_add(1);
        *local = local.saturating_add(1);
        *daily = daily.saturating_add(1);
        *daily_local = daily_local.saturating_add(1);
        self.last_played = now;
    }

    fn strength(&self, now: i64) -> FeedbackStrength {
        // Legacy counters have only a last-play date. Keep that approximation
        // until daily feedback exists; a new listen must not rejuvenate every
        // historical play. Undated likes remain a small cold-start prior.
        let history_weight = if self.recent.is_empty() {
            if self.last_played > 0 { 0.15 + 1.8 * freshness(self.last_played, now) } else { 0.35 }
        } else { 0.15 };
        let mut result = FeedbackStrength::default();
        let mut add = |plays: u32, engaged: u32, skips: u32, dayparts: &[u32; 4], engaged_dayparts: &[u32; 4], skip_dayparts: &[u32; 4], weight: f64| {
            result.plays += f64::from(plays.min(12)) * weight;
            result.engaged += f64::from(engaged.min(12)) * weight;
            result.skips += f64::from(skips.min(12)) * weight;
            for period in 0..4 {
                result.dayparts[period] += f64::from(dayparts[period].min(8)) * weight;
                result.engaged_dayparts[period] += f64::from(engaged_dayparts[period].min(8)) * weight;
                result.skip_dayparts[period] += f64::from(skip_dayparts[period].min(8)) * weight;
            }
        };
        add(self.plays, self.engaged, self.skips, &self.dayparts, &self.engaged_dayparts, &self.skip_dayparts, history_weight);
        let today = now.div_euclid(86_400);
        for entry in &self.recent {
            if entry.day > today || entry.day <= today - RECENT_DAYS { continue; }
            let weight = 2.0 * 0.5_f64.powf((today - entry.day) as f64 / 7.0);
            add(entry.plays, entry.engaged, entry.skips, &entry.dayparts, &entry.engaged_dayparts, &entry.skip_dayparts, weight);
        }
        result
    }
}

fn freshness(timestamp: i64, now: i64) -> f64 {
    0.5_f64.powf(now.saturating_sub(timestamp).max(0) as f64 / (7.0 * 86_400.0))
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default)]
struct Profile {
    #[serde(skip)]
    taste: crate::config::MusicTaste,
    #[serde(skip)]
    mode: crate::config::WaveMode,
    #[serde(skip)]
    mood: crate::config::WaveMood,
    signals: HashMap<u64, Signal>,
    recent_starts: Vec<Track>,
    recommendations: Vec<Track>,
    start_counter: u32,
}

fn enriched_identity(track: &Track, profile: &Profile) -> TrackIdentity {
    let mut identity = track_identity(track);
    identity.audio_embedding = profile.signals.get(&identity.id)
        .and_then(|signal| signal.audio_embedding.clone());
    identity
}

pub(crate) struct DislikeFilter {
    ids: HashSet<u64>,
    recordings: Vec<TrackIdentity>,
}

impl DislikeFilter {
    fn from_profile(profile: &Profile) -> Self {
        Self {
            ids: profile.signals.iter().filter(|(_, signal)| signal.disliked)
                .map(|(&id, _)| id).collect(),
            recordings: profile.signals.values().filter(|signal| signal.disliked)
                .filter_map(|signal| signal.track.as_ref())
                .map(|track| enriched_identity(track, profile)).collect(),
        }
    }

    pub(crate) fn rejects(&self, track: &Track) -> bool {
        if self.ids.contains(&track.id) { return true; }
        let identity = track_identity(track);
        self.recordings.iter().any(|previous|
            (previous.isrc.is_some() && previous.isrc == identity.isrc)
            || (previous.performer_keys.iter().any(|key| identity.performer_keys.contains(key))
                && same_recording(previous, &identity)))
    }

    pub(crate) fn prune_saved_queue(&self, queue: &mut Vec<Track>, current: Option<usize>) -> Option<usize> {
        let mut next = None;
        let mut index = 0;
        let mut kept = 0;
        queue.retain(|track| {
            let old_index = index;
            index += 1;
            if self.rejects(track) { return false; }
            if next.is_none() && current.is_some_and(|current| old_index >= current) {
                next = Some(kept);
            }
            kept += 1;
            true
        });
        next
    }
}

#[derive(Clone)]
struct Observation {
    track: Track,
    position_ms: u64,
    duration_ms: u64,
    heard_ms: u64,
    daypart: usize,
    engagement_recorded: bool,
}

struct Inner {
    profile: Profile,
    current: Option<Observation>,
    embedding_in_flight: HashSet<u64>,
    embedding_failed_at: HashMap<u64, std::time::Instant>,
}

#[derive(Default)]
struct TextCache {
    vectors: HashMap<u64, Vec<f32>>,
    pending: HashSet<u64>,
}

#[derive(Default)]
struct StartState {
    recent: Vec<TrackIdentity>,
    recommendations: Vec<Track>,
}

pub struct Engine {
    preferences: Mutex<crate::config::MusicTaste>,
    options: Mutex<(crate::config::WaveMode, crate::config::WaveMood)>,
    path: PathBuf,
    inner: Mutex<Inner>,
    text_cache: Arc<Mutex<TextCache>>,
    starts: Mutex<StartState>,
    variation: std::sync::atomic::AtomicU32,
}

fn daypart(hour: u32) -> usize {
    match hour { 5..=10 => 0, 11..=16 => 1, 17..=22 => 2, _ => 3 }
}

fn current_daypart() -> usize { daypart(Local::now().hour()) }

impl Engine {
    pub fn new(path: PathBuf) -> Self {
        let mut profile = std::fs::read(&path).ok()
            .and_then(|bytes| serde_json::from_slice::<Profile>(&bytes).ok())
            .or_else(|| std::fs::read(path.with_extension("json.bak")).ok()
                .and_then(|bytes| serde_json::from_slice::<Profile>(&bytes).ok()))
            .unwrap_or_default();
        if profile.recent_starts.len() > 16 {
            profile.recent_starts.drain(..profile.recent_starts.len() - 16);
        }
        profile.recommendations.truncate(80);
        let starts = StartState {
            recent: profile.recent_starts.iter().map(track_identity).collect(),
            recommendations: profile.recommendations.clone(),
        };
        let variation = rand::random::<u32>().wrapping_add(profile.start_counter);
        Self { path, preferences: Mutex::new(crate::config::MusicTaste::default()), options: Mutex::new(Default::default()), variation: std::sync::atomic::AtomicU32::new(variation),
            text_cache: Arc::new(Mutex::new(TextCache::default())), starts: Mutex::new(starts), inner: Mutex::new(Inner {
            profile, current: None,
            embedding_in_flight: HashSet::new(), embedding_failed_at: HashMap::new(),
        }) }
    }

    pub fn next_variation(&self, requested: u32) -> u32 {
        self.variation.fetch_add(1, std::sync::atomic::Ordering::Relaxed).wrapping_add(requested)
    }

    fn save(&self, profile: &Profile) {
        if let Some(parent) = self.path.parent() {
            if let Err(error) = std::fs::create_dir_all(parent) {
                log::warn!("Could not create My Wave profile directory: {error}");
                return;
            }
        }
        if let Err(error) = self.save_inner(profile) {
            log::warn!("Could not save My Wave profile: {error}");
        }
    }

    fn save_inner(&self, profile: &Profile) -> Result<(), String> {
        use std::io::Write;
        let bytes = serde_json::to_vec(profile).map_err(|error| error.to_string())?;
        let temporary = self.path.with_extension("json.tmp");
        let backup = self.path.with_extension("json.bak");
        let mut file = std::fs::File::create(&temporary).map_err(|error| error.to_string())?;
        file.write_all(&bytes).map_err(|error| error.to_string())?;
        file.sync_all().map_err(|error| error.to_string())?;
        drop(file);
        if self.path.exists() {
            if backup.exists() { std::fs::remove_file(&backup).map_err(|error| error.to_string())?; }
            std::fs::rename(&self.path, &backup).map_err(|error| error.to_string())?;
        }
        if let Err(error) = std::fs::rename(&temporary, &self.path) {
            if backup.exists() { let _ = std::fs::rename(&backup, &self.path); }
            return Err(error.to_string());
        }
        Ok(())
    }

    pub fn observe(&self, track: Option<&Track>, position_ms: u64, duration_ms: u64, playing: bool, loading: bool) {
        let mut inner = self.inner.lock();
        if inner.current.as_ref().map(|seen| seen.track.id) != track.map(|item| item.id) {
            if let Some(previous) = inner.current.take() {
                if finish(&mut inner.profile, previous) { self.save(&inner.profile); }
            }
            inner.current = track.cloned().map(|track| Observation {
                track, position_ms, duration_ms, heard_ms: 0, daypart: current_daypart(), engagement_recorded: false,
            });
        } else if let Some(seen) = inner.current.as_mut() {
            // Count actual playback progress; a seek cannot fake a listen.
            let delta = position_ms.saturating_sub(seen.position_ms);
            if playing && !loading && delta <= 3_000 { seen.heard_ms = seen.heard_ms.saturating_add(delta); }
            seen.position_ms = position_ms;
            seen.duration_ms = duration_ms.max(seen.duration_ms);
            if !seen.engagement_recorded && seen.heard_ms >= 30_000 {
                let track = seen.track.clone();
                let period = seen.daypart;
                seen.engagement_recorded = true;
                let signal = inner.profile.signals.entry(track.id).or_default();
                signal.track = Some(track);
                signal.record(FeedbackEvent::Engage, period, chrono::Utc::now().timestamp());
                self.save(&inner.profile);
            }
        }
    }

    pub fn dislike(&self, track: &Track, disliked: bool) {
        let mut inner = self.inner.lock();
        let signal = inner.profile.signals.entry(track.id).or_default();
        signal.track = Some(track.clone());
        signal.disliked = disliked;
        self.save(&inner.profile);
    }

    pub fn disliked(&self, id: u64) -> bool {
        self.inner.lock().profile.signals.get(&id).is_some_and(|s| s.disliked)
    }

    pub fn disliked_tracks(&self) -> Vec<Track> {
        self.inner.lock().profile.signals.values().filter(|signal| signal.disliked)
            .filter_map(|signal| signal.track.clone()).collect()
    }

    pub fn replace_dislikes(&self, feedback: &std::collections::BTreeMap<String, crate::personal::Feedback>) {
        let mut inner = self.inner.lock();
        let desired: HashSet<_> = feedback.values().filter(|item| item.disliked).map(|item| item.track.id).collect();
        let current: HashSet<_> = inner.profile.signals.iter().filter(|(_,signal)| signal.disliked).map(|(&id,_)| id).collect();
        if current == desired { return; }
        for signal in inner.profile.signals.values_mut() { signal.disliked = false; }
        for item in feedback.values().filter(|item| item.disliked) {
            let signal = inner.profile.signals.entry(item.track.id).or_default();
            signal.disliked = true;
            signal.track = item.track.as_track();
        }
        self.save(&inner.profile);
    }

    // Keep feedback stable until the caller finishes updating the live queue.
    // A request started before a dislike must not append its stale result later.
    pub(crate) fn with_dislike_filter<R>(&self, update: impl FnOnce(&DislikeFilter) -> R) -> R {
        let inner = self.inner.lock();
        update(&DislikeFilter::from_profile(&inner.profile))
    }

    pub fn begin_audio_analysis(&self, track_id: u64) -> bool {
        let mut inner = self.inner.lock();
        if inner.profile.signals.get(&track_id).is_some_and(|signal| signal.audio_embedding.is_some())
            || inner.embedding_in_flight.contains(&track_id)
            || inner.embedding_failed_at.get(&track_id).is_some_and(|at| at.elapsed() < Duration::from_secs(600)) {
            return false;
        }
        inner.embedding_in_flight.insert(track_id);
        true
    }

    pub fn finish_audio_analysis(&self, track: &Track, embedding: Result<Vec<f32>, String>) {
        let mut inner = self.inner.lock();
        inner.embedding_in_flight.remove(&track.id);
        match embedding {
            Ok(values) if (256..=1024).contains(&values.len()) && values.iter().all(|v| v.is_finite()) => {
                let signal = inner.profile.signals.entry(track.id).or_default();
                signal.track = Some(track.clone());
                signal.audio_embedding = Some(values.into_iter()
                    .map(|value| (value.clamp(-1.0, 1.0) * 127.0).round() as i8).collect());
                self.save(&inner.profile);
            }
            Ok(_) => {
                log::warn!("CLAP returned an invalid embedding for track {}", track.id);
                inner.embedding_failed_at.insert(track.id, std::time::Instant::now());
            }
            Err(error) => {
                log::warn!("CLAP audio analysis failed for track {}: {error}", track.id);
                inner.embedding_failed_at.insert(track.id, std::time::Instant::now());
            }
        }
    }

    pub fn set_preferences(&self, mut preferences: crate::config::MusicTaste) {
        preferences.normalize();
        *self.preferences.lock() = preferences;
    }

    pub fn configure(&self, settings: &crate::config::Settings) {
        self.set_preferences(settings.music_taste.clone());
        *self.options.lock() = (settings.wave_mode, settings.wave_mood);
    }

    fn snapshot(&self) -> Profile {
        let mut profile = self.inner.lock().profile.clone();
        profile.taste = self.preferences.lock().clone();
        (profile.mode, profile.mood) = *self.options.lock();
        match profile.mode {
            crate::config::WaveMode::Familiar => { profile.taste.discovery = 0.1; profile.taste.repeat_days = 0; },
            crate::config::WaveMode::Discover => profile.taste.discovery = 0.95,
            crate::config::WaveMode::NoRepeats => profile.taste.repeat_days = 7,
            _ => {}
        }
        profile
    }
}

fn finish(profile: &mut Profile, seen: Observation) -> bool {
    let duration = seen.duration_ms.max(seen.track.effective_duration_ms());
    let completed = seen.heard_ms >= 180_000
        || duration > 0 && seen.heard_ms >= duration.saturating_mul(70) / 100;
    let skipped = seen.heard_ms >= 2_000 && seen.heard_ms < 45_000
        && (duration == 0 || seen.position_ms < duration.saturating_mul(40) / 100);
    if !completed && !skipped { return false; }
    let signal = profile.signals.entry(seen.track.id).or_default();
    signal.track = Some(seen.track);
    signal.record(if completed { FeedbackEvent::Play } else { FeedbackEvent::Skip }, seen.daypart, chrono::Utc::now().timestamp());
    if profile.signals.len() > 4_000 {
        let oldest = profile.signals.iter().filter(|(_, s)| !s.disliked)
            .min_by_key(|(_, s)| s.last_played).map(|(id, _)| *id);
        if let Some(id) = oldest { profile.signals.remove(&id); }
    }
    true
}

#[derive(Default)]
struct FeatureStats {
    total: f64,
    count: u32,
    by_daypart: [f64; 4],
    daypart_count: [u32; 4],
}

impl FeatureStats {
    fn add(&mut self, signal: &Signal, now: i64) {
        let strength = signal.strength(now);
        self.total += strength.plays.ln_1p() * 2.2
            + strength.engaged.ln_1p() * 0.6
            - strength.skips.ln_1p() * 2.8
            - if signal.disliked { 5.0 } else { 0.0 };
        self.count += 1;
        for period in 0..4 {
            let local = strength.dayparts[period].ln_1p() * 3.0
                + strength.engaged_dayparts[period].ln_1p() * 0.9
                - strength.skip_dayparts[period].ln_1p() * 3.0;
            if local != 0.0 {
                self.by_daypart[period] += local;
                self.daypart_count[period] += 1;
            }
        }
    }

    fn score(&self, period: usize) -> f64 {
        self.total / (f64::from(self.count) + 2.0) * 2.0
            + self.by_daypart[period] / (f64::from(self.daypart_count[period]) + 1.5) * 2.0
    }
}

#[derive(Default)]
struct TasteModel {
    artists: HashMap<String, FeatureStats>,
    genres: HashMap<String, FeatureStats>,
    audio_global: Vec<f32>,
    audio_by_daypart: [Vec<f32>; 4],
    audio_liked: Vec<(Vec<f32>, f32, [u32; 4])>,
    audio_avoided: Vec<(Vec<f32>, f32)>,
    audio_dimensions: usize,
}

fn normalized(value: &str) -> String { value.trim().to_lowercase() }

fn normalize_vector(vector: &mut Vec<f32>) {
    let length = vector.iter().map(|value| value * value).sum::<f32>().sqrt();
    if length > 0.0001 {
        for value in vector { *value /= length; }
    } else {
        vector.clear();
    }
}

impl TasteModel {
    fn from_profile(profile: &Profile) -> Self {
        Self::from_profile_at(profile, chrono::Utc::now().timestamp())
    }

    fn from_profile_at(profile: &Profile, now: i64) -> Self {
        let mut model = Self::default();
        for signal in profile.signals.values() {
            let Some(track) = signal.track.as_ref() else { continue };
            let artist = normalized(track.artist());
            if !artist.is_empty() { model.artists.entry(artist).or_default().add(signal, now); }
            let genre = normalized(track.genre.as_deref().unwrap_or(""));
            if !genre.is_empty() { model.genres.entry(genre).or_default().add(signal, now); }
            if let Some(embedding) = signal.audio_embedding.as_ref() {
                if model.audio_global.is_empty() {
                    model.audio_global.resize(embedding.len(), 0.0);
                    model.audio_dimensions = embedding.len();
                    for local in &mut model.audio_by_daypart { local.resize(embedding.len(), 0.0); }
                }
                if embedding.len() != model.audio_global.len() { continue; }
                let strength = signal.strength(now);
                let overall = if signal.disliked { -5.0 } else { strength.plays.min(8.0) as f32
                    + strength.engaged.min(8.0) as f32 * 0.35
                    - strength.skips.min(8.0) as f32 * 1.2 };
                let mut exemplar: Vec<f32> = embedding.iter().map(|&value| f32::from(value) / 127.0).collect();
                normalize_vector(&mut exemplar);
                if !exemplar.is_empty() {
                    if overall > 0.0 {
                        model.audio_liked.push((exemplar, overall.min(8.0), signal.dayparts));
                    } else if overall < 0.0 {
                        model.audio_avoided.push((exemplar, (-overall).min(8.0)));
                    }
                }
                for (target, &component) in model.audio_global.iter_mut().zip(embedding) {
                    *target += overall * f32::from(component) / 127.0;
                }
                for period in 0..4 {
                    let local = strength.dayparts[period].min(8.0) as f32 * 1.8
                        + strength.engaged_dayparts[period].min(8.0) as f32 * 0.35
                        - strength.skip_dayparts[period].min(8.0) as f32 * 1.5;
                    for (target, &component) in model.audio_by_daypart[period].iter_mut().zip(embedding) {
                        *target += local * f32::from(component) / 127.0;
                    }
                }
            }
        }
        normalize_vector(&mut model.audio_global);
        for local in &mut model.audio_by_daypart { normalize_vector(local); }
        model.audio_liked.sort_by(|a, b| b.1.total_cmp(&a.1));
        model.audio_liked.truncate(96);
        model.audio_avoided.sort_by(|a, b| b.1.total_cmp(&a.1));
        model.audio_avoided.truncate(48);
        model
    }

    fn score(&self, track: &Track, period: usize) -> f64 {
        let artist = self.artists.get(&normalized(track.artist())).map_or(0.0, |s| s.score(period));
        let genre = self.genres.get(&normalized(track.genre.as_deref().unwrap_or("")))
            .map_or(0.0, |s| s.score(period));
        (artist + genre * 0.7).clamp(-12.0, 12.0)
    }

    fn has_audio_taste(&self) -> bool { !self.audio_liked.is_empty() }

    fn acoustic_score(&self, vector: &[f32], period: usize) -> f64 {
        if vector.len() != self.audio_dimensions || vector.iter().any(|value| !value.is_finite()) { return 0.0; }
        let dot = |centroid: &[f32]| -> f64 { centroid.iter().zip(vector).map(|(a, b)| f64::from(a * b)).sum() };
        let liked = self.audio_liked.iter().map(|(sample, weight, dayparts)| {
            let local = 1.0 + (dayparts[period].min(5) as f64) * 0.12;
            dot(sample) * local * (0.2 + f64::from(*weight).min(8.0) * 0.1)
        }).fold(0.0_f64, f64::max);
        let avoided = self.audio_avoided.iter().map(|(sample, weight)|
            dot(sample) * (0.8 + f64::from(*weight) * 0.025))
            .fold(0.0_f64, f64::max);
        dot(&self.audio_global) * 2.0 + dot(&self.audio_by_daypart[period]) * 1.8
            + liked * 3.0 - avoided * 3.5
    }
}

fn recent_recording(track: &Track, profile: &Profile, now: i64) -> bool {
    let days = i64::from(profile.taste.repeat_days);
    if days == 0 { return false; }
    let identity = track_identity(track);
    profile.signals.values().any(|signal| signal.last_played > 0
        && now.saturating_sub(signal.last_played) < days * 86_400
        && signal.track.as_ref().is_some_and(|old| {
            let previous = track_identity(old);
            old.id == track.id || (previous.performer_keys.iter()
                .any(|key| identity.performer_keys.contains(key)) && same_recording(&previous, &identity))
        }))
}

fn taste_preference_score(track: &Track, profile: &Profile) -> f64 {
    let genre = normalized(track.genre.as_deref().unwrap_or(""));
    let genre_bonus = if profile.taste.genres.iter().any(|preferred| {
        let preferred = normalized(preferred);
        !preferred.is_empty() && genre.contains(&preferred)
    }) { 16.0 } else { 0.0 };
    let familiar = profile.signals.get(&track.id).is_some_and(|s| s.engaged > 0 || s.last_played > 0);
    let discovery = f64::from(profile.taste.discovery);
    genre_bonus + if familiar { (0.5 - discovery) * 24.0 } else { (discovery - 0.5) * 24.0 }
}

fn preference_score(track: &Track, profile: &Profile) -> f64 {
    taste_preference_score(track, profile)
        - if recent_recording(track, profile, chrono::Utc::now().timestamp()) { 150.0 } else { 0.0 }
}

fn seed_score(track: &Track, profile: &Profile, model: &TasteModel, period: usize) -> f64 {
    let own = profile.signals.get(&track.id).map_or(0.0, |s| {
        let strength = s.strength(chrono::Utc::now().timestamp());
        strength.plays.min(8.0) * 1.4 + strength.engaged.min(8.0) * 0.7
            + strength.dayparts[period].min(6.0) * 1.8 - strength.skips.min(5.0) * 2.5
    });
    let last = profile.signals.get(&track.id).map_or(0, |signal| signal.last_played);
    // A recently enjoyed source can discover unheard music; repetition is
    // rejected for the actual queue, not for that source's related tracks.
    own + model.score(track, period) + taste_preference_score(track, profile) - recency_penalty(last, chrono::Utc::now().timestamp())
}

fn recency_penalty(last_played: i64, now: i64) -> f64 {
    if last_played <= 0 { return 0.0; }
    let elapsed = now.saturating_sub(last_played);
    if elapsed < 6 * 3600 { 12.0 } else if elapsed < 2 * 86_400 { 5.0 } else { 0.0 }
}

fn choose_seeds(likes: &[Track], profile: &Profile, model: &TasteModel, variation: u32, period: usize, avoid: &HashSet<u64>, avoid_identities: &[TrackIdentity]) -> Vec<Track> {
    let dislikes = DislikeFilter::from_profile(profile);
    let mut ranked: Vec<_> = likes.iter()
        .filter(|t| !t.is_blocked() && !t.is_snippet() && !avoid.contains(&t.id)
            && !avoid_identities.iter().any(|old| same_recording(old, &enriched_identity(t, profile)))
            && !dislikes.rejects(t))
        .map(|t| (t, seed_score(t, profile, model, period)))
        .collect();
    if ranked.is_empty() {
        // Reuse a familiar seed to explore its related graph after every liked
        // track has appeared. The seed itself is filtered from the next queue.
        ranked = likes.iter().filter(|track| !track.is_blocked() && !track.is_snippet()
            && !dislikes.rejects(track))
            .map(|track| (track, seed_score(track, profile, model, period))).collect();
    }
    ranked.sort_by(|a, b| b.1.total_cmp(&a.1));
    if ranked.is_empty() { return Vec::new(); }
    // Move by four seeds each refill. A tiny score jitter kept returning the
    // same related page, so the station could not grow after the first batch.
    let fresh_taste = ranked.iter().any(|(track, _)| profile.signals.get(&track.id)
        .is_some_and(|signal| recently_enjoyed(signal, chrono::Utc::now().timestamp())));
    let start = (variation as usize).wrapping_mul(4) % ranked.len().min(if fresh_taste { 12 } else { 80 });
    let mut seeds = Vec::new();
    let mut artists = HashSet::new();
    for offset in 0..ranked.len() {
        let (track, _) = ranked[(start + offset) % ranked.len()];
        if artists.insert(track.artist().to_lowercase())
            && !seeds.iter().any(|seed| same_recording(&track_identity(seed), &track_identity(track))) {
            seeds.push(track.clone());
        }
        if seeds.len() == 4 { return seeds; }
    }
    for offset in 0..ranked.len() {
        let (track, _) = ranked[(start + offset) % ranked.len()];
        if !seeds.iter().any(|seed| same_recording(&track_identity(seed), &track_identity(track))) {
            seeds.push(track.clone());
        }
        if seeds.len() == 4 { break; }
    }
    seeds
}

fn engaged_discoveries(profile: &Profile, likes: &HashSet<u64>) -> Vec<Track> {
    let now = chrono::Utc::now().timestamp();
    let mut candidates: Vec<_> = profile.signals.iter()
        .filter(|(id, signal)| {
            let strength = signal.strength(now);
            !likes.contains(id) && !signal.disliked && (strength.plays > strength.skips
                || strength.engaged >= 0.7 && strength.engaged > strength.skips * 2.0)
        })
        .filter_map(|(_, signal)| signal.track.as_ref()
            .filter(|track| !track.is_blocked() && !track.is_snippet())
            .map(|track| (track.clone(), signal)))
        .collect();
    candidates.sort_by(|(_, a), (_, b)| {
        let score = |signal: &Signal| {
            let strength = signal.strength(now);
            strength.plays.min(8.0) * 3.0 + strength.engaged.min(8.0)
                - strength.skips.min(8.0) * 4.0
        };
        score(b).total_cmp(&score(a)).then_with(|| a.track.as_ref().map(|t| t.id).cmp(&b.track.as_ref().map(|t| t.id)))
    });
    candidates.into_iter().take(80).map(|(track, _)| track).collect()
}

fn recently_enjoyed(signal: &Signal, now: i64) -> bool {
    if signal.disliked || signal.last_played <= 0 || now.saturating_sub(signal.last_played) > RECENT_DAYS * 86_400 { return false; }
    let strength = signal.strength(now);
    strength.plays + strength.engaged * 0.35 > strength.skips * 1.2
}

fn wave_seeds(likes: &[Track], profile: &Profile, model: &TasteModel, variation: u32,
    period: usize, avoid: &HashSet<u64>, avoid_identities: &[TrackIdentity]) -> Vec<Track> {
    let liked = choose_seeds(likes, profile, model, variation, period, avoid, avoid_identities);
    let liked_ids = likes.iter().map(|track| track.id).collect();
    let mut discoveries = engaged_discoveries(profile, &liked_ids);
    let now = chrono::Utc::now().timestamp();
    let fresh: Vec<_> = discoveries.iter().filter(|track| profile.signals.get(&track.id)
        .is_some_and(|signal| recently_enjoyed(signal, now))).cloned().collect();
    let fresh_taste = !fresh.is_empty();
    if fresh_taste { discoveries = fresh; }
    let discovered = choose_seeds(&discoveries, profile, model, variation.wrapping_add(1),
        period, avoid, avoid_identities);
    let mut seeds = Vec::<Track>::new();
    let mut append = |track: &Track, require_new_artist: bool| {
        let identity = track_identity(track);
        if seeds.iter().any(|old| old.id == track.id || same_recording(&track_identity(old), &identity)) { return; }
        if require_new_artist && seeds.iter().any(|old| track_identity(old).performer_keys.iter()
            .any(|key| identity.performer_keys.contains(key))) { return; }
        seeds.push(track.clone());
    };
    if fresh_taste {
        for track in discovered.iter().take(3) { append(track, true); }
        for track in liked.iter().take(1) { append(track, true); }
    } else {
        for track in liked.iter().take(2) { append(track, true); }
        for track in discovered.iter().take(2) { append(track, true); }
    }
    for track in discovered.iter().chain(liked.iter()) {
        append(track, false);
    }
    seeds.truncate(4);
    seeds
}

fn acoustic_seed_candidates(profile: &Profile, model: &TasteModel, existing: &[Track], period: usize, variation: u32) -> Vec<Track> {
    if !model.has_audio_taste() { return Vec::new(); }
    let now = chrono::Utc::now().timestamp();
    let dislikes = DislikeFilter::from_profile(profile);
    let mut candidates: Vec<_> = profile.signals.values().filter_map(|signal| {
        let track = signal.track.as_ref()?;
        let embedding = signal.audio_embedding.as_ref()?;
        let strength = signal.strength(now);
        if track.is_blocked() || track.is_snippet() || dislikes.rejects(track)
            || strength.plays + strength.engaged * 0.35 <= strength.skips * 1.2
            || existing.iter().any(|seed| same_recording(&track_identity(seed), &track_identity(track))) { return None; }
        let mut vector: Vec<_> = embedding.iter().map(|&value| f32::from(value) / 127.0).collect();
        normalize_vector(&mut vector);
        let similarity = model.acoustic_score(&vector, period);
        (similarity > 1.0).then_some((track, similarity))
    }).collect();
    candidates.sort_by(|(a, left), (b, right)| right.total_cmp(left).then(a.id.cmp(&b.id)));
    let mut result = Vec::new();
    let start = variation as usize % candidates.len().min(8).max(1);
    for offset in 0..candidates.len() {
        let track = candidates[(start + offset) % candidates.len()].0;
        let identity = track_identity(track);
        if existing.iter().chain(result.iter()).any(|seed| {
            let previous = track_identity(seed);
            same_recording(&previous, &identity) || previous.performer_keys.iter().any(|key| identity.performer_keys.contains(key))
        }) { continue; }
        result.push(track.clone());
        if result.len() == 2 { break; }
    }
    result
}

fn balanced_candidates(pages: &[Vec<Track>]) -> Vec<&Track> {
    let mut result = Vec::new();
    let mut seen = HashSet::new();
    for index in 0..pages.iter().map(Vec::len).max().unwrap_or(0) {
        for page in pages {
            if let Some(track) = page.get(index) && seen.insert(track.id) { result.push(track); }
        }
    }
    result
}

fn candidate_acoustic_score(track: &Track, profile: &Profile, model: &TasteModel, text_vectors: &HashMap<u64, Vec<f32>>, period: usize) -> f64 {
    if let Some(embedding) = profile.signals.get(&track.id).and_then(|signal| signal.audio_embedding.as_ref()) {
        let mut vector: Vec<_> = embedding.iter().map(|&value| f32::from(value) / 127.0).collect();
        normalize_vector(&mut vector);
        if vector.len() == model.audio_dimensions { return model.acoustic_score(&vector, period); }
    }
    // Metadata is only an estimate of sound; a real audio embedding wins.
    text_vectors.get(&track.id).map_or(0.0, |vector| model.acoustic_score(vector, period) * 0.35)
}

async fn related(client: Arc<api::ApiClient>, seed_id: u64) -> Vec<Track> {
    let mut pager = api::endpoints::related_tracks(&client, seed_id).await;
    match tokio::time::timeout(Duration::from_secs(9), pager.next_page()).await {
        Ok(Ok(tracks)) => tracks,
        result => { log::warn!("My Wave seed {seed_id} failed: {result:?}"); Vec::new() }
    }
}

pub fn first_seed(engine: &Engine, liked_tracks: &[Track], variation: u32) -> Option<Track> {
    let mut profile = engine.snapshot();
    let likes: Vec<_> = liked_tracks.iter().take(MAX_LIKES).cloned().collect();
    if likes.is_empty() { return None; }
    for track in &likes {
        let signal = profile.signals.entry(track.id).or_default();
        signal.track = Some(track.clone());
        signal.plays = signal.plays.max(1);
    }
    let model = TasteModel::from_profile(&profile);
    let period = current_daypart();
    let liked_ids: HashSet<_> = likes.iter().map(|track| track.id).collect();
    let discoveries = engaged_discoveries(&profile, &liked_ids);
    let mut starts = engine.starts.lock();
    let dislikes = DislikeFilter::from_profile(&profile);
    let mut candidates = Vec::<(Track, f64)>::new();
    let mut ids = HashSet::new();
    let bonuses = if profile.mode == crate::config::WaveMode::Familiar { [0.0, 10.0, 30.0] } else { [24.0, 12.0, 0.0] };
    for (source, bonus) in [(&starts.recommendations, bonuses[0]), (&discoveries, bonuses[1]), (&likes, bonuses[2])] {
        for track in source {
            if !track.is_blocked() && !track.is_snippet()
                && !dislikes.rejects(track)
                && ids.insert(track.id) {
                candidates.push((track.clone(), bonus));
            }
        }
    }
    if profile.mode == crate::config::WaveMode::Discover {
        candidates.retain(|(track, _)| !liked_ids.contains(&track.id) && profile.signals.get(&track.id).is_none_or(|signal| signal.last_played == 0));
    }
    // Rotate the performer before filtering recently heard recordings. Otherwise
    // fresh songs from one artist can remove every alternative from the pool.
    if let Some(previous) = starts.recent.last() {
        let different = |track: &Track| !track_identity(track).performer_keys.iter()
            .any(|key| previous.performer_keys.contains(key));
        if candidates.iter().any(|(track, _)| different(track)) {
            candidates.retain(|(track, _)| different(track));
        }
    }
    // Prefer an opening recording that has not opened any recent station,
    // including after restarting. A tiny library still falls back to its songs.
    if candidates.iter().any(|(track, _)| !starts.recent.iter().any(|previous|
        previous.id == track.id || same_recording(previous, &track_identity(track)))) {
        candidates.retain(|(track, _)| !starts.recent.iter().any(|previous|
            previous.id == track.id || same_recording(previous, &track_identity(track))));
    }
    if profile.mode == crate::config::WaveMode::NoRepeats || candidates.iter().any(|(track, _)| !recent_recording(track, &profile, chrono::Utc::now().timestamp())) {
        candidates.retain(|(track, _)| !recent_recording(track, &profile, chrono::Utc::now().timestamp()));
    }
    if profile.mode == crate::config::WaveMode::Mood {
        let permitted: HashSet<_> = crate::vibe::rank(&crate::vibe::profile(profile.mood.query()), candidates.iter().map(|(track, _)| track.clone())).into_iter().map(|track| track.id).collect();
        candidates.retain(|(track, _)| permitted.contains(&track.id));
    }
    let selected = candidates.into_iter().max_by(|(left, left_bonus), (right, right_bonus)| {
        let score = |track: &Track, bonus: f64| {
            let identity = track_identity(track);
            let artist_uses = starts.recent.iter().filter(|previous| identity.performer_keys.iter()
                .any(|key| previous.performer_keys.contains(key))).count();
            let track_uses = starts.recent.iter().filter(|previous| previous.id == track.id).count();
            let variation = (track.id ^ u64::from(variation).wrapping_mul(0x9E37_79B9)) % 997;
            bonus + seed_score(track, &profile, &model, period)
                - artist_uses as f64 * 100.0 - track_uses as f64 * 50.0
                + variation as f64 / 997.0
        };
        score(left, *left_bonus).total_cmp(&score(right, *right_bonus))
    }).map(|(track, _)| track)?;
    starts.recent.push(track_identity(&selected));
    if starts.recent.len() > 16 { starts.recent.remove(0); }
    let mut inner = engine.inner.lock();
    inner.profile.recent_starts.push(selected.clone());
    if inner.profile.recent_starts.len() > 16 { inner.profile.recent_starts.remove(0); }
    inner.profile.start_counter = inner.profile.start_counter.wrapping_add(1);
    engine.save(&inner.profile);
    Some(selected)
}

fn remember_recommendations(engine: &Engine, tracks: &[Track], liked: &HashSet<u64>) {
    let recommendations: Vec<_> = tracks.iter().filter(|track| !liked.contains(&track.id))
        .take(80).cloned().collect();
    if !recommendations.is_empty() {
        engine.starts.lock().recommendations = recommendations.clone();
        let mut inner = engine.inner.lock();
        inner.profile.recommendations = recommendations;
        engine.save(&inner.profile);
    }
}

fn assemble(seeds: &[Track], related: Vec<Vec<Track>>, likes: &HashSet<u64>, known: &[TrackIdentity], avoid: &HashSet<u64>, profile: &Profile, model: &TasteModel, text_vectors: &HashMap<u64, Vec<f32>>, period: usize, session_artists: &[TrackIdentity]) -> Vec<Track> {
    let dislikes = DislikeFilter::from_profile(profile);
    let mut seen = likes.clone();
    seen.extend(avoid.iter().copied());
    if seeds.is_empty() { return Vec::new(); }
    let mut result = Vec::new();
    let mut pool = Vec::<(Track, f64)>::new();
    let mut artist_exposure = HashMap::<String, usize>::new();
    for previous in session_artists {
        for key in &previous.performer_keys {
            *artist_exposure.entry(key.clone()).or_default() += 1;
        }
    }
    for (seed, candidates) in seeds.iter().zip(related) {
        let source_score = seed_score(seed, profile, model, period);
        for (index, candidate) in candidates.into_iter().enumerate() {
            let identity = enriched_identity(&candidate, profile);
            if (candidate.is_blocked() || candidate.is_snippet()) || !seen.insert(candidate.id)
                || known.iter().any(|previous| same_recording(previous, &identity))
                || dislikes.rejects(&candidate)
                || (profile.mode == crate::config::WaveMode::Discover && profile.signals.get(&candidate.id).is_some_and(|signal| signal.last_played > 0)) { continue; }
            let score = 8.0 + preference_score(&candidate, profile) + source_score * 0.35
                + model.score(&candidate, period) - index as f64 * 0.04
                + candidate_acoustic_score(&candidate, profile, model, text_vectors, period)
                - profile.signals.get(&candidate.id).map_or(0.0, |s| {
                    s.strength(chrono::Utc::now().timestamp()).skips * 3.0 + recency_penalty(s.last_played, chrono::Utc::now().timestamp())
                })
                - profile.recent_starts.iter().rev().take(8)
                    .filter(|previous| same_recording(&track_identity(previous), &identity)).count() as f64 * 12.0;
            pool.push((candidate, score));
        }
    }
    if profile.mode == crate::config::WaveMode::NoRepeats || pool.iter().any(|(track, _)| !recent_recording(track, profile, chrono::Utc::now().timestamp())) {
        pool.retain(|(track, _)| !recent_recording(track, profile, chrono::Utc::now().timestamp()));
    }
    while result.len() < MAX_WAVE_TRACKS && !pool.is_empty() {
        let recent: Vec<_> = result.iter().rev().take(5).map(track_identity).collect();
        let adjusted = |t: &Track, score: f64| {
            let identity = track_identity(t);
            let exposure = identity.performer_keys.iter()
                .filter_map(|key| artist_exposure.get(key).copied()).max().unwrap_or(0);
            let recently_played = recent.iter().any(|previous| identity.performer_keys.iter()
                .any(|key| previous.performer_keys.contains(key)));
            let recent_penalty = if recently_played { 12.0 } else { 0.0 };
            // Historical exposure stops one related page dominating for hours.
            // A penalty, rather than a hard quota, still permits a niche library
            // where there genuinely are no other artists to play.
            score - (recent_penalty + (exposure as f64 * 1.4).min(24.0)) * (0.25 + f64::from(profile.taste.diversity) * 1.5)
        };
        let previous = result.last().map(track_identity).or_else(|| session_artists.last().cloned());
        let different_artist = |track: &Track| previous.as_ref().is_none_or(|previous|
            !track_identity(track).performer_keys.iter().any(|key| previous.performer_keys.contains(key)));
        let can_rotate = pool.iter().any(|(track, _)| different_artist(track));
        let best = pool.iter().enumerate().filter(|(_, (track, _))| !can_rotate || different_artist(track)).max_by(|(_, (a, sa)), (_, (b, sb))|
            adjusted(a, *sa).total_cmp(&adjusted(b, *sb))).map(|(index, _)| index).unwrap();
        let chosen = pool.swap_remove(best).0;
        let identity = enriched_identity(&chosen, profile);
        for key in &identity.performer_keys {
            *artist_exposure.entry(key.clone()).or_default() += 1;
        }
        pool.retain(|(candidate, _)| !same_recording(&identity, &enriched_identity(candidate, profile)));
        result.push(chosen);
    }
    result
}

fn blend_familiar(mut tracks: Vec<Track>, likes: &[Track], profile: &Profile, avoid: &HashSet<u64>, avoid_identities: &[TrackIdentity]) -> Vec<Track> {
    if profile.mode == crate::config::WaveMode::Discover { return tracks; }
    let dislikes = DislikeFilter::from_profile(profile);
    let mut familiar: Vec<_> = likes.iter().filter(|track| !avoid.contains(&track.id)
        && !track.is_blocked() && !track.is_snippet() && !dislikes.rejects(track)
        && !recent_recording(track, profile, chrono::Utc::now().timestamp())
        && (profile.mode != crate::config::WaveMode::Mood || !crate::vibe::rank(&crate::vibe::profile(profile.mood.query()), [(*track).clone()]).is_empty())
        && !avoid_identities.iter().any(|old| same_recording(old, &track_identity(track)))
        && !tracks.iter().any(|existing| same_recording(&track_identity(existing), &track_identity(track))))
        .cloned().collect();
    familiar.sort_by(|a, b| preference_score(b, profile).total_cmp(&preference_score(a, profile)));
    let weight = if profile.mode == crate::config::WaveMode::Familiar { 3.0 } else { 0.5 };
    let count = ((tracks.len() as f32 * (1.0 - profile.taste.discovery) * weight).round() as usize).min(familiar.len());
    familiar.truncate(count);
    // Evenly spread familiar songs instead of placing them in one block.
    for (offset, track) in familiar.into_iter().enumerate() {
        let position = ((offset + 1) * tracks.len() / (count + 1)).min(tracks.len());
        tracks.insert(position, track);
    }
    tracks.truncate(MAX_WAVE_TRACKS);
    tracks
}

/// Instant local wave menu used as an immediate queue/list while slower
/// network replenishment runs in the background. It never performs I/O.
pub fn quick_wave(engine: &Engine, liked_tracks: &[Track], variation: u32) -> Vec<Track> {
    let likes: Vec<_> = liked_tracks.iter().take(MAX_LIKES).cloned().collect();
    if likes.is_empty() { return Vec::new(); }
    let mut profile = engine.snapshot();
    for track in &likes {
        let signal = profile.signals.entry(track.id).or_default();
        signal.track = Some(track.clone());
        signal.plays = signal.plays.max(1);
    }
    let mode = profile.mode;
    let now = chrono::Utc::now().timestamp();
    let liked_ids: HashSet<_> = likes.iter().map(|track| track.id).collect();
    let discoveries = engaged_discoveries(&profile, &liked_ids);
    let starts = engine.starts.lock();
    let dislikes = DislikeFilter::from_profile(&profile);
    let recommendations = starts.recommendations.clone();
    drop(starts);
    let mood_profile = (mode == crate::config::WaveMode::Mood)
        .then(|| crate::vibe::profile(profile.mood.query()));
    let sources: [(&Vec<Track>, f64); 3] = [
        (&recommendations, if mode == crate::config::WaveMode::Familiar { 0.0 } else { 24.0 }),
        (&discoveries, 12.0),
        (&likes, if mode == crate::config::WaveMode::Familiar { 30.0 } else { 0.0 }),
    ];
    let mut candidates: Vec<(Track, f64)> = Vec::new();
    for (source, bonus) in sources {
        for track in source {
            if track.is_blocked() || track.is_snippet() || dislikes.rejects(track) { continue; }
            if mode == crate::config::WaveMode::Discover
                && (liked_ids.contains(&track.id)
                    || profile.signals.get(&track.id).is_some_and(|signal| signal.last_played > 0)) {
                continue;
            }
            if mode == crate::config::WaveMode::NoRepeats
                && recent_recording(track, &profile, now) {
                continue;
            }
            if let Some(mood) = &mood_profile {
                if crate::vibe::rank(mood, [track.clone()]).is_empty() { continue; }
            }
            let identity = track_identity(track);
            if candidates.iter().any(|(existing, _)| existing.id == track.id
                || same_recording(&track_identity(existing), &identity)) {
                continue;
            }
            let jitter = ((track.id ^ u64::from(variation).wrapping_mul(0x9E37_79B9)) % 997) as f64 / 997.0 * 6.0;
            candidates.push((track.clone(), bonus + preference_score(track, &profile) + jitter));
        }
    }
    candidates.sort_by(|left, right| right.1.total_cmp(&left.1));
    candidates.into_iter().map(|(track, _)| track).take(MAX_WAVE_TRACKS).collect()
}

pub async fn generate(client: Arc<api::ApiClient>, engine: &Engine, liked_tracks: Vec<Track>, variation: u32, avoid: &HashSet<u64>, avoid_identities: &[TrackIdentity]) -> Result<Vec<Track>, String> {
    let likes: Vec<_> = liked_tracks.into_iter().take(MAX_LIKES).collect();
    if likes.is_empty() { return Err("Like a few tracks to start My Wave".into()); }
    let mut profile = engine.snapshot();
    // A SoundCloud like is positive feedback even before the track was played here.
    // This prior exists only for ranking; it does not fabricate listening history on disk.
    for track in &likes {
        let signal = profile.signals.entry(track.id).or_default();
        signal.track = Some(track.clone());
        signal.plays = signal.plays.max(1);
    }
    let period = current_daypart();
    let model = TasteModel::from_profile(&profile);
    let mut seeds = wave_seeds(&likes, &profile, &model, variation, period, avoid, avoid_identities);
    if seeds.is_empty() { return Err("No new playable tracks are available for My Wave".into()); }
    seeds.extend(acoustic_seed_candidates(&profile, &model, &seeds, period, variation));
    let mut searches = tokio::task::JoinSet::new();
    for (index, seed) in seeds.iter().enumerate() {
        let client = client.clone();
        let id = seed.id;
        searches.spawn(async move { (index, related(client, id).await) });
    }
    if profile.mode == crate::config::WaveMode::Mood {
        let client = client.clone();
        let mood = profile.mood;
        let index = seeds.len();
        searches.spawn(async move {
            let mut pager = api::endpoints::search_tracks(&client, mood.query()).await;
            let tracks = tokio::time::timeout(Duration::from_secs(9), pager.next_page()).await.ok().and_then(Result::ok).unwrap_or_default();
            (index, tracks)
        });
    }
    let mut related = vec![Vec::new(); seeds.len() + usize::from(profile.mode == crate::config::WaveMode::Mood)];
    while let Some(result) = searches.join_next().await {
        match result {
            Ok((index, tracks)) => related[index] = tracks,
            Err(error) => log::warn!("My Wave related search failed: {error}"),
        }
    }
    if profile.mode == crate::config::WaveMode::Mood {
        let extra = related.pop().unwrap_or_default();
        related[0].extend(extra);
        let mood = crate::vibe::profile(profile.mood.query());
        for page in &mut related { *page = crate::vibe::rank(&mood, std::mem::take(page)); }
    }
    let mut text_vectors = HashMap::new();
    if model.has_audio_taste() && crate::clap::available() {
        let mut candidate_ids = Vec::new();
        let mut prompts = Vec::new();
        let mut unique = HashSet::new();
        {
            let mut cache = engine.text_cache.lock();
            let dislikes = DislikeFilter::from_profile(&profile);
            for track in balanced_candidates(&related) {
                if track.is_blocked() || track.is_snippet() || dislikes.rejects(track) { continue; }
                if !unique.insert(track.id) { continue; }
                if let Some(vector) = cache.vectors.get(&track.id) {
                    text_vectors.insert(track.id, vector.clone());
                } else if prompts.len() < 48 && cache.pending.len() < 96 && cache.pending.insert(track.id) {
                    candidate_ids.push(track.id);
                    let tags: String = track.tag_list.as_deref().unwrap_or("").chars().take(180).collect();
                    prompts.push(format!("Music in the {} genre. Style tags: {}. Track: {} by {}.",
                        track.genre.as_deref().unwrap_or("unknown"), tags, track.title, track.artist()));
                }
            }
        }
        if !prompts.is_empty() {
            let cache = engine.text_cache.clone();
            let inference = tokio::task::spawn_blocking(move || {
                let result = crate::clap::embed_texts(&prompts);
                let mut cache = cache.lock();
                for id in &candidate_ids { cache.pending.remove(id); }
                match result {
                    Ok(vectors) if vectors.len() == candidate_ids.len() => {
                        for (id, vector) in candidate_ids.into_iter().zip(vectors) {
                            cache.vectors.insert(id, vector);
                        }
                        while cache.vectors.len() > 1024 {
                            if let Some(old) = cache.vectors.keys().next().copied() { cache.vectors.remove(&old); }
                        }
                    }
                    Ok(_) => log::warn!("CLAP text inference returned an unexpected vector count"),
                    Err(error) => log::warn!("CLAP text inference failed: {error}"),
                }
            });
            let _ = tokio::time::timeout(Duration::from_millis(700), inference).await;
            let cache = engine.text_cache.lock();
            for track in related.iter().flatten() {
                if let Some(vector) = cache.vectors.get(&track.id) {
                    text_vectors.insert(track.id, vector.clone());
                }
            }
        }
    }
    let ids = likes.iter().map(|t| t.id).collect();
    let mut known: Vec<_> = likes.iter().map(|track| enriched_identity(track, &profile)).collect();
    known.extend(avoid_identities.iter().cloned().map(|mut identity| {
        identity.audio_embedding = profile.signals.get(&identity.id)
            .and_then(|signal| signal.audio_embedding.clone());
        identity
    }));
    let mut tracks = assemble(&seeds, related, &ids, &known, avoid, &profile, &model, &text_vectors, period, avoid_identities);
    if tracks.len() < 4 {
        let dislikes = DislikeFilter::from_profile(&profile);
        let mut seen: HashSet<_> = tracks.iter().map(|track| track.id).collect();
        let liked_ids: HashSet<_> = likes.iter().map(|track| track.id).collect();
        let mut fallback: Vec<_> = engaged_discoveries(&profile, &liked_ids).into_iter().chain(likes.iter().cloned()).collect();
        fallback.sort_by(|a, b| preference_score(b, &profile).total_cmp(&preference_score(a, &profile)));
        for track in &fallback {
            if tracks.len() >= 4 { break; }
            if !avoid.contains(&track.id) && !track.is_blocked() && !track.is_snippet()
                && !tracks.iter().any(|existing| same_recording(
                    &enriched_identity(existing, &profile), &enriched_identity(track, &profile)))
                && !dislikes.rejects(track) && seen.insert(track.id)
                && (profile.mode != crate::config::WaveMode::Discover || (!liked_ids.contains(&track.id) && profile.signals.get(&track.id).is_none_or(|signal| signal.last_played == 0)))
                && (profile.mode != crate::config::WaveMode::NoRepeats || !recent_recording(track, &profile, chrono::Utc::now().timestamp()))
                && (profile.mode != crate::config::WaveMode::Mood || !crate::vibe::rank(&crate::vibe::profile(profile.mood.query()), [track.clone()]).is_empty()) {
                tracks.push(track.clone());
            }
        }
    }
    tracks = blend_familiar(tracks, &likes, &profile, avoid, avoid_identities);
    remember_recommendations(engine, &tracks, &ids);
    Ok(tracks)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_disliked_sound_is_negative_even_after_many_previous_listens() {
        let tracks = crate::demo::demo_tracks();
        let now = chrono::Utc::now().timestamp();
        let mut profile = Profile::default();
        profile.signals.insert(tracks[0].id, Signal { track: Some(tracks[0].clone()), plays: 1, last_played: now,
            audio_embedding: Some(vec![127, 0]), ..Default::default() });
        profile.signals.insert(tracks[1].id, Signal { track: Some(tracks[1].clone()), plays: 80, disliked: true, last_played: now,
            audio_embedding: Some(vec![0, 127]), ..Default::default() });
        let model = TasteModel::from_profile_at(&profile, now);
        assert!(model.acoustic_score(&[1.0, 0.0], 1) > model.acoustic_score(&[0.0, 1.0], 1));
        assert!(model.acoustic_score(&[0.0, 1.0], 1) < 0.0);
    }

    #[test]
    fn daily_feedback_fades_over_weeks_and_keeps_only_twenty_eight_days() {
        let now = 1_800_000_000;
        let mut signal = Signal::default();
        signal.record(FeedbackEvent::Play, 1, now);
        let fresh = signal.strength(now).plays;
        assert!(fresh > signal.strength(now + 7 * 86_400).plays);
        assert!(signal.strength(now + 7 * 86_400).plays > signal.strength(now + 29 * 86_400).plays);
        for day in 1..=60 { signal.record(FeedbackEvent::Play, 1, now + day * 86_400); }
        assert_eq!(signal.recent.len(), RECENT_DAYS as usize);
        assert_eq!(signal.plays, 61);
        assert!(signal.strength(now + 120 * 86_400).plays > 0.0);
    }

    #[test]
    fn one_new_listen_does_not_rejuvenate_eighty_historical_plays() {
        let now = 1_800_000_000;
        let mut legacy: Signal = serde_json::from_value(serde_json::json!({"plays": 80, "last_played": now - 180 * 86_400})).unwrap();
        legacy.record(FeedbackEvent::Play, 1, now);
        let mut fresh = Signal::default();
        for _ in 0..4 { fresh.record(FeedbackEvent::Play, 1, now); }
        assert_eq!(legacy.plays, 81);
        assert_eq!(legacy.recent[0].plays, 1);
        assert!(fresh.strength(now).plays > legacy.strength(now).plays);
    }

    #[test]
    fn recent_skips_override_old_positive_counters_but_never_expire_a_dislike() {
        let now = chrono::Utc::now().timestamp();
        let mut signal = Signal { plays: 80, last_played: now - 180 * 86_400, ..Default::default() };
        for _ in 0..4 { signal.record(FeedbackEvent::Skip, 1, now); }
        assert!(!recently_enjoyed(&signal, now));
        let track = crate::demo::demo_tracks().remove(0);
        signal.track = Some(track.clone());
        signal.disliked = true;
        let mut profile = Profile::default();
        profile.signals.insert(track.id, signal);
        assert!(DislikeFilter::from_profile(&profile).rejects(&track));
        assert!(!recently_enjoyed(&profile.signals[&track.id], now + 365 * 86_400));
    }

    #[test]
    fn daily_listening_and_audio_taste_survive_a_restart() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("wave.json");
        let engine = Engine::new(path.clone());
        let track = crate::demo::demo_tracks().remove(0);
        engine.observe(Some(&track), 0, 120_000, true, false);
        for second in 1..=90 { engine.observe(Some(&track), second * 1_000, 120_000, true, false); }
        engine.observe(None, 0, 0, false, false);
        engine.finish_audio_analysis(&track, Ok((0..256).map(|index| if index == 0 { 1.0 } else { 0.0 }).collect()));
        let restarted = Engine::new(path);
        let profile = restarted.snapshot();
        let signal = &profile.signals[&track.id];
        assert_eq!(signal.recent[0].plays, 1);
        assert_eq!(signal.recent[0].engaged, 1);
        assert_eq!(signal.recent[0].skips, 0);
        assert!(TasteModel::from_profile(&profile).has_audio_taste());
    }

    #[test]
    fn sound_matching_expands_sources_to_other_artists_without_using_rejected_tracks() {
        let tracks = crate::demo::demo_tracks();
        let now = chrono::Utc::now().timestamp();
        let seed = Track { metadata_artist: Some("Anchor".into()), ..tracks[0].clone() };
        let neighbor = Track { metadata_artist: Some("Other artist".into()), genre: Some("Other genre".into()), ..tracks[1].clone() };
        let rejected = Track { metadata_artist: Some("Rejected".into()), ..tracks[2].clone() };
        let mut profile = Profile::default();
        profile.signals.insert(seed.id, Signal { track: Some(seed.clone()), plays: 4, last_played: now, audio_embedding: Some(vec![127, 0]), ..Default::default() });
        profile.signals.insert(neighbor.id, Signal { track: Some(neighbor.clone()), plays: 1, audio_embedding: Some(vec![127, 0]), ..Default::default() });
        profile.signals.insert(rejected.id, Signal { track: Some(rejected.clone()), disliked: true, plays: 4, ..Default::default() });
        let model = TasteModel::from_profile(&profile);
        let sources = acoustic_seed_candidates(&profile, &model, &[seed], 1, 0);
        assert_eq!(sources.iter().map(|track| track.id).collect::<Vec<_>>(), vec![neighbor.id]);
        assert!(acoustic_seed_candidates(&profile, &TasteModel::default(), &[], 1, 0).is_empty());
    }

    #[test]
    fn actual_audio_overrides_metadata_estimates_and_embedding_magnitude() {
        let tracks = crate::demo::demo_tracks();
        let mut profile = Profile::default();
        for (track, amplitude) in [(&tracks[0], 127), (&tracks[1], 1)] {
            profile.signals.insert(track.id, Signal { track: Some(track.clone()), plays: 4,
                audio_embedding: Some(vec![amplitude, 0]), ..Default::default() });
        }
        let model = TasteModel::from_profile(&profile);
        let text = HashMap::from([(tracks[0].id, vec![0.0, 1.0])]);
        let strong = candidate_acoustic_score(&tracks[0], &profile, &model, &text, 1);
        let weak = candidate_acoustic_score(&tracks[1], &profile, &model, &text, 1);
        assert!((strong - weak).abs() < 0.0001);
        assert!((strong - model.acoustic_score(&[1.0, 0.0], 1)).abs() < 0.0001);
    }

    #[test]
    fn candidate_analysis_covers_all_sources_instead_of_only_the_first_page() {
        let tracks = crate::demo::demo_tracks();
        let pages = vec![tracks[..5].to_vec(), vec![], tracks[5..8].to_vec(), vec![tracks[0].clone(), tracks[8].clone()]];
        let analyzed: Vec<_> = balanced_candidates(&pages).into_iter().take(4).map(|track| track.id).collect();
        assert_eq!(analyzed, [tracks[0].id, tracks[5].id, tracks[1].id, tracks[6].id]);
        let all: Vec<_> = balanced_candidates(&pages).into_iter().map(|track| track.id).collect();
        assert_eq!(all.len(), all.iter().collect::<HashSet<_>>().len());
    }

    #[test]
    fn fresh_listening_outweighs_larger_preferences_from_months_ago() {
        let tracks = crate::demo::demo_tracks();
        let old = Track { metadata_artist: Some("Old favorite".into()), genre: Some("Old genre".into()), ..tracks[0].clone() };
        let fresh = Track { metadata_artist: Some("New favorite".into()), genre: Some("New genre".into()), ..tracks[1].clone() };
        let now = chrono::Utc::now().timestamp();
        let mut profile = Profile::default();
        profile.signals.insert(old.id, Signal { track: Some(old.clone()), plays: 80, last_played: now - 180 * 86_400, ..Default::default() });
        profile.signals.insert(fresh.id, Signal { track: Some(fresh.clone()), plays: 4, last_played: now, ..Default::default() });
        let model = TasteModel::from_profile(&profile);
        assert!(model.score(&fresh, 1) > model.score(&old, 1));
    }

    #[test]
    fn acoustic_taste_follows_fresh_sound_instead_of_an_old_larger_counter() {
        let tracks = crate::demo::demo_tracks();
        let now = chrono::Utc::now().timestamp();
        let mut profile = Profile::default();
        profile.signals.insert(tracks[0].id, Signal { track: Some(tracks[0].clone()), plays: 80,
            last_played: now - 180 * 86_400, audio_embedding: Some(vec![127, 0]), ..Default::default() });
        profile.signals.insert(tracks[1].id, Signal { track: Some(tracks[1].clone()), plays: 4,
            last_played: now, audio_embedding: Some(vec![0, 127]), ..Default::default() });
        let model = TasteModel::from_profile(&profile);
        assert!(model.acoustic_score(&[0.0, 1.0], 1) > model.acoustic_score(&[1.0, 0.0], 1));
    }

    #[test]
    fn recent_discoveries_supply_three_seeds_instead_of_always_splitting_with_likes() {
        let tracks = crate::demo::demo_tracks();
        let now = chrono::Utc::now().timestamp();
        let mut profile = Profile::default();
        let likes: Vec<_> = tracks[..2].iter().enumerate().map(|(i, track)| Track {
            metadata_artist: Some(format!("Liked {i}")), ..track.clone()
        }).collect();
        let recent: Vec<_> = tracks[2..5].iter().enumerate().map(|(i, track)| Track {
            metadata_artist: Some(format!("Recent {i}")), ..track.clone()
        }).collect();
        for track in &recent {
            profile.signals.insert(track.id, Signal { track: Some(track.clone()), plays: 3, last_played: now, ..Default::default() });
        }
        let seeds = wave_seeds(&likes, &profile, &TasteModel::from_profile(&profile), 0, 1, &HashSet::new(), &[]);
        assert_eq!(seeds.iter().filter(|seed| recent.iter().any(|track| track.id == seed.id)).count(), 3);
    }

    #[test]
    fn recent_recordings_include_reuploads_but_not_other_artists() {
        let mut original = crate::demo::demo_tracks().remove(0);
        original.metadata_artist = Some("Artist A".into());
        let now = chrono::Utc::now().timestamp();
        let mut profile = Profile::default();
        profile.signals.insert(original.id, Signal { track: Some(original.clone()), last_played: now - 86_400, ..Default::default() });
        let mut reupload = original.clone();
        reupload.id += 100;
        assert!(recent_recording(&reupload, &profile, now));
        reupload.metadata_artist = Some("Artist B".into());
        assert!(!recent_recording(&reupload, &profile, now));
        profile.taste.repeat_days = 0;
        assert!(!recent_recording(&original, &profile, now));
    }

    #[test]
    fn preferred_genres_and_discovery_change_ranking() {
        let mut track = crate::demo::demo_tracks().remove(0);
        track.genre = Some("Ambient".into());
        let mut profile = Profile::default();
        let initial = preference_score(&track, &profile);
        profile.taste.genres = vec!["Ambient".into()];
        assert!(preference_score(&track, &profile) > initial);
        profile.taste.discovery = 1.0;
        assert!(preference_score(&track, &profile) > initial + 16.0);
    }

    #[test]
    fn dayparts_cover_local_day() {
        assert_eq!([daypart(0), daypart(6), daypart(12), daypart(19), daypart(23)], [3, 0, 1, 2, 3]);
    }

    #[test]
    fn skip_listen_and_seek_are_distinct() {
        let track = crate::demo::demo_tracks().remove(0);
        let mut profile = Profile::default();
        let seen = |heard_ms, position_ms| Observation { track: track.clone(), position_ms, duration_ms: 120_000, heard_ms, daypart: 1, engagement_recorded: false };
        assert!(finish(&mut profile, seen(8_000, 8_000)));
        assert_eq!(profile.signals[&track.id].skips, 1);
        assert!(finish(&mut profile, seen(90_000, 90_000)));
        assert_eq!(profile.signals[&track.id].plays, 1);
        assert_eq!(profile.signals[&track.id].dayparts[1], 1);
        assert!(!finish(&mut profile, seen(0, 100_000)));
        assert!(finish(&mut profile, seen(31_000, 31_000)));
        assert_eq!(profile.signals[&track.id].plays, 1);
        assert_eq!(profile.signals[&track.id].skips, 2);
    }

    #[test]
    fn dislikes_are_excluded() {
        let demo = crate::demo::demo_tracks();
        let mut profile = Profile::default();
        profile.signals.insert(demo[1].id, Signal { disliked: true, ..Signal::default() });
        let likes = HashSet::from([demo[0].id]);
        let model = TasteModel::from_profile(&profile);
        let tracks = assemble(&demo[..1], vec![vec![demo[1].clone(), demo[2].clone()]], &likes, &[], &HashSet::new(), &profile, &model, &HashMap::new(), 1, &[]);
        assert_eq!(tracks.iter().map(|t| t.id).collect::<Vec<_>>(), vec![demo[2].id]);
    }

    #[test]
    fn disliked_recording_is_excluded_even_when_reuploaded() {
        let demo = crate::demo::demo_tracks();
        let rejected = Track { title: "Artist - Rejected song".into(), duration_ms: Some(180_000), full_duration_ms: None, ..demo[1].clone() };
        let copy = Track { id: 999_001, title: "Artist - Rejected song (Official Audio)".into(), ..rejected.clone() };
        let mut profile = Profile::default();
        profile.signals.insert(rejected.id, Signal { track: Some(rejected), disliked: true, ..Signal::default() });
        let tracks = assemble(&demo[..1], vec![vec![copy, demo[2].clone()]],
            &HashSet::from([demo[0].id]), &[], &HashSet::new(), &profile,
            &TasteModel::default(), &HashMap::new(), 1, &[]);
        assert_eq!(tracks.iter().map(|track| track.id).collect::<Vec<_>>(), vec![demo[2].id]);
    }

    #[test]
    fn disliked_recording_cannot_open_a_new_wave() {
        let dir = tempfile::tempdir().unwrap();
        let engine = Engine::new(dir.path().join("wave.json"));
        let mut track = crate::demo::demo_tracks().remove(0);
        track.title = "Artist - Rejected song".into();
        track.duration_ms = Some(180_000);
        track.full_duration_ms = None;
        let copy = Track { id: 999_001, ..track.clone() };
        engine.dislike(&track, true);
        assert!(first_seed(&engine, &[track, copy], 0).is_none());
    }

    #[test]
    fn joined_title_artist_and_isrc_reuploads_remain_excluded() {
        let dir = tempfile::tempdir().unwrap();
        let engine = Engine::new(dir.path().join("wave.json"));
        let mut original = crate::demo::demo_tracks().remove(0);
        original.title = "CUPSIZE - ты причина".into();
        original.metadata_artist = Some("CUPSIZE".into());
        engine.dislike(&original,true);
        let joined = Track { id:90001,title:"ты причина-CUPSIZE".into(),..original.clone() };
        assert!(engine.with_dislike_filter(|filter|filter.rejects(&joined)));
        original.publisher_metadata = Some(crate::api::models::PublisherMetadata { isrc:Some("US-ABC-23-12345".into()),..Default::default() });
        engine.dislike(&original,true);
        let different_name = Track { id:90002,title:"Wrong upload name".into(),metadata_artist:Some("Uploader".into()),..original };
        assert!(engine.with_dislike_filter(|filter|filter.rejects(&different_name)));
    }

    #[test]
    fn live_filter_rejects_stale_results_and_remembers_feedback_after_restart() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("wave.json");
        let engine = Engine::new(path.clone());
        let track = crate::demo::demo_tracks().remove(0);
        let stale_result = vec![track.clone()];
        engine.dislike(&track, true);
        let remaining = engine.with_dislike_filter(|filter|
            stale_result.into_iter().filter(|track| !filter.rejects(track)).count());
        assert_eq!(remaining, 0);
        let restored = Engine::new(path);
        assert!(restored.with_dislike_filter(|filter| filter.rejects(&track)));
        restored.dislike(&track, false);
        assert!(!restored.with_dislike_filter(|filter| filter.rejects(&track)));
    }

    #[test]
    fn dislikes_do_not_block_another_artist_or_another_version() {
        let mut track = crate::demo::demo_tracks().remove(0);
        track.title = "Artist A - Rejected song".into();
        track.duration_ms = Some(180_000);
        track.full_duration_ms = None;
        let other_artist = Track { id: 999_001, title: "Artist B - Rejected song".into(), ..track.clone() };
        let remix = Track { id: 999_002, title: "Artist A - Rejected song (remix)".into(), ..track.clone() };
        let mut profile = Profile::default();
        profile.signals.insert(track.id, Signal { track: Some(track), disliked: true, ..Signal::default() });
        let filter = DislikeFilter::from_profile(&profile);
        assert!(!filter.rejects(&other_artist));
        assert!(!filter.rejects(&remix));
    }

    #[test]
    fn saved_wave_removes_old_dislikes_and_remaps_the_current_track() {
        let tracks = crate::demo::demo_tracks();
        let mut profile = Profile::default();
        profile.signals.insert(tracks[0].id, Signal { disliked: true, ..Signal::default() });
        profile.signals.insert(tracks[2].id, Signal { disliked: true, ..Signal::default() });
        let filter = DislikeFilter::from_profile(&profile);
        let mut queue = tracks[..4].to_vec();
        let current = filter.prune_saved_queue(&mut queue, Some(2));
        assert_eq!(queue.iter().map(|track| track.id).collect::<Vec<_>>(), vec![tracks[1].id, tracks[3].id]);
        assert_eq!(current, Some(1));
        let current = filter.prune_saved_queue(&mut queue, Some(0));
        assert_eq!(current, Some(0));
    }

    #[test]
    fn time_of_day_changes_preferred_seed() {
        let demo = crate::demo::demo_tracks();
        let mut profile = Profile::default();
        profile.signals.insert(demo[0].id, Signal {
            track: Some(demo[0].clone()), dayparts: [6, 0, 0, 0], ..Signal::default()
        });
        profile.signals.insert(demo[1].id, Signal {
            track: Some(demo[1].clone()), dayparts: [0, 0, 0, 6], ..Signal::default()
        });
        let model = TasteModel::from_profile(&profile);
        assert_eq!(choose_seeds(&demo[..3], &profile, &model, 0, 0, &HashSet::new(), &[])[0].id, demo[0].id);
        assert_eq!(choose_seeds(&demo[..3], &profile, &model, 0, 3, &HashSet::new(), &[])[0].id, demo[1].id);
    }

    #[test]
    fn refill_avoids_queued_tracks_and_rotates_seeds() {
        let demo = crate::demo::demo_tracks();
        let profile = Profile::default();
        let model = TasteModel::default();
        let first = choose_seeds(&demo, &profile, &model, 0, 1, &HashSet::new(), &[]);
        let next = choose_seeds(&demo, &profile, &model, 1, 1, &HashSet::new(), &[]);
        assert_ne!(first[0].id, next[0].id);
        let avoid = HashSet::from([demo[1].id]);
        let likes = HashSet::from([first[0].id]);
        let tracks = assemble(&first[..1], vec![vec![demo[1].clone(), demo[2].clone()]], &likes, &[], &avoid, &profile, &model, &HashMap::new(), 1, &[]);
        assert!(!tracks.iter().any(|track| track.id == demo[1].id));
    }

    #[test]
    fn a_large_library_does_not_drown_out_time_preferences() {
        let demo = crate::demo::demo_tracks();
        let mut profile = Profile::default();
        for id in 1..=500 {
            let mut liked = demo[0].clone();
            liked.id = id;
            profile.signals.insert(id, Signal { track: Some(liked), plays: 1, ..Signal::default() });
        }
        let mut favorite = demo[1].clone();
        favorite.user = demo[1].user.clone();
        profile.signals.insert(10_000, Signal {
            track: Some(favorite.clone()), plays: 3, dayparts: [0, 0, 0, 5], ..Signal::default()
        });
        let model = TasteModel::from_profile(&profile);
        assert!(model.score(&favorite, 3) > model.score(&favorite, 0));
    }

    #[test]
    fn local_audio_embedding_favors_positive_sound_and_avoids_negative_sound() {
        let demo = crate::demo::demo_tracks();
        let mut profile = Profile::default();
        profile.signals.insert(demo[0].id, Signal {
            track: Some(demo[0].clone()), plays: 4, dayparts: [4, 0, 0, 0],
            audio_embedding: Some(vec![127, 0, 0, 0, 0].into_iter().cycle().take(256).collect()),
            ..Signal::default()
        });
        let model = TasteModel::from_profile(&profile);
        let mut similar = vec![0.0; 256];
        similar[0] = 1.0;
        let mut different = vec![0.0; 256];
        different[1] = 1.0;
        assert!(model.acoustic_score(&similar, 0) > model.acoustic_score(&different, 0));
    }

    #[test]
    fn duplicate_uploads_are_filtered_but_remixes_survive() {
        let demo = crate::demo::demo_tracks();
        let mut seed = demo[0].clone();
        seed.title = "Different song".into();
        let mut original = demo[1].clone();
        original.title = "Lil Peep - Star Shopping [Official Audio]".into();
        original.duration_ms = Some(181_000);
        original.full_duration_ms = None;
        let mut reupload = original.clone();
        reupload.id += 10_000;
        reupload.title = "Star Shopping".into();
        reupload.metadata_artist = Some("Lil Peep".into());
        reupload.duration_ms = Some(184_000);
        let mut remix = original.clone();
        remix.id += 20_000;
        remix.title = "Lil Peep - Star Shopping (slowed)".into();
        let likes = HashSet::from([seed.id]);
        let profile = Profile::default();
        let model = TasteModel::from_profile(&profile);
        let result = assemble(&[seed], vec![vec![original, reupload, remix.clone()]],
            &likes, &[], &HashSet::new(), &profile, &model, &HashMap::new(), 1, &[]);
        assert_eq!(result.len(), 2);
        assert!(result.iter().any(|track| track.id == remix.id));
    }

    #[test]
    fn title_collision_with_different_artist_is_not_a_duplicate() {
        let mut first = crate::demo::demo_tracks().remove(0);
        first.title = "Blue Moon".into();
        first.metadata_artist = Some("Artist A".into());
        first.duration_ms = Some(180_000);
        first.full_duration_ms = None;
        let mut second = first.clone();
        second.metadata_artist = Some("Artist B".into());
        assert!(!same_recording(&track_identity(&first), &track_identity(&second)));
    }

    #[test]
    fn matching_audio_can_resolve_a_minor_title_difference() {
        let mut first = crate::demo::demo_tracks().remove(0);
        first.title = "Artist - Midnight Song".into();
        first.duration_ms = Some(180_000);
        first.full_duration_ms = None;
        let mut second = first.clone();
        second.id += 1000;
        second.title = "Artist - Midnight Song remastered".into();
        let mut profile = Profile::default();
        profile.signals.insert(first.id, Signal {
            audio_embedding: Some(vec![50; 512]), ..Signal::default()
        });
        profile.signals.insert(second.id, Signal {
            audio_embedding: Some(vec![50; 512]), ..Signal::default()
        });
        assert!(same_recording(&enriched_identity(&first, &profile), &enriched_identity(&second, &profile)));
        profile.signals.get_mut(&second.id).unwrap().audio_embedding = Some(
            (0..512).map(|index| if index % 2 == 0 { 50 } else { -50 }).collect());
        assert!(!same_recording(&enriched_identity(&first, &profile), &enriched_identity(&second, &profile)));
    }

    #[test]
    fn seed_search_continues_after_every_like_has_appeared() {
        let likes = crate::demo::demo_tracks();
        let seen = likes.iter().map(|track| track.id).collect();
        let model = TasteModel::default();
        let seeds = choose_seeds(&likes, &Profile::default(), &model, 3, 1, &seen, &[]);
        assert!(!seeds.is_empty());
    }

    #[test]
    fn long_session_prefers_another_artist_when_music_is_available() {
        let mut seed = crate::demo::demo_tracks().remove(0);
        seed.title = "Seed".into();
        seed.metadata_artist = Some("Seed artist".into());
        let mut dominant = seed.clone();
        dominant.id += 1000;
        dominant.title = "Dominant track".into();
        dominant.metadata_artist = Some("Artist A".into());
        let mut alternate = dominant.clone();
        alternate.id += 1;
        alternate.title = "Alternate track".into();
        alternate.metadata_artist = Some("Artist B".into());
        let history: Vec<_> = (0..12).map(|index| {
            let mut track = dominant.clone();
            track.id += 100 + index;
            track.title = format!("Older track {index}");
            track_identity(&track)
        }).collect();
        let model = TasteModel::default();
        let profile = Profile::default();
        let liked = HashSet::from([seed.id]);
        let result = assemble(&[seed.clone()], vec![vec![dominant.clone(), alternate.clone()]],
            &liked, &[], &HashSet::new(), &profile, &model, &HashMap::new(), 1, &history);
        assert_eq!(result[0].id, alternate.id);
        let only_dominant = assemble(&[seed], vec![vec![dominant.clone()]],
            &liked, &[], &HashSet::new(), &profile, &model, &HashMap::new(), 1, &history);
        assert_eq!(only_dominant[0].id, dominant.id);
    }

    #[test]
    fn alternate_artist_spellings_share_exposure() {
        let mut first = crate::demo::demo_tracks().remove(0);
        first.metadata_artist = Some("JESUS | ДЖИЗУС".into());
        let mut second = first.clone();
        second.metadata_artist = Some("Джизус".into());
        let one = track_identity(&first);
        let two = track_identity(&second);
        assert!(one.performer_keys.iter().any(|key| two.performer_keys.contains(key)));
    }

    #[test]
    fn engaged_discoveries_expand_the_related_search() {
        let tracks = crate::demo::demo_tracks();
        let liked = vec![tracks[0].clone(), tracks[1].clone()];
        let mut profile = Profile::default();
        profile.signals.insert(tracks[2].id, Signal {
            track: Some(tracks[2].clone()), plays: 2, engaged: 2, ..Signal::default()
        });
        profile.signals.insert(tracks[3].id, Signal {
            track: Some(tracks[3].clone()), plays: 1, skips: 3, ..Signal::default()
        });
        profile.signals.insert(tracks[4].id, Signal {
            track: Some(tracks[4].clone()), plays: 3, disliked: true, ..Signal::default()
        });
        let model = TasteModel::from_profile(&profile);
        let seeds = wave_seeds(&liked, &profile, &model, 0, 1, &HashSet::new(), &[]);
        assert!(seeds.iter().any(|track| track.id == tracks[2].id));
        assert!(!seeds.iter().any(|track| track.id == tracks[3].id || track.id == tracks[4].id));
    }

    #[test]
    fn strict_modes_do_not_fall_back_to_recent_or_liked_openings() {
        let directory = tempfile::tempdir().unwrap();
        let engine = Engine::new(directory.path().join("wave.json"));
        let likes = crate::demo::demo_tracks();
        let now = chrono::Utc::now().timestamp();
        engine.inner.lock().profile.signals.insert(likes[0].id, Signal { track: Some(likes[0].clone()), last_played: now, plays: 1, ..Default::default() });
        let mut settings = crate::config::Settings::default();
        settings.wave_mode = crate::config::WaveMode::NoRepeats;
        engine.configure(&settings);
        assert!(first_seed(&engine, &likes[..1], 0).is_none());
        assert!(first_seed(&engine, &likes[..2], 0).is_some_and(|track| track.id == likes[1].id));
        settings.wave_mode = crate::config::WaveMode::Discover;
        engine.configure(&settings);
        assert!(first_seed(&engine, &likes, 0).is_none());
        let mut discovery = likes[0].clone(); discovery.id = 99999; discovery.title = "Unheard".into();
        engine.starts.lock().recommendations = vec![discovery.clone()];
        assert_eq!(first_seed(&engine, &likes, 0).unwrap().id, discovery.id);
    }

    #[test]
    fn familiar_mode_keeps_likes_ahead_of_unheard_cached_recommendations() {
        let directory = tempfile::tempdir().unwrap();
        let engine = Engine::new(directory.path().join("wave.json"));
        let likes = crate::demo::demo_tracks();
        let mut recommendation = likes[0].clone(); recommendation.id = 99999;
        engine.starts.lock().recommendations = vec![recommendation];
        let mut settings = crate::config::Settings::default(); settings.wave_mode = crate::config::WaveMode::Familiar;
        engine.configure(&settings);
        let opening = first_seed(&engine, &likes, 0).unwrap();
        assert!(likes.iter().any(|track| track.id == opening.id));
    }

    #[test]
    fn first_seed_starts_without_waiting_for_related_api() {
        let directory = tempfile::tempdir().unwrap();
        let engine = Engine::new(directory.path().join("wave.json"));
        let likes = crate::demo::demo_tracks();
        let seed = first_seed(&engine, &likes, 0).unwrap();
        assert!(likes.iter().any(|track| track.id == seed.id));
        assert!(first_seed(&engine, &[], 0).is_none());
    }

    #[test]
    fn new_wave_rotates_starting_artists_instead_of_rotating_tracks_only() {
        let directory = tempfile::tempdir().unwrap();
        let engine = Engine::new(directory.path().join("wave.json"));
        let template = crate::demo::demo_tracks().remove(0);
        let likes: Vec<_> = (0..24).map(|index| {
            let mut track = template.clone();
            track.id += index;
            track.title = format!("Track {index}");
            track.metadata_artist = Some(if index < 20 {
                "Dominant artist".into()
            } else {
                format!("Artist {index}")
            });
            track
        }).collect();
        let started: Vec<_> = (0..5).map(|variation| {
            track_identity(&first_seed(&engine, &likes, variation).unwrap()).performer_keys
        }).collect();
        assert_eq!(started.iter().collect::<HashSet<_>>().len(), 5);
    }

    #[test]
    fn cached_recommendation_can_start_a_new_wave() {
        let directory = tempfile::tempdir().unwrap();
        let engine = Engine::new(directory.path().join("wave.json"));
        let tracks = crate::demo::demo_tracks();
        engine.starts.lock().recommendations = vec![tracks[2].clone()];
        let started = first_seed(&engine, &tracks[..2], 0).unwrap();
        assert_eq!(started.id, tracks[2].id);
    }

    #[test]
    fn first_track_does_not_repeat_after_restarting_the_application() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("wave.json");
        let likes = crate::demo::demo_tracks();
        let started: Vec<_> = (0..likes.len()).map(|_| {
            let engine = Engine::new(path.clone());
            first_seed(&engine, &likes, 0).unwrap().id
        }).collect();
        assert_eq!(started.iter().collect::<HashSet<_>>().len(), likes.len());
    }

    #[test]
    fn cached_discoveries_survive_a_restart() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("wave.json");
        let tracks = crate::demo::demo_tracks();
        let engine = Engine::new(path.clone());
        remember_recommendations(&engine, &tracks[2..3], &HashSet::new());
        let restarted = Engine::new(path);
        assert_eq!(first_seed(&restarted, &tracks[..2], 0).unwrap().id, tracks[2].id);
    }

    #[test]
    fn a_tiny_library_can_still_start_when_every_song_has_been_used() {
        let directory = tempfile::tempdir().unwrap();
        let likes = crate::demo::demo_tracks();
        let engine = Engine::new(directory.path().join("wave.json"));
        assert!(first_seed(&engine, &likes[..1], 0).is_some());
        assert!(first_seed(&engine, &likes[..1], 0).is_some());
    }

    #[test]
    fn suffix_artist_is_the_same_recording_and_recent_penalty_fades() {
        let mut original = crate::demo::demo_tracks().remove(0);
        original.metadata_artist = Some("CUPSIZE".into());
        original.title = "оригами".into();
        let mut upload = original.clone();
        upload.id += 1;
        upload.title = "оригами - CUPSIZE".into();
        assert!(same_recording(&track_identity(&original), &track_identity(&upload)));
        assert_eq!(recency_penalty(0, 1_000_000), 0.0);
        assert_eq!(recency_penalty(999_000, 1_000_000), 12.0);
        assert_eq!(recency_penalty(900_000, 1_000_000), 5.0);
        assert_eq!(recency_penalty(1, 1_000_000), 0.0);
    }
    #[test]
    fn next_wave_changes_artist_even_when_only_that_artist_has_unheard_songs() {
        let directory = tempfile::tempdir().unwrap();
        let engine = Engine::new(directory.path().join("wave.json"));
        let mut a = crate::demo::demo_tracks().remove(0);
        a.title = "One".into(); a.metadata_artist = Some("Alice".into());
        let mut b = a.clone(); b.id += 1; b.title = "Two".into(); b.metadata_artist = Some("Bob".into());
        let mut next_a = a.clone(); next_a.id += 2; next_a.title = "Three".into();
        engine.starts.lock().recent.push(track_identity(&a));
        {
            let mut inner = engine.inner.lock();
            inner.profile.signals.insert(b.id, Signal { track: Some(b.clone()), last_played: chrono::Utc::now().timestamp(), ..Default::default() });
        }
        let selected = first_seed(&engine, &[a, next_a, b.clone()], 0).unwrap();
        assert_eq!(selected.id, b.id);
    }

    #[test]
    fn consecutive_recommendations_rotate_artists_when_an_alternative_is_available() {
        let mut seed = crate::demo::demo_tracks().remove(0);
        seed.title = "Seed".into(); seed.metadata_artist = Some("Seed artist".into());
        let mut a = seed.clone(); a.id += 100; a.title = "First".into(); a.metadata_artist = Some("Alice".into()); a.genre = Some("Rock".into());
        let mut next_a = a.clone(); next_a.id += 1; next_a.title = "Second".into();
        let mut b = a.clone(); b.id += 2; b.title = "Third".into(); b.metadata_artist = Some("Bob".into()); b.genre = Some("Jazz".into());
        let mut profile = Profile::default(); profile.taste.genres = vec!["Rock".into()]; profile.taste.diversity = 0.0;
        let result = assemble(&[seed.clone()], vec![vec![a.clone(),next_a,b.clone()]], &HashSet::from([seed.id]), &[], &HashSet::new(), &profile, &TasteModel::default(), &HashMap::new(), 1, &[]);
        assert_eq!(result[0].id,a.id);
        assert_eq!(result[1].id,b.id);
    }

}
