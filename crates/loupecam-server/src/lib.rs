//! Headless network service for AmScope / ToupTek cameras.
//!
//! Runs the camera, publishes a live preview (MJPEG and WebSocket), exposes every
//! setting over a small JSON API, saves captures, and can serve the web UI. The
//! desktop app embeds this same server, so both modes share one code path.
//!
//! See [`http`] for the API surface.

pub mod auth;
pub mod calibration;
pub mod captures;
pub mod cast;
pub mod firewall;
pub mod geometry;
pub mod http;
pub mod mdns;
pub mod preview;
pub mod record;
pub mod service;
pub mod settings;
pub mod storage;
pub mod updates;

use service::Service;
use settings::Settings;
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::Arc;

#[cfg(feature = "embed-ui")]
#[derive(rust_embed::Embed)]
#[folder = "../../apps/web/dist"]
struct Assets;

/// Where the web UI comes from.
#[derive(Debug, Clone)]
pub enum WebUi {
    Disabled,
    /// Serve a built UI from a directory (e.g. `apps/web/dist`).
    Dir(PathBuf),
    /// Serve the UI compiled into the binary (`embed-ui` feature).
    #[cfg(feature = "embed-ui")]
    Embedded,
}

#[derive(Debug, Clone)]
pub struct Config {
    pub listen: SocketAddr,
    /// A key with full access (Bearer header, `?token=` or cookie), set on the command
    /// line. With nothing else configured, it's the only way in.
    pub token: Option<String>,
    /// Where access settings are stored (`auth.json`, see [`auth`]). `None` = keep them
    /// in memory: a loopback-only server is then open, and a network one needs setup at
    /// every start.
    pub auth_file: Option<PathBuf>,
    /// First-run setup asks for this code.
    pub setup_code: Option<String>,
    /// An operator key for the kiosk on this machine's display (see
    /// [`auth::Auth::with_kiosk_key`]).
    pub kiosk_key: Option<String>,
    /// Require this token (or `token`) to cast to the display. `None` = casting is open
    /// to anyone who can reach the server.
    pub display_token: Option<String>,
    pub web: WebUi,
    /// The places captures can be saved.
    pub storage: storage::Dirs,
    /// Where settings are persisted (JSON). `None` = don't persist.
    pub settings_file: Option<PathBuf>,
    /// Check for and install updates of this executable. Off when something else (the
    /// desktop app's updater) owns updates.
    pub self_update: bool,
    /// Announce the server over mDNS / DNS-SD (only when listening beyond loopback).
    pub announce: Option<mdns::Announce>,
    /// Use a simulated camera instead of a USB one (development without hardware).
    pub simulate_camera: bool,
}

impl Config {
    pub fn default_captures_dir() -> PathBuf {
        dirs::picture_dir().unwrap_or_else(|| PathBuf::from(".")).join("LoupeCam")
    }

    pub fn default_settings_file() -> Option<PathBuf> {
        config_dir().map(|d| d.join("settings.json"))
    }

    pub fn default_auth_file() -> Option<PathBuf> {
        config_dir().map(|d| d.join("auth.json"))
    }
}

/// Where settings, access settings and calibrations live: `LOUPECAM_CONFIG_DIR`, or
/// `loupecam` in the OS config directory (e.g. `~/.config/loupecam`).
pub fn config_dir() -> Option<PathBuf> {
    match std::env::var_os("LOUPECAM_CONFIG_DIR") {
        Some(d) if !d.is_empty() => Some(d.into()),
        _ => dirs::config_dir().map(|d| d.join("loupecam")),
    }
}

/// Shared state for request handlers.
#[derive(Clone)]
pub struct AppState {
    pub service: Arc<Service>,
    pub preview: Arc<preview::Preview>,
    pub updates: Arc<updates::Updates>,
    pub calibration: Arc<calibration::runner::Runner>,
    pub auth: Arc<auth::Auth>,
    pub recorder: Arc<record::Recorder>,
    pub display_token: Option<Arc<str>>,
    pub casting: Arc<cast::Casting>,
    pub web: WebUi,
    pub storage: Arc<storage::Storage>,
    settings_file: Option<PathBuf>,
}

impl AppState {
    /// Save settings (best effort).
    pub fn persist(&self, s: &Settings) {
        let Some(path) = &self.settings_file else { return };
        let r = path
            .parent()
            .map_or(Ok(()), std::fs::create_dir_all)
            .and_then(|()| std::fs::write(path, serde_json::to_vec_pretty(s).unwrap()));
        if let Err(e) = r {
            tracing::warn!("saving settings to {}: {e}", path.display());
        }
    }
}

