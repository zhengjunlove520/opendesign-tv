#!/usr/bin/env bash
set -euo pipefail

# __DISPLAY_NAME__ macOS test-channel installer
# Installs a Developer ID signed test build without Apple notarization quarantine prompts.

DEFAULT_LATEST_URL="https://releases.open-design.ai/opentv/desktop/test/latest.json"
# Rendered by release sync. Never accept the signing identity from the caller.
PINNED_TEAM_ID="__APPLE_TEAM_ID__"
MIRROR_ORIGIN="${OPENTV_TEST_MIRROR_URL:-}"

LATEST_URL="${OPENTV_LATEST_URL:-$DEFAULT_LATEST_URL}"
INSTALL_DIR="${OPENTV_INSTALL_DIR:-/Applications}"
USE_MIRROR="${OPENTV_MIRROR:-0}"
ARCH_OVERRIDE="${OPENTV_ARCH:-}"
NO_LAUNCH="${OPENTV_NO_LAUNCH:-0}"
APP_NAME=""

usage() {
  cat <<'EOF'
Usage: install.sh [options]

Options:
  --mirror             Use OPENTV_TEST_MIRROR_URL if set (fallback to R2)
  --arch <arm64|x64>   Override detected macOS architecture
  --install-dir <dir>  Target Applications directory (default: /Applications)
  --latest-url <url>   Override latest.json URL
  --no-launch          Install without launching __DISPLAY_NAME__
  -h, --help           Show this help
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --mirror)
      USE_MIRROR=1
      shift
      ;;
    --arch)
      ARCH_OVERRIDE="${2:?--arch requires a value}"
      shift 2
      ;;
    --install-dir)
      INSTALL_DIR="${2:?--install-dir requires a value}"
      shift 2
      ;;
    --latest-url)
      LATEST_URL="${2:?--latest-url requires a value}"
      shift 2
      ;;
    --no-launch)
      NO_LAUNCH=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      usage >&2
      exit 1
      ;;
  esac
done

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "This installer only supports macOS." >&2
  exit 1
fi

if [[ "$LATEST_URL" != https://* ]]; then
  echo "Expected an HTTPS manifest URL." >&2
  exit 1
fi
if [[ ! "$PINNED_TEAM_ID" =~ ^[A-Z0-9]{10}$ ]]; then
  echo "Missing pinned Apple signing identity." >&2
  exit 1
fi

detect_arch() {
  if [[ -n "$ARCH_OVERRIDE" ]]; then
    case "$ARCH_OVERRIDE" in
      arm64|x64) echo "$ARCH_OVERRIDE"; return 0 ;;
      *) echo "Unsupported --arch: $ARCH_OVERRIDE (expected arm64 or x64)" >&2; exit 1 ;;
    esac
  fi

  local machine
  machine="$(uname -m)"
  if [[ "$machine" == "arm64" ]]; then
    echo "arm64"
  elif [[ "$machine" == "x86_64" ]]; then
    if [[ "$(sysctl -n sysctl.proc_translated 2>/dev/null || echo 0)" == "1" ]]; then
      echo "arm64"
    else
      echo "x64"
    fi
  else
    echo "Unsupported macOS architecture: $machine" >&2
    exit 1
  fi
}

ARCH="$(detect_arch)"
WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/opentv-install.XXXXXX")"
BACKUP_APP=""
MOUNT_DIR=""

cleanup() {
  if [[ -n "$MOUNT_DIR" && -d "$MOUNT_DIR" ]]; then
    hdiutil detach "$MOUNT_DIR" -force >/dev/null 2>&1 || true
  fi
  if [[ -n "$BACKUP_APP" && -d "$BACKUP_APP" && ! -d "$INSTALL_DIR/$APP_NAME" ]]; then
    mv "$BACKUP_APP" "$INSTALL_DIR/$APP_NAME" 2>/dev/null || true
  fi
  rm -rf "$WORK_DIR"
}
trap cleanup EXIT

MANIFEST_PATH="$WORK_DIR/latest.json"
echo "==> Fetching test release manifest ($LATEST_URL)..."
curl --proto =https -fsSL "$LATEST_URL" -o "$MANIFEST_PATH"

