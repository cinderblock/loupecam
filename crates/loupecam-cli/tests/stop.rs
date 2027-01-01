//! `loupecam serve` stops cleanly when a service manager asks it to.
#![cfg(unix)]

use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpStream;
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

/// The server, killed if the test fails before it has stopped.
struct Running(Child);

impl Drop for Running {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

#[test]
fn sigterm_stops_cleanly_with_a_viewer_connected() {
    let captures = std::env::temp_dir().join(format!("loupecam-stop-{}", std::process::id()));
    let server = Command::new(env!("CARGO_BIN_EXE_loupecam"))
        .args(["serve", "--simulate-camera", "--listen", "127.0.0.1:0", "--usb-dir", "none"])
        .args(["--no-persist", "--no-mdns", "--no-update-check", "--captures"])
        .arg(&captures)
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut server = Running(server);
    let mut out = BufReader::new(server.0.stdout.take().unwrap()).lines();
    let line = out.next().unwrap().unwrap();
    let addr = line.split("http://").nth(1).unwrap().split_whitespace().next().unwrap().to_string();

    // A live view, which never ends by itself.
    let mut viewer = TcpStream::connect(&addr).unwrap();
    viewer.set_read_timeout(Some(Duration::from_secs(10))).unwrap();
    write!(viewer, "GET /stream.mjpg HTTP/1.1\r\nHost: {addr}\r\n\r\n").unwrap();
    let mut start = [0; 12];
    viewer.read_exact(&mut start).unwrap();
    assert_eq!(&start, b"HTTP/1.1 200");

    let asked = Instant::now();
    assert!(Command::new("kill").args(["-TERM", &server.0.id().to_string()]).status().unwrap().success());
    let status = loop {
        if let Some(status) = server.0.try_wait().unwrap() {
            break status;
        }
        assert!(asked.elapsed() < Duration::from_secs(10), "still running after 10 s");
        std::thread::sleep(Duration::from_millis(50));
    };
    // Killed by the signal, it would have no exit code, and a recording would be cut short.
    assert_eq!(status.code(), Some(0));
    assert_eq!(out.next().unwrap().unwrap(), "shutting down");
}
