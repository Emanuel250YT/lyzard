#!/usr/bin/env bash
# Ships the working tree to a server over SSH and (re)starts Lyzard with Docker Compose.
#
#   scripts/deploy-vps.sh user@host [--env] [--build-only]
#
# Files ignored by git (.env, data/, build output, keys) are never shipped. The server keeps its own
# .env and data/ between deploys; --env uploads the local .env as well (mode 600). --build-only builds
# the image without restarting the running container. Set SSH_KEY to use a specific identity file and
# LYZARD_DEPLOY_DIR to change the target directory (default: ~/lyzard).
set -euo pipefail

target="${1:?usage: scripts/deploy-vps.sh user@host [--env] [--build-only]}"
shift
upload_env=false
build_only=false
for arg in "$@"; do
  case "$arg" in
    --env) upload_env=true ;;
    --build-only) build_only=true ;;
    *) echo "unknown option: $arg" >&2; exit 2 ;;
  esac
done

dir="${LYZARD_DEPLOY_DIR:-lyzard}"
ssh_opts=(-o BatchMode=yes)
if [[ -n "${SSH_KEY:-}" ]]; then ssh_opts+=(-i "$SSH_KEY"); fi

cd "$(git rev-parse --show-toplevel)"
archive="$(mktemp)"
trap 'rm -f "$archive"' EXIT
git ls-files -z --cached --others --exclude-standard | tar --null --ignore-failed-read -T - -czf "$archive"
echo "Uploading $(du -h "$archive" | cut -f1) to $target:~/$dir"
ssh "${ssh_opts[@]}" "$target" "cat > /tmp/lyzard-deploy.tgz" < "$archive"
if $upload_env; then
  ssh "${ssh_opts[@]}" "$target" "mkdir -p ~/$dir && umask 077 && cat > ~/$dir/.env" < .env
  echo "Uploaded .env"
fi

ssh "${ssh_opts[@]}" "$target" "bash -s -- '$dir' '$build_only'" <<'REMOTE'
set -euo pipefail
dir="$HOME/$1"
build_only="$2"
mkdir -p "$dir/data"
# Replace the application files, keeping the server's .env and data/.
find "$dir" -mindepth 1 -maxdepth 1 ! -name .env ! -name data -exec rm -rf {} +
tar -xzf /tmp/lyzard-deploy.tgz -C "$dir"
rm -f /tmp/lyzard-deploy.tgz
cd "$dir"
if [[ "$build_only" == true ]]; then
  [[ -f .env ]] || touch .env
  sudo docker compose build
  echo "Image built; the running container was not restarted."
  exit 0
fi
if [[ ! -s .env ]]; then
  echo "$dir/.env is missing or empty: deploy again with --env" >&2
  exit 1
fi
sudo docker compose up -d --build --remove-orphans
for attempt in $(seq 1 30); do
  if curl -fsS http://127.0.0.1:3710/healthz >/dev/null 2>&1; then
    echo "Lyzard is up:"
    curl -fsS http://127.0.0.1:3710/healthz
    echo
    exit 0
  fi
  sleep 2
done
echo "Lyzard did not become healthy; last logs:" >&2
sudo docker compose logs --tail 40 >&2
exit 1
REMOTE