# Parse latest.json using macOS built-in JXA (no jq/python3 dependency).
RESOLVED="$(osascript -l JavaScript - "$MANIFEST_PATH" "$ARCH" <<'JXA'
ObjC.import('Foundation');
function run(argv) {
  const path = argv[0];
  const arch = argv[1];
  const data = $.NSString.stringWithContentsOfFileEncodingError(path, $.NSUTF8StringEncoding, null);
  if (!data) throw new Error('Failed to read manifest');
  const manifest = JSON.parse(ObjC.unwrap(data));
  const files = manifest.files || [];
  const zipSuffix = '-mac-' + arch + '.zip';
  const dmgSuffix = '-mac-' + arch + '.dmg';
  const matches = suffix => f => typeof f.name === 'string' &&
    /^(__ARTIFACT_PREFIXES__)-/.test(f.name) && f.name.endsWith(suffix);
  const entry = files.find(matches(zipSuffix)) || files.find(matches(dmgSuffix));
  if (!entry) {
    throw new Error('No macOS ' + arch + ' package found in latest.json (version ' + manifest.version + ')');
  }
  return [manifest.version, entry.name, entry.url, entry.sha256].join('\t');
}
JXA
)"

IFS=$'\t' read -r VERSION FILE_NAME PRIMARY_URL EXPECTED_SHA256 <<< "$RESOLVED"

if [[ ! "$VERSION" =~ ^[0-9][a-zA-Z0-9._-]*$ || ! "$FILE_NAME" =~ ^(__ARTIFACT_PREFIXES__)-[a-zA-Z0-9._-]+-mac-$ARCH\.(zip|dmg)$ ||
      "$PRIMARY_URL" != https://* || ! "$EXPECTED_SHA256" =~ ^[a-fA-F0-9]{64}$ ]]; then
  echo "Invalid release metadata parsed from latest.json" >&2
  exit 1
fi

ARCHIVE_PATH="$WORK_DIR/$FILE_NAME"
DOWNLOAD_URL="$PRIMARY_URL"

if [[ "$USE_MIRROR" == "1" && "$MIRROR_ORIGIN" == https://* ]]; then
  MIRROR_URL="${MIRROR_ORIGIN%/}/$VERSION/$FILE_NAME"
  echo "==> Downloading __DISPLAY_NAME__ v$VERSION ($ARCH) from internal mirror..."
  if ! curl --proto =https -fL --progress-bar "$MIRROR_URL" -o "$ARCHIVE_PATH"; then
    echo "Mirror download failed, falling back to $PRIMARY_URL..." >&2
    curl --proto =https -fL --progress-bar "$PRIMARY_URL" -o "$ARCHIVE_PATH"
  fi
else
  echo "==> Downloading __DISPLAY_NAME__ v$VERSION ($ARCH) from $DOWNLOAD_URL..."
  curl --proto =https -fL --progress-bar "$DOWNLOAD_URL" -o "$ARCHIVE_PATH"
fi

echo "==> Verifying SHA-256 checksum..."
ACTUAL_SHA256="$(shasum -a 256 "$ARCHIVE_PATH" | awk '{print $1}')"
if [[ "$ACTUAL_SHA256" != "$(echo "$EXPECTED_SHA256" | tr '[:upper:]' '[:lower:]')" ]]; then
  echo "SHA-256 mismatch for $FILE_NAME!" >&2
  echo "  expected: $EXPECTED_SHA256" >&2
  echo "  actual:   $ACTUAL_SHA256" >&2
  exit 1
fi

find_app() {
  local apps=("$1"/*.app)
  if [[ ${#apps[@]} -ne 1 || ! -d "${apps[0]}" || -L "${apps[0]}" ]]; then
    echo "Expected one application bundle inside $FILE_NAME" >&2
    exit 1
  fi
  APP_NAME="${apps[0]##*/}"
  case "$APP_NAME" in
    'OpenDesign TV.app'|'OpenTV.app') ;;
    *) echo "Unexpected application name" >&2; exit 1 ;;
  esac
}

EXTRACT_DIR="$WORK_DIR/extract"
mkdir -p "$EXTRACT_DIR"
if [[ "$FILE_NAME" == *.zip ]]; then
  echo "==> Extracting $FILE_NAME..."
  ditto -xk "$ARCHIVE_PATH" "$EXTRACT_DIR"
elif [[ "$FILE_NAME" == *.dmg ]]; then
  MOUNT_DIR="$WORK_DIR/mount"
  mkdir -p "$MOUNT_DIR"
  echo "==> Mounting $FILE_NAME..."
  hdiutil attach -nobrowse -readonly -mountpoint "$MOUNT_DIR" "$ARCHIVE_PATH" >/dev/null
  find_app "$MOUNT_DIR"
  echo "==> Copying $APP_NAME from disk image..."
  ditto "$MOUNT_DIR/$APP_NAME" "$EXTRACT_DIR/$APP_NAME"
  hdiutil detach "$MOUNT_DIR" -force >/dev/null 2>&1 || true
  MOUNT_DIR=""
else
  echo "Unsupported archive format: $FILE_NAME" >&2
  exit 1
fi

find_app "$EXTRACT_DIR"
EXTRACTED_APP="$EXTRACT_DIR/$APP_NAME"
BUNDLE_ID="$(plutil -extract CFBundleIdentifier raw "$EXTRACTED_APP/Contents/Info.plist")"
case "$BUNDLE_ID" in
  io.opentv.desktop.candidate) APP_NAME="${APP_NAME%.app} Candidate.app" ;;
  io.opentv.desktop) ;; # Earlier test archives used the release identifier.
  *) echo "Unexpected application identifier" >&2; exit 1 ;;
