#!/usr/bin/env bash
set -euo pipefail
umask 077
export PATH=/usr/sbin:/usr/bin:/sbin:/bin

base=/srv/silansia-demo
storage=$base/legacy/storage
releases=$base/releases
limit=$((64 * 1024 * 1024))

fail() {
    printf '%s\n' "$1" >&2
    exit 1
}

[[ $EUID == 0 && $# == 0 && -L $base/app && -d $storage && ! -L $storage ]] ||
    fail 'Runtime deploy demo belum siap.'
exec 9>/run/lock/silansia-demo-deploy.lock
flock -n 9 || fail 'Deploy demo lain sedang berjalan.'

previous=$(realpath -- "$base/app")
case "$previous" in
    "$base/legacy"|"$releases/"*) ;;
    *) fail 'Target rilis aktif di luar direktori demo.' ;;
esac

IFS= read -r -n 106 -t 15 header || fail 'Identitas paket tidak diterima.'
[[ $header =~ ^([0-9a-f]{40})\ ([0-9a-f]{64})$ ]] || fail 'Identitas paket tidak valid.'
commit=${BASH_REMATCH[1]}
checksum=${BASH_REMATCH[2]}
release=$releases/$commit-${checksum:0:12}
work=$(mktemp -d "$releases/.pending.XXXXXXXX")
promoted=0
video_worker_active=0
if systemctl is-active --quiet silansia-demo-video.service; then
    video_worker_active=1
fi

activate() {
    ln -sfn -- "$1" "$work/app-link"
    mv -Tf -- "$work/app-link" "$base/app"
}

refresh_runtime() {
    systemctl reload php8.4-fpm && systemctl restart silansia-demo-scanner.service || return 1
    if (( video_worker_active )); then
        if [[ -f $base/app/app/Console/Commands/CheckCameraVideoStaging.php ]]; then
            systemctl restart silansia-demo-video.service
        else
            systemctl stop silansia-demo-video.service
        fi
    fi
}

cleanup() {
    result=$?
    trap - EXIT
    if (( promoted && result != 0 )); then
        if activate "$previous" && refresh_runtime; then
            printf 'Pemeriksaan gagal. Rilis sebelumnya diaktifkan kembali.\n' >&2
        else
            printf 'Pemulihan rilis sebelumnya perlu pemeriksaan operator.\n' >&2
        fi
    fi
    rm -rf -- "$work"
    exit "$result"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM

timeout 90 head -c "$((limit + 1))" > "$work/package.tar.gz"
(( $(stat -c %s "$work/package.tar.gz") <= limit )) || fail 'Paket rilis melewati batas ukuran unggahan.'
printf '%s  %s\n' "$checksum" "$work/package.tar.gz" | sha256sum --check --status

if [[ ! -d $release ]]; then
    chgrp silansia-deploy "$work" "$work/package.tar.gz"
    chmod 0710 "$work"
    chmod 0640 "$work/package.tar.gz"
    install -d -o silansia-deploy -g silansia-deploy -m 0700 "$work/release"

    runuser -u silansia-deploy -- python3 - "$work/package.tar.gz" "$work/release" <<'PY'
from pathlib import PurePosixPath
import sys
import tarfile

allowed = {
    'app', 'artisan', 'bootstrap', 'composer.json', 'composer.lock', 'config',
    'database', 'public', 'resources', 'routes', 'vendor', 'RELEASE_SHA',
}
total = 0
with tarfile.open(sys.argv[1], 'r|gz') as archive:
    for count, member in enumerate(archive, 1):
        path = PurePosixPath(member.name)
        if not path.parts and member.isdir():
            continue
        total += member.size
        if (not path.parts or path.is_absolute() or '..' in path.parts
                or path.parts[0] not in allowed or not (member.isdir() or member.isfile())
                or count > 25000 or total > 320 * 1024 * 1024):
            sys.exit('Isi paket rilis tidak diizinkan.')
        archive.extract(member, path=sys.argv[2], filter='data')
PY

    [[ $(cat "$work/release/RELEASE_SHA") == "$commit" ]] || fail 'Commit dalam paket tidak cocok.'
    chown -hR root:silansia-demo "$work/release"
    chmod -R u=rwX,g=rX,o= "$work/release"
    chmod 0711 "$work/release"
    chmod -R a+rX "$work/release/public"
    install -d -o silansia-demo -g silansia-demo -m 0700 "$work/release/bootstrap/cache"
    ln -s -- "$base/legacy/.env" "$work/release/.env"
    ln -s -- "$storage" "$work/release/storage"
    printf '%s\n' "$checksum" > "$work/release/.package-sha256"
    mv -T -- "$work/release" "$release"
fi

[[ ! -L $release && $(cat "$release/.package-sha256") == "$checksum" ]] || fail 'Identitas direktori rilis tidak cocok.'
test -s "$release/vendor/autoload.php"
test -s "$release/public/build/manifest.json"
diff -qr -- "$previous/database/staging" "$release/database/staging" >/dev/null ||
    fail 'Berkas migrasi staging berubah. Tinjau migrasi secara terpisah sebelum deploy.'
video_migration=2026_12_14_000017_add_camera_video_normalization.php
video_migration_sha=76c6240b4ceb0aaf44a8a1bda2280125debd302606836b15855ce915c1843b63
if migration_diff=$(LC_ALL=C diff -qr -- "$previous/database/migrations" "$release/database/migrations"); then
    :
else
    diff_status=$?
    [[ $diff_status == 1 && $migration_diff == "Only in $release/database/migrations: $video_migration" ]] ||
        fail 'Berkas migrasi berubah. Tinjau migrasi secara terpisah sebelum deploy.'
    printf '%s  %s\n' "$video_migration_sha" "$release/database/migrations/$video_migration" | sha256sum --check --status ||
        fail 'Checksum M17 berbeda dari migrasi yang disetujui.'
fi
if [[ -f $release/database/migrations/$video_migration ]]; then
    runuser -u silansia-demo -- env LARAVEL_STORAGE_PATH="$storage" /usr/bin/php8.4 "$release/artisan" silansia:check-camera-video-staging --schema-only
fi
runuser -u silansia-demo -- env LARAVEL_STORAGE_PATH="$storage" /usr/bin/php8.4 "$release/artisan" silansia:payment-staging check

promoted=1
activate "$release"
refresh_runtime
for path in /up /login; do
    status=$(curl --silent --show-error --output /dev/null --write-out '%{http_code}' \
        --connect-timeout 3 --max-time 8 --retry 3 --retry-connrefused \
        --resolve silansia.web.id:443:127.0.0.1 "https://silansia.web.id$path")
    [[ $status == 200 ]] || fail "Health check $path mengembalikan HTTP $status."
done
systemctl is-active --quiet silansia-demo-scanner.service
printf 'Rilis demo aktif pada commit %s\n' "$commit"
