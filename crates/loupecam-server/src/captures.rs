//! Developing and saving captured stills.

use crate::service::Captured;
use crate::settings::{CaptureFormat, CaptureSettings};
use crate::storage::{self, Location, Storage};
use loupecam_isp::encode::{self, Format};
use serde::Serialize;
use std::io::Write;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureInfo {
    /// File name within the captures directory.
    pub name: String,
    /// Companion raw TIFF, if saved.
    pub raw_name: Option<String>,
    pub width: u32,
    pub height: u32,
    pub bytes: u64,
    pub exposure_us: f64,
    pub gain: f32,
    pub taken: String,
    pub location: Location,
}

/// A still, developed and encoded, ready to save.
pub struct Developed {
    bytes: Vec<u8>,
    /// The raw data as a TIFF, if it's to be saved too.
    raw: Option<Vec<u8>>,
    extension: &'static str,
    width: u32,
    height: u32,
    exposure_us: f64,
    gain: f32,
    taken: jiff::Zoned,
}

/// The most space a still of `width` × `height` could take with these settings: its size
/// before compression.
pub fn max_bytes(s: &CaptureSettings, width: u32, height: u32) -> u64 {
    let sixteen_bit = s.sixteen_bit && s.format != CaptureFormat::Jpeg;
    let per_pixel = if sixteen_bit { 6 } else { 3 } + if s.save_raw { 2 } else { 0 };
    width as u64 * height as u64 * per_pixel
}

/// Develop and encode a capture. Runs on a blocking thread.
pub fn develop(c: &Captured) -> anyhow::Result<Developed> {
    let s = &c.settings.capture;
    let p = c.settings.develop_params(&c.frame, s.demosaic, &c.calibration);
    let format = match s.format {
        CaptureFormat::Png => Format::Png,
        CaptureFormat::Tiff => Format::Tiff,
        CaptureFormat::Jpeg => Format::Jpeg { quality: s.jpeg_quality },
    };
    let raw = &c.frame.raw;
    let (bytes, width, height) = if s.sixteen_bit && !matches!(format, Format::Jpeg { .. }) {
        let img = loupecam_isp::develop16(raw, &p);
        (encode::encode16(&img, format)?, img.width, img.height)
    } else {
        let img = loupecam_isp::develop(raw, &p);
        (encode::encode8(&img, format)?, img.width, img.height)
    };
    Ok(Developed {
        bytes,
        raw: s.save_raw.then(|| encode::raw_tiff(raw)).transpose()?,
        extension: format.extension(),
        width,
        height,
        exposure_us: c.exposure_us,
        gain: c.gain,
        taken: jiff::Zoned::now(),
    })
}

/// Write a still into `dir` (which is at `location`), if there's room. When this returns
/// successfully, the files are on the disk (or the file server). Runs on a blocking thread.
pub fn save(d: &Developed, storage: &Storage, dir: &Path, location: Location) -> anyhow::Result<CaptureInfo> {
    let need = d.bytes.len() + d.raw.as_ref().map_or(0, Vec::len);
    if storage.room(location).is_some_and(|room| room < need as u64) {
        return Err(storage::Error::Full(location).into());
    }
    std::fs::create_dir_all(dir)?;
    let stem = unique_stem(dir, &d.taken.strftime("%Y%m%d-%H%M%S").to_string(), d.extension);
    let name = format!("{stem}.{}", d.extension);
    write_synced(&dir.join(&name), &d.bytes)?;
    let mut raw_name = None;
    if let Some(raw) = &d.raw {
        let n = format!("{stem}.raw.tiff");
        if let Err(e) = write_synced(&dir.join(&n), raw) {
            let _ = std::fs::remove_file(dir.join(&name));
            return Err(e.into());
        }
        raw_name = Some(n);
    }
    storage.room(location);
    tracing::info!(file = %name, ?location, "saved capture");
    Ok(CaptureInfo {
        name,
        raw_name,
        width: d.width,
        height: d.height,
        bytes: d.bytes.len() as u64,
        exposure_us: d.exposure_us,
        gain: d.gain,
        taken: d.taken.timestamp().to_string(),
        location,
    })
}

/// Write a file and wait until it's stored: a network share can report that it couldn't be
/// only then. Leaves nothing behind on failure, if it can help it.
fn write_synced(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let r = std::fs::File::create(path).and_then(|mut f| {
        f.write_all(bytes)?;
        f.sync_all()
    });
    if r.is_err() {
        let _ = std::fs::remove_file(path);
    }
    r
}

/// `stem`, or `stem-2`, `stem-3`… if a file with that stem already exists.
pub(crate) fn unique_stem(dir: &Path, stem: &str, ext: &str) -> String {
    let exists = |s: &str| dir.join(format!("{s}.{ext}")).exists();
    if !exists(stem) {
        return stem.to_string();
    }
    (2..).map(|n| format!("{stem}-{n}")).find(|s| !exists(s)).unwrap()
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureEntry {
    pub name: String,
    pub bytes: u64,
    pub modified: String,
    pub location: Location,
}

/// Image and video files in `dir` (at `location`), newest first.
pub fn list(dir: &Path, location: Location) -> std::io::Result<Vec<CaptureEntry>> {
    let mut v = Vec::new();
    let rd = match std::fs::read_dir(dir) {
        Ok(rd) => rd,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(v),
        Err(e) => return Err(e),
    };
    for e in rd.flatten() {
        let name = e.file_name().to_string_lossy().into_owned();
        let lower = name.to_ascii_lowercase();
        if ![".png", ".jpg", ".tiff", ".tif", ".mp4"].iter().any(|e| lower.ends_with(e)) {
            continue;
        }
        let md = e.metadata()?;
        let modified = md
            .modified()
            .ok()
            .and_then(|t| jiff::Timestamp::try_from(t).ok())
            .map(|t| t.to_string())
            .unwrap_or_default();
        v.push(CaptureEntry { name, bytes: md.len(), modified, location });
    }
    v.sort_by(|a, b| b.modified.cmp(&a.modified));
    Ok(v)
}

/// Resolve a client-supplied file name inside `dir`, rejecting path traversal.
pub fn resolve(dir: &Path, name: &str) -> Option<PathBuf> {
    let ok = !name.is_empty()
        && !name.contains(['/', '\\'])
        && !name.starts_with('.')
        && name != ".."
        && Path::new(name).components().count() == 1;
    ok.then(|| dir.join(name)).filter(|p| p.is_file())
}