fn load_settings(path: Option<&PathBuf>) -> Settings {
    let Some(path) = path else { return Settings::default() };
    let Ok(bytes) = std::fs::read(path) else { return Settings::default() };
    // Merge over defaults so files from older versions (missing fields) still load.
    let saved = serde_json::from_slice::<serde_json::Value>(&bytes).map(|mut v| {
        settings::upgrade(&mut v);
        Settings::default().patched(&v)
    });
    match saved {
        Ok(Ok(s)) => s,
        Ok(Err(e)) => {
            tracing::warn!("ignoring settings in {}: {e}", path.display());
            Settings::default()
        }
        Err(e) => {
            tracing::warn!("ignoring settings in {}: {e}", path.display());
            Settings::default()
        }
    }
}

/// A running server.
pub struct Server {
    pub addr: SocketAddr,
    pub state: AppState,
    shutdown: tokio::sync::oneshot::Sender<()>,
    task: tokio::task::JoinHandle<std::io::Result<()>>,
    announcer: Option<mdns::Announcer>,
}

impl Server {
    /// Bind and start serving. Must be called inside a tokio runtime.
    pub async fn start(cfg: Config) -> std::io::Result<Server> {
        let mut settings = load_settings(cfg.settings_file.as_ref());
        let storage = storage::Storage::spawn(cfg.storage);
        storage.fit(&mut settings.storage);
        let source = if cfg.simulate_camera { service::Source::Simulated } else { service::Source::Usb };
        let service = Service::spawn_with(settings, source);
        let preview = preview::spawn(service.shared.clone());
        let shared = service.shared.clone();
        let updates = updates::Updates::spawn(cfg.self_update, service.clone());
        let calibration = calibration::runner::Runner::new(service.clone(), Arc::new(calibration::target::TargetHub::default()));
        let auth = Arc::new(auth::Auth::new(cfg.auth_file, !cfg.listen.ip().is_loopback(), cfg.token, cfg.setup_code).with_kiosk_key(cfg.kiosk_key));
        let cast_token = cfg.display_token.is_some();
        let recorder = record::Recorder::new(service.clone(), storage.clone());
        let state = AppState {
            calibration,
            recorder,
            service,
            preview,
            updates,
            auth: auth.clone(),
            display_token: cfg.display_token.map(Into::into),
            casting: Arc::default(),
            web: cfg.web,
            storage,
            settings_file: cfg.settings_file,
        };
        let app = http::router(state.clone())
            .layer(tower_http::cors::CorsLayer::permissive())
            .layer(tower_http::trace::TraceLayer::new_for_http());
        let listener = tokio::net::TcpListener::bind(cfg.listen).await?;
        let addr = listener.local_addr()?;
        let (shutdown, rx) = tokio::sync::oneshot::channel::<()>();
        let task = tokio::spawn(async move {
            axum::serve(listener, app.into_make_service_with_connect_info::<SocketAddr>())
                .with_graceful_shutdown(async move {
                    let _ = rx.await;
                })
                .await
        });
        tracing::info!("listening on http://{addr}");
        if auth.info(&auth.resolve(&Default::default())).setup == auth::SetupState::Required {
            let url = if addr.ip().is_unspecified() {
                format!("http://{}:{}/", gethostname::gethostname().to_string_lossy(), addr.port())
            } else {
                format!("http://{addr}/")
            };
            match auth.setup_code() {
                Some(code) => tracing::warn!("first-run setup required: open {url} and enter setup code {code}"),
                None => tracing::warn!("first-run setup required: the first browser to open {url} sets up access"),
            }
        }
        let web_ui = !matches!(state.web, WebUi::Disabled);
        let announcer = cfg.announce.and_then(|a| mdns::Announcer::start(&a, addr, web_ui, auth, cast_token, shared));
        if !addr.ip().is_loopback() {
            let mdns = announcer.is_some();
            tokio::task::spawn_blocking(move || {
                for w in firewall::check(addr.port(), mdns) {
                    tracing::warn!("{w}");
                }
            });
        }
        Ok(Server { addr, state, shutdown, task, announcer })
    }

    /// Resolves when an update has been installed and the process should restart
    /// (after [`stop`](Self::stop), so the camera is released).
    pub async fn restart_requested(&self) {
        self.state.updates.restart.notified().await
    }

    /// Stop serving and release the camera.
    pub async fn stop(mut self) -> std::io::Result<()> {
        if let Some(a) = self.announcer {
            a.stop().await;
        }
        // Finish any recording before the camera goes away.
        self.state.recorder.stop().await;
        let _ = self.shutdown.send(());
        // Let requests finish, but live views and event streams never do.
        let r = match tokio::time::timeout(std::time::Duration::from_secs(2), &mut self.task).await {
            Ok(r) => r.map_err(std::io::Error::other)?,
            Err(_) => {
                self.task.abort();
                Ok(())
            }
        };
        self.state.auth.flush();
        let service = self.state.service.clone();
        tokio::task::spawn_blocking(move || service.shutdown()).await.map_err(std::io::Error::other)?;
        r
    }
}