esac
DEV_ID_REQUIREMENT='identifier "'$BUNDLE_ID'" and anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists and certificate leaf[subject.OU] = "'$PINNED_TEAM_ID'"'

echo "==> Verifying Apple Developer ID signature..."
codesign --verify --deep --strict -R="$DEV_ID_REQUIREMENT" "$EXTRACTED_APP"

xattr -dr com.apple.quarantine "$EXTRACTED_APP" 2>/dev/null || true

mkdir -p "$INSTALL_DIR"
if [[ ! -w "$INSTALL_DIR" ]]; then
  echo "Install directory is not writable: $INSTALL_DIR" >&2
  echo "Re-run with --install-dir \"\$HOME/Applications\" or check permissions." >&2
  exit 1
fi

INSTALL_DIR="$(cd -P -- "$INSTALL_DIR" && pwd -P)"
TARGET_APP="$INSTALL_DIR/$APP_NAME"
# A legacy test archive shares the stable identifier and cannot safely replace it.
if [[ "$BUNDLE_ID" == "io.opentv.desktop" && ( -e "$TARGET_APP" || -L "$TARGET_APP" ) ]]; then
  echo "Refusing to replace $TARGET_APP with a legacy test build. Use --install-dir with a separate directory." >&2
  exit 1
fi
if [[ "$INSTALL_DIR" == "/Applications" ]]; then
  osascript -e "tell application id \"$BUNDLE_ID\" to quit" >/dev/null 2>&1 || true
  sleep 1
fi

echo "==> Installing to $TARGET_APP..."
if [[ -d "$TARGET_APP" ]]; then
  BACKUP_APP="$INSTALL_DIR/.${APP_NAME}.backup.$$"
  mv "$TARGET_APP" "$BACKUP_APP"
fi

mv "$EXTRACTED_APP" "$TARGET_APP"

# Only retire the previous candidate after its replacement is in place.
OLD_APP="$INSTALL_DIR/OpenDesign TV Candidate.app"
if [[ "$APP_NAME" == "OpenTV Candidate.app" && -d "$OLD_APP" && ! -L "$OLD_APP" &&
      "$(cd -P -- "$OLD_APP" && pwd -P)" == "$OLD_APP" &&
      "$(plutil -extract CFBundleIdentifier raw "$OLD_APP/Contents/Info.plist" 2>/dev/null)" == "io.opentv.desktop.candidate" ]]; then
  rm -rf "$OLD_APP"
fi

if [[ -n "$BACKUP_APP" && -d "$BACKUP_APP" ]]; then
  rm -rf "$BACKUP_APP"
  BACKUP_APP=""
fi

echo "==> __DISPLAY_NAME__ v$VERSION ($ARCH) installed to $TARGET_APP"
if [[ "$NO_LAUNCH" != "1" ]]; then
  open "$TARGET_APP"
fi
