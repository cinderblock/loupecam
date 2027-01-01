//! Where captures and recordings are saved: the server's own captures directory, a USB
//! stick, a network share, or memory.
//!
//! Each is a directory the operating system provides; this module only checks it and says
//! whether (and how much) can be saved there. On Linux the packaging mounts them:
//!
//! - **USB**: a udev rule automounts the stick. Files go in a `LoupeCam` folder on it.
//!   Presence is read from the mount table rather than by touching the directory, so
//!   checking doesn't keep an idle automount mounted (it unmounts itself when idle, which
//!   makes pulling the stick between captures safe). Free space is only measured when a
//!   stick appears and around saves, for the same reason.
//! - **Network**: a mounted share can stop answering at any time, and then anything that
//!   touches it blocks. So it's tested on a thread of its own, with a time limit.
//! - **Memory**: a RAM disk (tmpfs) with a size limit, so captures can't use all the RAM.

use crate::settings::StorageSettings;
use serde::{Deserialize, Serialize};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;
use tokio::sync::{oneshot, watch};

/// Folder on the stick that captures go into.
const USB_FOLDER: &str = "LoupeCam";
/// Space never used, so a recording can always be finished properly.
const RESERVE: u64 = 64 << 20;
/// RAM kept available when saving to memory. Developing and encoding a full-resolution
/// 16-bit still with its raw data peaked at 715 MiB.
const MEMORY_RESERVE: u64 = 800 << 20;
/// How long the network share may take to answer.
const NETWORK_LIMIT: Duration = Duration::from_secs(3);
const NETWORK_INTERVAL: Duration = Duration::from_secs(10);
/// How long saving to the network share may make no progress. Long enough for a file server
/// to wake its disks. Linux itself can keep trying for minutes.
const STALL_LIMIT: Duration = Duration::from_secs(30);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Location {
    /// The server's captures directory.
    Internal,
    Usb,
    Network,
    Memory,
}

impl Location {
    pub const ALL: [Location; 4] = [Location::Internal, Location::Usb, Location::Network, Location::Memory];

    /// For messages: "not enough space …".
    fn phrase(self) -> &'static str {
        match self {
            Location::Internal => "on this device",
            Location::Usb => "on the USB stick",
            Location::Network => "on the network share",
            Location::Memory => "in memory",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum State {
    Ready,
    /// No USB stick, or the RAM disk isn't mounted.
    Missing,
    /// The network share doesn't answer, or can't be written.
    Unreachable,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocationStatus {
    pub location: Location,
    pub state: State,
    /// Room for captures: free space less what's kept in reserve. `None` = unknown.
    pub free_bytes: Option<u64>,
}

/// The locations this server has (whether or not each is ready).
#[derive(Debug, Clone, PartialEq, Default, Serialize)]
pub struct StorageStatus {
    pub locations: Vec<LocationStatus>,
}

/// The directory of each location; `None` = this server doesn't have it.
#[derive(Debug, Clone, Default)]
pub struct Dirs {
    pub internal: Option<PathBuf>,
    /// Where a USB stick appears.
    pub usb: Option<PathBuf>,
    /// Where a network share is mounted.
    pub network: Option<PathBuf>,
    /// A RAM disk (Linux).
    pub memory: Option<PathBuf>,
}

impl Dirs {
    /// Where the Linux packaging automounts a USB stick.
    pub fn default_usb() -> Option<PathBuf> {
        cfg!(target_os = "linux").then(|| PathBuf::from("/media/loupecam/usb"))
    }

    fn get(&self, loc: Location) -> Option<&Path> {
        match loc {
            Location::Internal => self.internal.as_deref(),
            Location::Usb => self.usb.as_deref(),
            Location::Network => self.network.as_deref(),
            Location::Memory => self.memory.as_deref(),
        }
    }
}

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("{0}")]
    Unavailable(String),
    #[error("Not enough space {}", .0.phrase())]
    Full(Location),
}

/// Whether saving failed because there's no space left.
pub fn is_full(e: &anyhow::Error) -> bool {
    e.chain().any(|e| {
        matches!(e.downcast_ref::<Error>(), Some(Error::Full(_)))
            || e.downcast_ref::<io::Error>().is_some_and(|e| matches!(e.kind(), io::ErrorKind::StorageFull | io::ErrorKind::QuotaExceeded))
    })
}

/// Whether `e` was a problem with the files (rather than, say, the encoder).
pub fn is_io(e: &anyhow::Error) -> bool {
    e.chain().any(|e| e.is::<io::Error>())
}

/// `e` as a message that says where saving failed, if it was a problem with the files.
pub fn describe(e: &anyhow::Error, loc: Location) -> String {
    if is_io(e) { format!("can't save {}: {e:#}", loc.phrase()) } else { format!("{e:#}") }
}

/// Run work on files in `loc` off the async threads. If a network share stops answering, this
/// gives up on it, leaving the work behind to fail (or finish) whenever Linux lets it.
pub async fn file_work<T: Send + 'static>(loc: Location, f: impl FnOnce() -> T + Send + 'static) -> anyhow::Result<T> {
    let task = tokio::task::spawn_blocking(f);
    if loc != Location::Network {
        return Ok(task.await?);
    }
    match tokio::time::timeout(STALL_LIMIT, task).await {
        Ok(r) => Ok(r?),
        Err(_) => Err(io::Error::new(io::ErrorKind::TimedOut, "it stopped answering").into()),
    }
}

