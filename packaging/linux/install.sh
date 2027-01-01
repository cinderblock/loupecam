#!/bin/sh
# Install (or upgrade) LoupeCam as a systemd service on Linux, e.g. a Raspberry Pi.
#
#   curl -fsSL https://raw.githubusercontent.com/cinderblock/loupecam/master/packaging/linux/install.sh | sudo sh
#   sudo sh install.sh [--version v0.2.0] [--binary ./loupecam] [--listen 0.0.0.0:8080]
#                      [--setup-code [CODE]] [--kiosk [--rotate 180] [--no-browser]]
#                      [--share //nas/loupecam [--share-credentials FILE]] [--memory-captures]
#
# Downloads the release binary for this machine (checked against the release's
# SHA256SUMS), installs it to /opt/loupecam, adds the camera udev rule, a `loupecam`
# system user and the loupecam.service unit, and starts it. The first browser to
# connect then runs setup, choosing how the server is secured; with --setup-code,
# setup asks for a code (random unless given). Re-running upgrades the binary and
# unit; /etc/loupecam/loupecam.env (listen address and so on) is kept.
#
# --kiosk also runs the touchscreen UI on the attached display (loupecam-kiosk.service,
# on tty1 instead of the console login), installing cage and Chromium for casts it
# can't show natively unless --no-browser. Its settings: /etc/loupecam/kiosk.env.
#
# --share offers a network share as a place to save captures: //server/share (SMB) or
# server:/path (NFS). For SMB it asks for the user name and password, or reads them from
# the --share-credentials file ("username=…" and "password=…" lines, see mount.cifs(8)).
# --memory-captures offers a RAM disk, of up to half the RAM, whose files are lost at
# power-off. Choose between the places in the web UI (Capture, Save to).
set -eu

REPO=cinderblock/loupecam
RAW="https://raw.githubusercontent.com/$REPO/master/packaging/linux"
PREFIX=/opt/loupecam
ENV_FILE=/etc/loupecam/loupecam.env
KIOSK_ENV=/etc/loupecam/kiosk.env

version=latest
binary=
listen=0.0.0.0:80
setup_code=
kiosk=0
rotate=0
browser=1
share=
share_credentials=
memory=0

usage() { sed -n '2,25s/^# \{0,1\}//p' "$0"; exit "${1:-0}"; }

while [ $# -gt 0 ]; do
	case "$1" in
	--version) version=$2; shift 2 ;;
	--binary) binary=$2; shift 2 ;;
	--listen) listen=$2; shift 2 ;;
	--setup-code)
		# The code is optional: a random one unless the next argument is a value.
		case "${2:-}" in
		"" | --*) setup_code=random; shift ;;
		*) setup_code=$2; shift 2 ;;
		esac
		;;
	--kiosk) kiosk=1; shift ;;
	--rotate) rotate=$2; shift 2 ;;
	--no-browser) browser=0; shift ;;
	--share) share=$2; shift 2 ;;
	--share-credentials) share_credentials=$2; shift 2 ;;
	--memory-captures) memory=1; shift ;;
	-h | --help) usage ;;
	*) echo "unknown option: $1" >&2; usage 2 >&2 ;;
	esac
done

