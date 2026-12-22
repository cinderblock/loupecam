//! H.264 encoders: a hardware V4L2 memory-to-memory encoder on Linux (the Raspberry Pi
//! 4's), else openh264 in software where it's compiled in (the `openh264` feature).

use loupecam_isp::yuv::I420;
use std::time::Duration;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct EncoderConfig {
    pub width: u32,
    pub height: u32,
    /// Nominal frame rate (rate control and keyframe spacing).
    pub fps: f32,
    pub bitrate_bps: u32,
    /// Frames between keyframes.
    pub keyframe_interval: u32,
}

/// An encoded access unit (Annex-B byte stream) and the time of the frame it encodes.
#[derive(Debug, Clone)]
pub struct Encoded {
    pub annex_b: Vec<u8>,
    pub time: Duration,
}

pub trait VideoEncoder: Send {
    /// Backend name, for status and logs.
    fn name(&self) -> &'static str;
    /// Encode a frame. Hardware encoders work asynchronously, so this returns whatever
    /// output is ready (possibly from earlier frames).
    fn encode(&mut self, frame: &I420, time: Duration) -> anyhow::Result<Vec<Encoded>>;
    /// Drain frames still in flight.
    fn finish(&mut self) -> anyhow::Result<Vec<Encoded>>;
}

/// The encoders this machine has, and what to tell the user when there are none.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Available {
    /// Backend names, in order of preference.
    pub encoders: Vec<&'static str>,
    /// Why there's no encoder, as a sentence to show. `None` when there is one.
    pub missing: Option<String>,
}

/// Look for usable encoders. Hardware is probed, not assumed, so this opens devices.
pub fn detect() -> Available {
    #[allow(unused_mut)]
    let mut encoders = Vec::new();
    #[cfg(target_os = "linux")]
    let denied = match super::v4l2::probe() {
        super::v4l2::Probe::Found => {
            encoders.push(super::v4l2::NAME);
            None
        }
        super::v4l2::Probe::Missing { denied } => denied,
    };
    #[cfg(not(target_os = "linux"))]
    let denied = None;
    #[cfg(feature = "openh264")]
    encoders.push("openh264");
    let missing = encoders.is_empty().then(|| missing_reason(board_model().as_deref(), denied));
    Available { encoders, missing }
}

/// The board's name from the device tree (Raspberry Pi and other ARM boards).
fn board_model() -> Option<String> {
    let model = std::fs::read_to_string("/proc/device-tree/model").ok()?;
    Some(model.trim_end_matches('\0').to_string())
}

/// `denied`: a video device that couldn't be opened, so may be an encoder.
fn missing_reason(board: Option<&str>, denied: Option<std::path::PathBuf>) -> String {
    // "Raspberry Pi 5 Model B", "Raspberry Pi 500", "Raspberry Pi Compute Module 5".
    if board.is_some_and(|b| b.contains("Raspberry Pi 5") || b.contains("Raspberry Pi Compute Module 5")) {
        return "Video recording isn't available: the Raspberry Pi 5 has no hardware encoder.".into();
    }
    match denied {
        Some(d) => format!("Video recording isn't available: no encoder found, and no permission to open {}.", d.display()),
        None => "Video recording isn't available: this server has no supported video encoder.".into(),
    }
}

/// Open the first encoder that works for `cfg`.
#[cfg_attr(not(any(feature = "openh264", target_os = "linux")), allow(unused_variables, unused_mut))]
pub fn open(cfg: &EncoderConfig) -> anyhow::Result<Box<dyn VideoEncoder>> {
    let mut errors: Vec<String> = Vec::new();
    #[cfg(target_os = "linux")]
    match super::v4l2::M2mEncoder::open(cfg) {
        Ok(e) => return Ok(Box::new(e)),
        Err(e) => errors.push(format!("{}: {e:#}", super::v4l2::NAME)),
    }
    #[cfg(feature = "openh264")]
    match software::Openh264::open(cfg) {
        Ok(e) => return Ok(Box::new(e)),
        Err(e) => errors.push(format!("openh264: {e:#}")),
    }
    if errors.is_empty() {
        anyhow::bail!("no H.264 encoder in this build");
    }
    anyhow::bail!("no usable H.264 encoder ({})", errors.join("; "))
}

#[cfg(test)]
mod tests {
    use super::missing_reason;

    #[test]
    fn missing_reason_names_the_cause() {
        for b in ["Raspberry Pi 5 Model B Rev 1.0", "Raspberry Pi 500 Rev 1.0", "Raspberry Pi Compute Module 5 Rev 1.0"] {
            assert!(missing_reason(Some(b), Some("/dev/video19".into())).contains("Raspberry Pi 5 has no hardware"), "{b}");
        }
        let pi4 = Some("Raspberry Pi 4 Model B Rev 1.5");
        assert!(missing_reason(pi4, Some("/dev/video11".into())).contains("no permission to open /dev/video11"));
        assert!(missing_reason(pi4, None).contains("no supported video encoder"));
        assert!(missing_reason(None, None).contains("no supported video encoder"));
    }
}

#[cfg(feature = "openh264")]
mod software {
    use super::*;
    use openh264::OpenH264API;
    use openh264::encoder::{BitRate, Encoder, FrameRate, IntraFramePeriod, RateControlMode, UsageType, VuiConfig};
    use openh264::formats::YUVSlices;

    pub struct Openh264 {
        enc: Encoder,
    }

    impl Openh264 {
        pub fn open(cfg: &EncoderConfig) -> anyhow::Result<Self> {
            let config = openh264::encoder::EncoderConfig::new()
                .bitrate(BitRate::from_bps(cfg.bitrate_bps))
                .max_frame_rate(FrameRate::from_hz(cfg.fps))
                .usage_type(UsageType::CameraVideoRealTime)
                .rate_control_mode(RateControlMode::Bitrate)
                .intra_frame_period(IntraFramePeriod::from_num_frames(cfg.keyframe_interval.max(1)))
                .vui(VuiConfig::bt709());
            Ok(Openh264 { enc: Encoder::with_api_config(OpenH264API::from_source(), config)? })
        }
    }

    impl VideoEncoder for Openh264 {
        fn name(&self) -> &'static str {
            "openh264"
        }

        fn encode(&mut self, f: &I420, time: Duration) -> anyhow::Result<Vec<Encoded>> {
            let (w, h) = (f.width as usize, f.height as usize);
            let yuv = YUVSlices::new((f.y(), f.u(), f.v()), (w, h), (w, w / 2, w / 2));
            let ts = openh264::Timestamp::from_millis(time.as_millis() as u64);
            let bits = self.enc.encode_at(&yuv, ts)?.to_vec();
            // Rate control may skip a frame entirely.
            Ok(if bits.is_empty() { vec![] } else { vec![Encoded { annex_b: bits, time }] })
        }

        fn finish(&mut self) -> anyhow::Result<Vec<Encoded>> {
            Ok(vec![])
        }
    }
}