pub struct Storage {
    dirs: Dirs,
    pub status: watch::Sender<StorageStatus>,
    /// Held while the network share is tested. Contains the previous test if it's still
    /// waiting for the share, so that only one ever is.
    network_test: tokio::sync::Mutex<Option<oneshot::Receiver<io::Result<Option<u64>>>>>,
    reserve: AtomicU64,
}

impl Storage {
    /// Keeps the status up to date in the background. Must be called inside a tokio
    /// runtime.
    pub fn spawn(dirs: Dirs) -> Arc<Storage> {
        let locations = Location::ALL
            .into_iter()
            .filter(|l| dirs.get(*l).is_some())
            .map(|location| {
                let state = match location {
                    Location::Internal => State::Ready,
                    Location::Network => State::Unreachable,
                    Location::Usb | Location::Memory => State::Missing,
                };
                LocationStatus { location, state, free_bytes: None }
            })
            .collect();
        let s = Arc::new(Storage { dirs, status: watch::Sender::new(StorageStatus { locations }), network_test: Default::default(), reserve: AtomicU64::new(RESERVE) });
        let weak = Arc::downgrade(&s);
        tokio::spawn(async move {
            for tick in 0u64.. {
                let Some(s) = weak.upgrade() else { break };
                let _ = tokio::task::spawn_blocking(move || s.poll(tick.is_multiple_of(5))).await;
                tokio::time::sleep(Duration::from_secs(2)).await;
            }
        });
        if s.dirs.network.is_some() {
            let weak = Arc::downgrade(&s);
            tokio::spawn(async move {
                while let Some(s) = weak.upgrade() {
                    // Once it's known to work, just ask for the free space: that needs an
                    // answer from the file server without writing to its disks.
                    let write = s.state(Location::Network) != Some(State::Ready);
                    if let Err(e) = s.test_network(write).await
                        && !write
                    {
                        tracing::warn!("{e}");
                    }
                    drop(s);
                    tokio::time::sleep(NETWORK_INTERVAL).await;
                }
            });
        }
        s
    }

    fn poll(&self, measure: bool) {
        if let Some(dir) = &self.dirs.usb {
            let ready = present(dir);
            let was = self.state(Location::Usb) == Some(State::Ready);
            self.set(Location::Usb, if ready { State::Ready } else { State::Missing }, None);
            if ready && !was {
                self.room(Location::Usb);
            }
        }
        if let Some(dir) = &self.dirs.memory {
            self.set(Location::Memory, if ram_disk(dir) { State::Ready } else { State::Missing }, None);
        }
        if measure {
            self.room(Location::Internal);
            self.room(Location::Memory);
        }
    }