case "$share" in
"") ;;
//?*/?*) share_type=cifs ;;
/* | -*) echo "--share: expected //server/share (SMB) or server:/path (NFS), not $share" >&2; exit 2 ;;
?*:/*) share_type=nfs ;;
*) echo "--share: expected //server/share (SMB) or server:/path (NFS), not $share" >&2; exit 2 ;;
esac

[ "$(id -u)" -eq 0 ] || { echo "run as root (sudo)" >&2; exit 1; }
command -v systemctl >/dev/null || { echo "systemd is required" >&2; exit 1; }

case "$(uname -m)" in
aarch64 | arm64) target=aarch64-unknown-linux-musl ;;
x86_64 | amd64) target=x86_64-unknown-linux-musl ;;
*) echo "no LoupeCam build for $(uname -m)" >&2; exit 1 ;;
esac

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

fetch() { curl -fsSL --retry 3 -o "$2" "$1"; }

# Packaging files: next to this script when run from a checkout, else from GitHub.
case "$0" in
*install.sh) here=$(dirname "$0") ;;
*) here=/nonexistent ;; # piped into sh
esac
packaged() {
	if [ -f "$here/$1" ]; then cp "$here/$1" "$tmp/$1"; else fetch "$RAW/$1" "$tmp/$1"; fi
}
packaged loupecam.service
packaged 99-loupecam.rules
packaged 99-loupecam-usb.rules
if [ "$kiosk" = 1 ]; then
	packaged loupecam-kiosk.service
	packaged 99-loupecam-kiosk.rules
fi

if [ -n "$binary" ]; then
	cp "$binary" "$tmp/loupecam"
else
	if [ "$version" = latest ]; then
		base="https://github.com/$REPO/releases/latest/download"
	else
		base="https://github.com/$REPO/releases/download/$version"
	fi
	asset="loupecam-$target"
	echo "Downloading $asset ($version)"
	fetch "$base/$asset" "$tmp/$asset"
	fetch "$base/SHA256SUMS" "$tmp/SHA256SUMS"
	(cd "$tmp" && grep " \*\{0,1\}$asset\$" SHA256SUMS | sha256sum -c -) || {
		echo "checksum mismatch for $asset" >&2
		exit 1
	}
	mv "$tmp/$asset" "$tmp/loupecam"
fi
chmod 755 "$tmp/loupecam"
"$tmp/loupecam" --version
if [ -n "$share" ] || [ "$memory" = 1 ]; then
	"$tmp/loupecam" serve --help | grep -q -- --network-dir || {
		echo "--share and --memory-captures need a newer LoupeCam than this" >&2
		exit 1
	}
fi

# The camera is reached through the plugdev group (see 99-loupecam.rules).
getent group plugdev >/dev/null || groupadd --system plugdev
if ! id loupecam >/dev/null 2>&1; then
	useradd --system --user-group --groups plugdev --home-dir /var/lib/loupecam \
		--no-create-home --shell /usr/sbin/nologin --comment LoupeCam loupecam
fi

# The service owns its install directory so it can update itself in place.
install -d -o loupecam -g loupecam -m 755 "$PREFIX"
install -o loupecam -g loupecam -m 755 "$tmp/loupecam" "$PREFIX/loupecam.new"
mv -f "$PREFIX/loupecam.new" "$PREFIX/loupecam"
ln -sf "$PREFIX/loupecam" /usr/local/bin/loupecam

install -m 644 "$tmp/99-loupecam.rules" /etc/udev/rules.d/99-loupecam.rules
# USB sticks for captures (see 99-loupecam-usb.rules).
install -d -m 755 /media/loupecam /media/loupecam/usb
install -m 644 "$tmp/99-loupecam-usb.rules" /etc/udev/rules.d/99-loupecam-usb.rules
udevadm control --reload
udevadm trigger --subsystem-match=usb --attr-match=idVendor=0547
udevadm trigger --subsystem-match=block --property-match=ID_BUS=usb --action=add

install -m 644 "$tmp/loupecam.service" /etc/systemd/system/loupecam.service

if [ "$setup_code" = random ]; then
	# The server's code alphabet: no 0/O or 1/I.
	setup_code=$(LC_ALL=C tr -dc 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789' </dev/urandom | head -c 8)
	setup_code="$(echo "$setup_code" | cut -c1-4)-$(echo "$setup_code" | cut -c5-8)"
fi

if [ ! -f "$ENV_FILE" ]; then
	install -d -m 755 /etc/loupecam
	(
		umask 027
		cat >"$ENV_FILE" <<CONF
# LoupeCam service settings. Apply with: sudo systemctl restart loupecam

# Address and port to serve on.
LOUPECAM_LISTEN=$listen

# First-run setup (in the browser) chooses how the server is secured. With a setup
# code, setup asks for it, so only someone who can read this file (or the service
# log) can do it. Commented out, the first browser to connect runs setup.
#LOUPECAM_SETUP_CODE=

# Where captures go. \`none\` on a device with no storage of its own. A network share and
# a RAM disk are added by install.sh (--share, --memory-captures).
#LOUPECAM_CAPTURES=/var/lib/loupecam/captures

# Extra arguments to \`loupecam serve\`, e.g. --mdns-name "Bench scope"
LOUPECAM_ARGS=
CONF
	)
	chgrp loupecam "$ENV_FILE"
	echo "Created $ENV_FILE"
fi
if [ -n "$setup_code" ]; then
	if grep -q '^#*LOUPECAM_SETUP_CODE=' "$ENV_FILE"; then
		sed -i "s/^#*LOUPECAM_SETUP_CODE=.*/LOUPECAM_SETUP_CODE=$setup_code/" "$ENV_FILE"
	else
		echo "LOUPECAM_SETUP_CODE=$setup_code" >>"$ENV_FILE"
	fi
