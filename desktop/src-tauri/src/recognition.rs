use base64::{Engine, engine::general_purpose::STANDARD};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

static ACTIVE: AtomicU64 = AtomicU64::new(0);
const PCM_BYTES: usize = 8 * 16_000 * 2;

#[tauri::command]
pub fn cancel_capture(id: u64) {
    let _ = ACTIVE.compare_exchange(id, 0, Ordering::AcqRel, Ordering::Acquire);
}

#[tauri::command]
pub async fn capture_output(id: u64) -> Result<String, String> {
    if id == 0
        || ACTIVE
            .compare_exchange(0, id, Ordering::AcqRel, Ordering::Acquire)
            .is_err()
    {
        return Err("busy".into());
    }
    let result = tauri::async_runtime::spawn_blocking(move || capture(id)).await;
    cancel_capture(id);
    result
        .map_err(|_| "capture")?
        .map(|pcm| STANDARD.encode(pcm))
        .map_err(String::from)
}

#[cfg(windows)]
fn capture(id: u64) -> Result<Vec<u8>, &'static str> {
    use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
    use std::sync::{Arc, Mutex};
    let device = cpal::default_host()
        .default_output_device()
        .ok_or("device")?;
    let config = device.default_output_config().map_err(|_| "device")?;
    let rate = config.sample_rate();
    let channels = config.channels() as usize;
    let data = Arc::new(Mutex::new(Vec::with_capacity(PCM_BYTES)));
    let buffer = data.clone();
    let mut phase = 0;
    let mut sum = 0.0;
    let mut count = 0;
    // WASAPI loopback opens the render endpoint, never the default microphone.
    let stream = device
        .build_input_stream(
            config.config(),
            move |frames: &[f32], _| {
                if ACTIVE.load(Ordering::Acquire) != id {
                    return;
                }
                let Ok(mut pcm) = buffer.lock() else {
                    return;
                };
                for frame in frames.chunks_exact(channels) {
                    if pcm.len() >= PCM_BYTES {
                        break;
                    }
                    sum += frame.iter().sum::<f32>() / channels as f32;
                    count += 1;
                    phase += 16_000;
                    if phase >= rate {
                        pcm.extend_from_slice(
                            &((sum / count as f32 * 32767.0) as i16).to_le_bytes(),
                        );
                        phase -= rate;
                        sum = 0.0;
                        count = 0;
                    }
                }
            },
            |_| {},
            None,
        )
        .map_err(|_| "capture")?;
    stream.play().map_err(|_| "capture")?;
    for _ in 0..90 {
        std::thread::sleep(Duration::from_millis(100));
        if ACTIVE.load(Ordering::Acquire) != id {
            return Err("cancelled");
        }
        if data.lock().map_err(|_| "capture")?.len() >= PCM_BYTES {
            break;
        }
    }
    drop(stream);
    let pcm = std::mem::take(&mut *data.lock().map_err(|_| "capture")?);
    Ok(pcm)
}

#[cfg(not(windows))]
fn capture(_: u64) -> Result<Vec<u8>, &'static str> {
    Err("unsupported")
}

fn request_id() -> String {
    let mut b = rand::random::<[u8; 16]>();
    b[6] = (b[6] & 15) | 64;
    b[8] = (b[8] & 63) | 128;
    let h = b.iter().map(|n| format!("{n:02x}")).collect::<String>();
    format!(
        "{}-{}-{}-{}-{}",
        &h[..8],
        &h[8..12],
        &h[12..16],
        &h[16..20],
        &h[20..]
    )
}

#[tauri::command]
pub async fn identify_signature(uri: String, samplems: u32) -> Result<String, String> {
    if !uri.starts_with("data:audio/vnd.shazam.sig;base64,")
        || uri.len() > 64_000
        || !(1000..=9000).contains(&samplems)
    {
        return Err("signature".into());
    }
    let timestamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64;
    let url = format!(
        "https://amp.shazam.com/discovery/v5/en-US/US/android/-/tag/{}/{}?sync=true&webv3=true&sampling=true&shazamapiversion=v3",
        request_id().to_uppercase(),
        request_id()
    );
    let json:serde_json::Value=reqwest::Client::new().post(url).timeout(Duration::from_secs(12))
        .json(&serde_json::json!({"timestamp":timestamp,"timezone":"UTC","signature":{"timestamp":timestamp,"samplems":samplems,"uri":uri}}))
        .send().await.map_err(|_|"network")?.error_for_status().map_err(|_|"network")?.json().await.map_err(|_|"network")?;
    let title = json["track"]["title"].as_str().unwrap_or_default();
    if title.is_empty() {
        return Ok(String::new());
    }
    Ok(format!(
        "{} {title}",
        json["track"]["subtitle"].as_str().unwrap_or_default()
    )
    .trim()
    .to_owned())
}