    /// Update a location's status. `free`: the newly measured room, if it was measured.
    fn set(&self, loc: Location, state: State, free: Option<Option<u64>>) {
        self.status.send_if_modified(|s| {
            let Some(l) = s.locations.iter_mut().find(|l| l.location == loc) else { return false };
            let free_bytes = match free {
                _ if state != State::Ready => None,
                Some(f) => f,
                None => l.free_bytes,
            };
            let new = LocationStatus { location: loc, state, free_bytes };
            let changed = *l != new;
            *l = new;
            changed
        });
    }

    /// The location's last known state; `None` if this server doesn't have it.
    pub fn state(&self, loc: Location) -> Option<State> {
        self.status.borrow().locations.iter().find(|l| l.location == loc).map(|l| l.state)
    }

    /// Where files in `loc` are.
    fn folder(&self, loc: Location) -> Option<PathBuf> {
        let dir = self.dirs.get(loc)?;
        Some(if loc == Location::Usb { dir.join(USB_FOLDER) } else { dir.to_path_buf() })
    }

    /// How much can be saved in `loc` now (also updating the status). `None` = can't tell.
    /// Blocks, for as long as the network share does.
    pub fn room(&self, loc: Location) -> Option<u64> {
        let room = self.measure(loc);
        if self.state(loc) == Some(State::Ready) {
            self.set(loc, State::Ready, Some(room));
        }
        room
    }

    fn measure(&self, loc: Location) -> Option<u64> {
        let dir = self.dirs.get(loc)?;
        // The captures directory is only created by the first capture.
        let dir = dir.ancestors().find(|p| p.exists())?;
        // Some file servers don't say, and report a size of zero.
        let fs = fs4::statvfs(dir).ok().filter(|s| s.total_space() > 0)?;
        let room = fs.available_space().saturating_sub(self.reserve.load(Ordering::Relaxed));
        Some(match mem_available() {
            Some(ram) if loc == Location::Memory => room.min(ram.saturating_sub(MEMORY_RESERVE)),
            _ => room,
        })
    }

    /// Fails if `loc` is known not to have room for `need` bytes.
    pub async fn check_room(self: &Arc<Self>, loc: Location, need: u64) -> Result<(), Error> {
        let room = if loc == Location::Network {
            // Measured by the test that just found it ready.
            self.status.borrow().locations.iter().find(|l| l.location == loc).and_then(|l| l.free_bytes)
        } else {
            let s = self.clone();
            tokio::task::spawn_blocking(move || s.room(loc)).await.unwrap_or_default()
        };
        if room.is_some_and(|r| r < need.max(1)) { Err(Error::Full(loc)) } else { Ok(()) }
    }

    /// Where to save a new capture or recording: `requested` if the request names a
    /// location, else the destination in the settings, or its fallback if that's not
    /// available.
    pub async fn target(self: &Arc<Self>, s: &StorageSettings, requested: Option<Location>) -> Result<(PathBuf, Location), Error> {
        let want = requested.unwrap_or(s.destination);
        let e = match self.ready(want).await {
            Ok(dir) => return Ok((dir, want)),
            Err(e) => e,
        };
        match requested {
            None => self.fallback(s, want).await.ok_or(e),
            Some(_) => Err(e),
        }
    }

    /// Where the settings say to save when `failed` doesn't work.
    pub async fn fallback(self: &Arc<Self>, s: &StorageSettings, failed: Location) -> Option<(PathBuf, Location)> {
        let loc = s.fallback.map(Location::from).filter(|l| *l != failed && matches!(failed, Location::Usb | Location::Network))?;
        self.ready(loc).await.ok().map(|dir| (dir, loc))
    }