fi
# The kiosk reaches the server with its own operator key, which works at every access
# level. Both services read this file.
if [ "$kiosk" = 1 ] && ! grep -q '^LOUPECAM_KIOSK_KEY=' "$ENV_FILE"; then
	echo "LOUPECAM_KIOSK_KEY=$(od -An -tx1 -N24 /dev/urandom | tr -d ' \n')" >>"$ENV_FILE"
fi

# Set a variable in the service's settings.
set_env() {
	sed -i "/^#*$1=/d" "$ENV_FILE"
	echo "$1=$2" >>"$ENV_FILE"
}

if [ "$memory" = 1 ]; then
	# A mount of its own, so captures can't use more RAM than this, and they survive
	# restarts and updates of LoupeCam.
	install -d -m 755 /media/loupecam/memory
	cat >/etc/systemd/system/media-loupecam-memory.mount <<UNIT
# Installed by LoupeCam's install.sh --memory-captures.
[Unit]
Description=RAM disk for LoupeCam captures

[Mount]
What=tmpfs
Where=/media/loupecam/memory
Type=tmpfs
Options=size=50%,mode=0755,uid=$(id -u loupecam),gid=$(id -g loupecam),noexec,nosuid,nodev

[Install]
WantedBy=local-fs.target
UNIT
	set_env LOUPECAM_MEMORY_DIR /media/loupecam/memory
	systemctl daemon-reload
	# Does nothing if it's mounted already: restarting it would lose its files.
	systemctl enable --now media-loupecam-memory.mount
fi

if [ -n "$share" ]; then
	if [ "$share_type" = cifs ]; then helper=mount.cifs package=cifs-utils; else helper=mount.nfs package=nfs-common; fi
	if ! command -v "$helper" >/dev/null; then
		command -v apt-get >/dev/null || { echo "$helper is needed for --share; install it and try again" >&2; exit 1; }
		echo "Installing $package"
		apt-get install -y --no-install-recommends "$package" >/dev/null
	fi
	# The time limits make a file server that has gone away an error, not a hang.
	options=noexec,nosuid,nodev,noatime,soft
	if [ "$share_type" = cifs ]; then
		cred=/etc/loupecam/share.cred
		if [ -n "$share_credentials" ]; then
			install -m 600 "$share_credentials" "$cred"
		elif [ ! -f "$cred" ]; then
			# This script may itself be stdin (curl | sh), so ask on the terminal.
			if ! (: </dev/tty) 2>/dev/null; then
				echo "give the share's user name and password with --share-credentials FILE" >&2
				exit 1
			fi
			printf 'User name for %s: ' "$share" >/dev/tty
			read -r share_user </dev/tty
			printf 'Password: ' >/dev/tty
			stty -echo </dev/tty
			read -r share_password </dev/tty || true
			stty echo </dev/tty
			echo >/dev/tty
			(
				umask 077
				printf 'username=%s\npassword=%s\n' "$share_user" "$share_password" >"$cred"
			)
		fi
		options="$options,credentials=$cred,uid=$(id -u loupecam),gid=$(id -g loupecam),file_mode=0644,dir_mode=0755,echo_interval=5"
	else
		options="$options,timeo=50,retrans=2"
	fi
	# The automount's directory. Once it's active, this path is the share.
	[ -d /media/loupecam/network ] || install -d -m 755 /media/loupecam/network
	cat >/etc/systemd/system/media-loupecam-network.mount <<UNIT
# Installed by LoupeCam's install.sh --share.
[Unit]
Description=Network share for LoupeCam captures
Wants=network-online.target
After=network-online.target
# Keep trying, however long the file server is away.
StartLimitIntervalSec=0

