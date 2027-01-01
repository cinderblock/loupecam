# LoupeCam: choose where captures go

Status: **built and tested in VMs**, not yet on a Raspberry Pi.

## Goal

Let the user choose where captures and recordings are saved: this device, a USB stick, a network share, or memory until someone downloads them. It must work on a Raspberry Pi with no storage of its own, and running out of space must never crash the server or damage a recording.

## Decisions already made (don't re-ask)

- The destination is user configurable. (User, 2026-12-25)
- Approved as recommended (User, 2026-12-31): the share's address is set at install or in the boot image, not in the web UI; operators may switch destination and delete files in memory; when the share is unreachable, the default is to stop and say so.

Assumed, not confirmed by the user: a Pi 5 or CM5 with 4 GB of RAM that boots over the network.

## What the user sees

**Save to** (web UI → Capture, and the kiosk's Settings) lists only the destinations this server has:

| Choice | Line underneath |
|---|---|
| This device | `12.4 GB free` |
| USB stick | `28 GB free`, or `No USB stick` |
| Network share | `1.2 TB free`, or `Can't reach the network share` |
| Memory | `1.9 GB free, about 21 min of video. Files are lost when this device restarts or loses power: download them first.` |

**If it's not available** (USB and network only) has two choices: *Stop and tell me*, or *Save to memory* (*Save on this device* on a server with its own storage). Together these replace today's "USB when inserted" and "USB stick only".

When space runs out:

- **Recording:** stops by itself and finishes the file properly. The message is `Recording stopped: memory is full. Everything up to here is saved.`
- **Still:** refused before the photo is taken, with `Not enough space`.
- LoupeCam never deletes old files to make room.

The gallery shows files from every available destination, labelled, as it already does for USB.

## Design

### Settings

`storage.usb` is replaced by:

```json
"storage": { "destination": "network", "fallback": "memory" }
```

`destination` is `internal`, `usb`, `network` or `memory`. `fallback` is `null`, `internal` or `memory`.

| Old `storage.usb` | New |
|---|---|
| `off` | `internal`, no fallback |
| `whenAvailable` | `usb`, fallback `internal` |
| `always` | `usb`, no fallback |

Old settings files are converted once, on load. This is essential: `StorageSettings` rejects unknown fields, and `load_settings` responds to a rejected file by resetting *every* setting to its default. The API stops accepting `storage.usb`, which is a breaking change for scripts and goes in the release notes.

### Destinations

`Location` gains `Network` and `Memory`. Each destination is a folder the operating system provides; LoupeCam only checks it and writes to it.

| Destination | Folder on Linux | Option |
|---|---|---|
| This device | `/var/lib/loupecam/captures` | `--captures` (new: `none` hides it, for diskless devices) |
| USB stick | `/media/loupecam/usb` | `--usb-dir` |
| Network share | `/media/loupecam/network` | `--network-dir` (new) |
| Memory | `/media/loupecam/memory` | `--memory-dir` (new) |

All of these are paths the service's sandbox already lets it write to.

### Network share

**The operating system mounts the share, not LoupeCam.** The server runs without root in a sandbox and can't mount anything, and this keeps the share's password out of LoupeCam. The installer sets it up with `--share //nas/loupecam` (SMB) or `--share nas:/loupecam` (NFS), writing a systemd mount and automount, plus a credentials file only root can read. A network boot image can contain the same files.

The hard part is a file server that stops answering:

- **"Mounted" doesn't mean "reachable".** The USB check looks for a mount, and an automount always looks mounted. The network share instead gets a small write test when it first appears and just before each save, on its own thread with a 3 s limit. In between, it is only asked for its free space every 10 s: that needs an answer from the file server too, without writing to its disks all day. If a test hangs, the share is marked unreachable and no second test starts until the first returns.
- **Listing must not hang the gallery.** An unreachable share is skipped, and the gallery says so.
- **Mount with a time limit** (`soft`), so a dead server produces an error instead of blocking forever.
- **Confirm before saying "Saved".** Stills are written with `std::fs::write` and never synced today. They need a sync before success is reported, because network errors can surface that late.
- **A still that fails to save** goes to the fallback, since the image is still in memory. With no fallback, the error is shown.
- **A recording that loses its share** stops with an error. The file is fragmented MP4, synced every 5 s, so what reached the share should still play. It doesn't continue in a second file (see Not included).

### Memory

A dedicated RAM disk (`tmpfs`), mounted by systemd at `/media/loupecam/memory` and sized at 50% of RAM (about 2 GB on a 4 GB board). It is a separate mount so that:

- the kernel enforces the size limit even if LoupeCam has a bug;
- files survive a LoupeCam restart or update, though not a reboot or power loss.

The installer adds it only when asked (`--memory-captures`). It isn't offered on Windows or macOS.

### Space checks

One function serves every destination: free space on the target, minus a reserve.

| Check | Reserve |
|---|---|
| Free space, any destination | 64 MB, enough to finish a recording cleanly |
| Available RAM (`MemAvailable`), when saving to memory | 800 MB |

The 800 MB covers the heaviest thing measured so far: saving a 16-bit PNG plus raw peaked at 715 MiB (about 750 MB) on Windows with the simulated camera. Repeat that on a Pi before fixing the number. Without this check, a RAM disk with room left could still starve the system.

- **Stills:** checked before the frame is taken, using the uncompressed size as the estimate: 54 MB for 8-bit, 109 MB for 16-bit, plus 36 MB for raw.
- **Video:** checked every second. The highest preset (12 Mb/s) writes about 1.5 MB between checks.
- **Timelapse with stills:** each still is checked like a normal one.

### API

- `GET /api/storage` and the `storage` WebSocket message become `{ "locations": [{ "location", "state": "ready" | "missing" | "unreachable", "freeBytes" }] }`.
- The recording status gains `endedBy`: `user`, `full` or `error`, so a full destination isn't reported as a failure.
- `?location=` on captures and `location` on recordings accept the new names.
- Out of space returns `507 Insufficient Storage`.

### Permissions

Changing **Save to** and deleting captures both need the admin role today, and the kiosk uses an operator key. On a protected server, the person at the microscope could fill the memory and be unable to clear it. Operators may choose among the destinations the server already has, and may delete files in *memory* only. Everything else stays admin-only.

## Related: settings on a diskless device

Not part of this change, but needed before a diskless device is usable. Settings, calibration and passwords live in `/var/lib/loupecam`. In RAM they vanish at every reboot, which would also forget the chosen destination and reopen first-run setup to anyone on the network. Recommended: a separate small share for that folder, readable only by the device. Don't use the captures share for it, because the folder holds password hashes.

## Not included

- Entering the share's address or password in the web UI. It would need a helper running as root.
- Continuing an interrupted recording in a second file.
- Copying files from memory to USB or the share later.
- Software H.264 in the release builds. Without it, a Pi 5 or CM5 can't record video at all, to any destination.

## Steps

- [x] Settings: new fields, conversion of old files, tests.
- [x] Destinations and space checks: four locations, `endedBy`, sync on stills.
- [x] Network share test and failure handling.
- [x] Web UI and kiosk: **Save to**, fallback, free space, permissions.
- [x] Packaging: `--share`, `--memory-captures`, mounts, README.
- [x] Stop cleanly on SIGTERM, so a reboot or update finishes the recording.
- [ ] Test on a Raspberry Pi 5: a real camera, the kiosk's touchscreen, pulling the network cable, and the memory use behind the 800 MB reserve.

## Findings

Measured in two virtual machines (Ubuntu 26.04, 4 GB of RAM, simulated camera, set up by `install.sh`), one with an SMB share and one with NFS. "Frozen" means the file server was paused, as if its cable had been pulled.

- **Frozen share, still:** refused after 3.0 s with `Can't reach the network share: it isn't answering`. With a fallback to memory, the next still saves there in 1.3 s. The live view stays at 54 fps and the gallery answers in under 1 ms. The share is used again about 10 s after it's back.
- **Frozen share, recording:** gives up after 30 s on both (`STALL_LIMIT`). Linux alone took over 64 s on NFS. What's on the share plays up to the last completed part: 120 of 239 frames in one SMB run.
- **Memory full, recording:** ends by itself with `endedBy: "full"`, and all 421 frames play. Stills and recordings are then refused with `507 Not enough space in memory`. Nothing was killed for lack of memory. Files survive a restart of the service.
- **Stopping the service cut recordings short**, on every destination, and always had: LoupeCam only handled Ctrl-C, and systemd sends SIGTERM. A reboot 4 s into a recording left 60 frames and no `recording finished` in the log. Fixed: the same test now keeps the whole recording (123 frames logged, 123 in the file). With a live view open, stopping takes 2 s, because those requests never end by themselves.
- The software encoder skips a frame now and then, so a file can have one or two frames fewer than `frames` says.
- The kiosk example, built without optimization, fell seconds behind the server because it decodes the preview on the thread that reads messages. Release builds keep up here; check on a Pi.