    /// The folder for `loc`, if it can be saved to right now.
    async fn ready(self: &Arc<Self>, loc: Location) -> Result<PathBuf, Error> {
        let unavailable = |m: &str| Err(Error::Unavailable(m.into()));
        let Some(dir) = self.dirs.get(loc) else {
            return unavailable(match loc {
                Location::Internal => "This server has no storage of its own (--captures none)",
                Location::Usb => "USB storage isn't set up on this server (--usb-dir)",
                Location::Network => "No network share is set up on this server (--network-dir)",
                Location::Memory => "Saving to memory isn't set up on this server (--memory-dir)",
            });
        };
        match loc {
            Location::Internal => {}
            Location::Usb if present(dir) => {}
            Location::Usb => return unavailable("No USB stick: insert one, or change where captures are saved"),
            Location::Network => self.test_network(true).await.map_err(Error::Unavailable)?,
            Location::Memory if ram_disk(dir) => {}
            Location::Memory => return unavailable("Can't save to memory: its RAM disk isn't mounted"),
        }
        Ok(self.folder(loc).expect("has a directory"))
    }

    /// Every location that can be read now, with its folder.
    pub fn locations(&self) -> Vec<(Location, PathBuf)> {
        let ready = |l: &Location| match l {
            Location::Usb => self.dirs.usb.as_deref().is_some_and(present),
            l => self.state(*l) == Some(State::Ready),
        };
        Location::ALL.into_iter().filter(ready).filter_map(|l| Some((l, self.folder(l)?))).collect()
    }

    /// Settings that only make sense on another server (or the defaults, on one without
    /// storage of its own) are changed to something this one has.
    pub fn fit(&self, s: &mut StorageSettings) {
        if self.dirs.internal.is_none()
            && s.destination == Location::Internal
            && let Some(l) = [Location::Network, Location::Memory, Location::Usb].into_iter().find(|l| self.dirs.get(*l).is_some())
        {
            s.destination = l;
        }
    }

    /// Whether this server has every location `s` names.
    pub fn validate(&self, s: &StorageSettings) -> Result<(), String> {
        for l in [Some(s.destination), s.fallback.map(Location::from)].into_iter().flatten() {
            if self.dirs.get(l).is_none() {
                return Err(format!("this server isn't set up to save {}", l.phrase()));
            }
        }
        Ok(())
    }

    /// Check that the network share answers (and, with `write`, can be saved to), giving up
    /// after a few seconds.
    pub async fn test_network(self: &Arc<Self>, write: bool) -> Result<(), String> {
        let me = self.clone();
        // In a task, so that a caller that goes away doesn't abandon the test half way.
        let task = tokio::spawn(async move {
            let mut pending = me.network_test.lock().await;
            let deadline = tokio::time::Instant::now() + NETWORK_LIMIT;
            let r = me.run_network_test(&mut pending, write, deadline).await;
            match r {
                Ok(room) => {
                    me.set(Location::Network, State::Ready, Some(room));
                    Ok(())
                }
                Err(e) => {
                    me.set(Location::Network, State::Unreachable, None);
                    Err(format!("Can't reach the network share: {e}"))
                }
            }
        });
        task.await.unwrap_or_else(|e| Err(e.to_string()))
    }

    async fn run_network_test(
        self: &Arc<Self>,
        pending: &mut Option<oneshot::Receiver<io::Result<Option<u64>>>>,
        write: bool,
        deadline: tokio::time::Instant,
    ) -> Result<Option<u64>, String> {
        let silent = || Err("it isn't answering".to_string());
        // A test that got stuck has to come back before another can start. It has had its
        // time already, so don't keep anyone waiting for it again.
        if pending.as_mut().is_some_and(|rx| matches!(rx.try_recv(), Err(oneshot::error::TryRecvError::Empty))) {
            return silent();
        }
        *pending = None;
        let (tx, mut rx) = oneshot::channel();
        let me = self.clone();
        // Not a tokio blocking task: the runtime waits for those when shutting down.
        std::thread::Builder::new()
            .name("network-share-test".into())
            .spawn(move || tx.send(me.touch_network(write)))
            .map_err(|e| e.to_string())?;
        match tokio::time::timeout_at(deadline, &mut rx).await {
            Ok(Ok(r)) => r.map_err(|e| e.to_string()),
            Ok(Err(e)) => Err(e.to_string()),
            Err(_) => {
                *pending = Some(rx);
                silent()
            }
        }
    }