[Mount]
What=$(printf '%s' "$share" | sed 's/%/%%/g')
Where=/media/loupecam/network
Type=$share_type
Options=$options
TimeoutSec=20
UNIT
	cat >/etc/systemd/system/media-loupecam-network.automount <<UNIT
# Installed by LoupeCam's install.sh --share.
[Unit]
Description=Network share for LoupeCam captures (mounted when it can be reached)

[Automount]
Where=/media/loupecam/network

[Install]
WantedBy=remote-fs.target
UNIT
	set_env LOUPECAM_NETWORK_DIR /media/loupecam/network
	systemctl daemon-reload
	# Finish with any earlier share first.
	systemctl stop loupecam.service media-loupecam-network.automount media-loupecam-network.mount 2>/dev/null || true
	systemctl enable --now media-loupecam-network.automount
	if ls /media/loupecam/network >/dev/null 2>&1; then
		echo "Connected to $share"
	else
		echo "warning: can't reach $share yet; LoupeCam will keep trying. See: systemctl status media-loupecam-network.mount" >&2
	fi
fi

systemctl daemon-reload
systemctl enable loupecam.service >/dev/null
systemctl restart loupecam.service

. "$ENV_FILE"
port=${LOUPECAM_LISTEN##*:}

if [ "$kiosk" = 1 ]; then
	if [ "$browser" = 1 ] && command -v apt-get >/dev/null; then
		echo "Installing cage and Chromium (for casting PDFs and web pages to the display)"
		apt-get install -y --no-install-recommends cage >/dev/null
		apt-get install -y chromium-browser >/dev/null 2>&1 || apt-get install -y chromium >/dev/null
	fi
	# The display (video, render) and the touchscreen (input).
	groups=
	for g in video render input; do
		getent group "$g" >/dev/null && groups="$groups${groups:+,}$g"
	done
	if ! id loupecam-kiosk >/dev/null 2>&1; then
		useradd --system --user-group ${groups:+--groups "$groups"} --home-dir /var/lib/loupecam-kiosk \
			--no-create-home --shell /usr/sbin/nologin --comment "LoupeCam kiosk" loupecam-kiosk
	fi
	install -m 644 "$tmp/99-loupecam-kiosk.rules" /etc/udev/rules.d/99-loupecam-kiosk.rules
	udevadm control --reload
	udevadm trigger --subsystem-match=backlight
	install -m 644 "$tmp/loupecam-kiosk.service" /etc/systemd/system/loupecam-kiosk.service
	if [ ! -f "$KIOSK_ENV" ]; then
		cat >"$KIOSK_ENV" <<CONF
# LoupeCam kiosk settings. Apply with: sudo systemctl restart loupecam-kiosk

# The server to show (this machine's).
LOUPECAM_SERVER=http://127.0.0.1:$port

# Rotate the UI for how the display is mounted: 0, 90, 180 or 270 (clockwise).
LOUPECAM_KIOSK_ROTATE=$rotate

# Turn the backlight off after this many minutes without a touch (0 = never).
LOUPECAM_KIOSK_SLEEP=0

# The resting screen: native (the fast touch UI) or browser (the full web UI).
LOUPECAM_KIOSK_HOME=native
CONF
		echo "Created $KIOSK_ENV"
	fi
	# The kiosk replaces the console login on tty1.
	systemctl disable getty@tty1.service >/dev/null 2>&1 || true
	systemctl daemon-reload
	systemctl enable loupecam-kiosk.service >/dev/null
	systemctl restart loupecam-kiosk.service
	echo "Kiosk running on the attached display. Logs: journalctl -u loupecam-kiosk -f"
fi

suffix=$([ "$port" = 80 ] && echo "" || echo ":$port")
url="http://$(hostname).local$suffix/"
echo
echo "LoupeCam is running: $url"
if [ -n "${LOUPECAM_TOKEN:-}" ]; then
	echo "Access is set by LOUPECAM_TOKEN in $ENV_FILE."
elif [ ! -f /var/lib/loupecam/config/loupecam/auth.json ]; then
	echo "Finish setup: open $url in a browser${LOUPECAM_SETUP_CODE:+ and enter the setup code $LOUPECAM_SETUP_CODE}."
fi
echo "Logs: journalctl -u loupecam -f    Settings: $ENV_FILE"
echo "Access settings: sudo loupecam access show --config-dir /var/lib/loupecam/config/loupecam"