    fn touch_network(&self, write: bool) -> io::Result<Option<u64>> {
        let dir = self.dirs.network.as_deref().ok_or(io::ErrorKind::NotFound)?;
        // Mounts it, if it's an automount.
        std::fs::metadata(dir)?;
        if !mounted(dir) {
            // Saving would put files in the empty directory it mounts on.
            return Err(io::Error::other("it isn't mounted"));
        }
        if write {
            let path = dir.join(test_file_name());
            let r = std::fs::File::create(&path).and_then(|mut f| {
                f.write_all(b"LoupeCam is checking that it can save here.\n")?;
                f.sync_all()
            });
            let _ = std::fs::remove_file(&path);
            r?;
        }
        Ok(self.measure(Location::Network))
    }

    /// Pretend that nothing has any room left.
    #[cfg(test)]
    pub(crate) fn fill(&self) {
        self.reserve.store(u64::MAX, Ordering::Relaxed);
    }
}

fn test_file_name() -> String {
    format!(".loupecam-test-{}", std::process::id())
}

/// Whether something is mounted on `dir`, or would be when it's used (Linux); or whether
/// `dir` exists (elsewhere: e.g. a drive letter's folder on Windows).
fn present(dir: &Path) -> bool {
    #[cfg(target_os = "linux")]
    {
        mountinfo().is_some_and(|m| !mounts_at(&m, dir).is_empty())
    }
    #[cfg(not(target_os = "linux"))]
    {
        dir.is_dir()
    }
}

/// Like [`present`], but an automount that hasn't mounted anything doesn't count.
fn mounted(dir: &Path) -> bool {
    #[cfg(target_os = "linux")]
    {
        mountinfo().is_some_and(|m| mounts_at(&m, dir).iter().any(|t| *t != "autofs"))
    }
    #[cfg(not(target_os = "linux"))]
    {
        dir.is_dir()
    }
}

/// Whether `dir` is on a RAM disk, which limits how much RAM files can use.
fn ram_disk(dir: &Path) -> bool {
    #[cfg(target_os = "linux")]
    {
        dir.is_dir() && mountinfo().is_some_and(|m| fs_type(&m, dir) == Some("tmpfs"))
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = dir;
        false
    }
}

#[cfg(target_os = "linux")]
fn mountinfo() -> Option<String> {
    std::fs::read_to_string("/proc/self/mountinfo").ok()
}

/// RAM that can be used without swapping.
fn mem_available() -> Option<u64> {
    #[cfg(target_os = "linux")]
    {
        parse_mem_available(&std::fs::read_to_string("/proc/meminfo").ok()?)
    }
    #[cfg(not(target_os = "linux"))]
    {
        None
    }
}

#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn parse_mem_available(meminfo: &str) -> Option<u64> {
    let kb = meminfo.lines().find_map(|l| l.strip_prefix("MemAvailable:"))?;
    kb.trim().trim_end_matches("kB").trim().parse::<u64>().ok().map(|kb| kb * 1024)
}

/// `/proc/self/mountinfo` text as (mount point, file system type), oldest first.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn mounts(mountinfo: &str) -> impl Iterator<Item = (String, &str)> {
    mountinfo.lines().filter_map(|l| {
        let (mount, fs) = l.split_once(" - ")?;
        Some((unescape(mount.split(' ').nth(4)?), fs.split(' ').next()?))
    })
}

/// The types of the file systems mounted at exactly `dir` (an automount is "autofs").
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn mounts_at<'a>(mountinfo: &'a str, dir: &Path) -> Vec<&'a str> {
    mounts(mountinfo).filter(|(at, _)| Path::new(at) == dir).map(|(_, t)| t).collect()
}

/// The type of the file system `dir` is on.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn fs_type<'a>(mountinfo: &'a str, dir: &Path) -> Option<&'a str> {
    // The innermost mount, and the last one made there.
    mounts(mountinfo).filter(|(at, _)| dir.starts_with(at)).max_by_key(|(at, _)| Path::new(at).components().count()).map(|(_, t)| t)
}

/// Mount points in mountinfo escape space, tab, newline and backslash as `\ooo`.
fn unescape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut it = s.chars().peekable();
    while let Some(c) = it.next() {
        if c == '\\' {
            let oct: String = it.clone().take(3).collect();
            if oct.len() == 3
                && let Ok(v) = u8::from_str_radix(&oct, 8)
            {
                out.push(v as char);
                it.nth(2);
                continue;
            }
        }
        out.push(c);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::settings::Fallback;

    const MOUNTINFO: &str = "22 1 179:2 / / rw,noatime shared:1 - ext4 /dev/root rw\n\
        41 22 0:38 / /media/loupecam/usb rw,relatime shared:20 - autofs systemd-1 rw,fd=50\n\
        42 22 0:39 / /media/loupecam/network rw,relatime shared:21 - autofs systemd-1 rw,fd=51\n\
        43 42 0:40 / /media/loupecam/network rw,relatime shared:22 - cifs //nas/loupecam rw\n\
        44 22 0:41 / /media/loupecam/memory rw,relatime shared:23 - tmpfs tmpfs rw,size=2000000k\n\
        52 22 8:1 / /media/My\\040Stick rw - vfat /dev/sda1 rw\n";

    #[test]
    fn finds_mounts() {
        let at = |d: &str| mounts_at(MOUNTINFO, Path::new(d));
        assert_eq!(at("/media/loupecam/usb"), ["autofs"]);
        assert_eq!(at("/media/loupecam/usb/"), ["autofs"]);
        assert_eq!(at("/media/loupecam/network"), ["autofs", "cifs"]);
        assert_eq!(at("/media/My Stick"), ["vfat"]);
        assert!(at("/media/loupecam").is_empty());
        let on = |d: &str| fs_type(MOUNTINFO, Path::new(d));
        assert_eq!(on("/media/loupecam/memory"), Some("tmpfs"));
        assert_eq!(on("/media/loupecam/memory/sub"), Some("tmpfs"));
        assert_eq!(on("/media/loupecam/memory2"), Some("ext4"));
        assert_eq!(on("/media/loupecam/network"), Some("cifs"));
    }

    #[test]
    fn reads_available_memory() {
        assert_eq!(parse_mem_available("MemTotal:  4000000 kB\nMemAvailable:    2048 kB\n"), Some(2 << 20));
        assert_eq!(parse_mem_available("MemTotal: 1 kB\n"), None);
    }

    fn to(destination: Location, fallback: Option<Fallback>) -> StorageSettings {
        StorageSettings { destination, fallback }
    }

    #[tokio::test]
    async fn targets() {
        let tmp = std::env::temp_dir().join(format!("loupecam-storage-{}", std::process::id()));
        let internal = || Some(tmp.clone());
        let none = Storage::spawn(Dirs { internal: internal(), ..Dirs::default() });
        let usb_only = to(Location::Usb, None);
        let usb_or_here = to(Location::Usb, Some(Fallback::Internal));
        assert_eq!(none.target(&usb_or_here, None).await.unwrap().1, Location::Internal);
        assert!(none.target(&usb_only, None).await.unwrap_err().to_string().contains("isn't set up"));
        assert!(none.validate(&to(Location::Internal, None)).is_ok());
        assert!(none.validate(&usb_or_here).is_err());

        let missing = Storage::spawn(Dirs { internal: internal(), usb: Some(tmp.join("no-such-stick")), ..Dirs::default() });
        assert_eq!(missing.target(&to(Location::Internal, None), None).await.unwrap().1, Location::Internal);
        assert_eq!(missing.target(&usb_or_here, None).await.unwrap().1, Location::Internal);
        assert!(missing.target(&usb_only, None).await.unwrap_err().to_string().contains("No USB stick"));
        assert_eq!(missing.locations().len(), 1);
        // A request can override the setting, and then there's no fallback.
        assert_eq!(missing.target(&usb_only, Some(Location::Internal)).await.unwrap().1, Location::Internal);
        assert!(missing.target(&usb_or_here, Some(Location::Usb)).await.is_err());

        // Space.
        missing.check_room(Location::Internal, 1).await.unwrap();
        assert!(matches!(missing.check_room(Location::Internal, u64::MAX).await, Err(Error::Full(Location::Internal))));
        missing.fill();
        assert!(missing.check_room(Location::Internal, 0).await.is_err());
    }

    #[tokio::test]
    async fn without_internal_storage() {
        let s = Storage::spawn(Dirs { network: Some("/no/such/share".into()), ..Dirs::default() });
        let mut settings = StorageSettings::default();
        assert!(s.target(&settings, None).await.unwrap_err().to_string().contains("no storage of its own"));
        s.fit(&mut settings);
        assert_eq!(settings.destination, Location::Network);
        assert!(s.target(&settings, None).await.unwrap_err().to_string().contains("Can't reach the network share"));
        assert_eq!(s.state(Location::Network), Some(State::Unreachable));
    }

    /// `/dev/shm` is a mounted tmpfs on any Linux, so it can stand in for a RAM disk and
    /// (being a mount point) for a share.
    #[cfg(target_os = "linux")]
    #[tokio::test]
    async fn memory() {
        let on_disk = Storage::spawn(Dirs { memory: Some("/".into()), ..Dirs::default() });
        assert!(on_disk.target(&to(Location::Memory, None), None).await.is_err(), "a directory on a disk isn't memory");
        let s = Storage::spawn(Dirs { memory: Some("/dev/shm".into()), ..Dirs::default() });
        assert_eq!(s.target(&to(Location::Memory, None), None).await.unwrap().0, Path::new("/dev/shm"));
        let ram = mem_available().unwrap().saturating_sub(MEMORY_RESERVE);
        assert!(s.room(Location::Memory).unwrap() <= ram + (256 << 20), "limited by the available RAM");
    }

    /// Opening a FIFO blocks until something reads it, much as a dead file server blocks.
    #[cfg(target_os = "linux")]
    #[tokio::test(flavor = "multi_thread")]
    async fn network_share_that_stops_answering() {
        let dir = Path::new("/dev/shm");
        let fifo = dir.join(test_file_name());
        let s = Storage::spawn(Dirs { network: Some(dir.into()), memory: Some(dir.into()), ..Dirs::default() });
        let settings = to(Location::Network, Some(Fallback::Memory));
        assert_eq!(s.target(&settings, None).await.unwrap().1, Location::Network);
        assert!(!fifo.exists(), "the test file is removed");
        assert!(s.status.borrow().locations[0].free_bytes.is_some());

        assert!(std::process::Command::new("mkfifo").arg(&fifo).status().unwrap().success());
        let t0 = std::time::Instant::now();
        assert_eq!(s.target(&settings, None).await.unwrap().1, Location::Memory, "falls back");
        assert!(t0.elapsed() >= NETWORK_LIMIT && t0.elapsed() < NETWORK_LIMIT * 2);
        assert_eq!(s.state(Location::Network), Some(State::Unreachable));
        assert!(!s.locations().iter().any(|(l, _)| *l == Location::Network), "not listed");
        // Still stuck: no second test starts, and nobody waits for the first one again.
        let t0 = std::time::Instant::now();
        assert!(s.test_network(false).await.is_err());
        assert!(t0.elapsed() < NETWORK_LIMIT / 2);

        // It comes back: the stuck test finishes, and the next one works.
        let reader = std::thread::spawn(move || std::fs::read(fifo));
        reader.join().unwrap().unwrap();
        while s.test_network(true).await.is_err() {
            assert!(t0.elapsed() < NETWORK_LIMIT, "never recovered");
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        assert_eq!(s.target(&settings, None).await.unwrap().1, Location::Network);
    }
}
