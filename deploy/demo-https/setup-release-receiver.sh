#!/usr/bin/env bash
set -euo pipefail
umask 077
export PATH=/usr/sbin:/usr/bin:/sbin:/bin

base=/srv/silansia-demo
pool=/etc/php/8.4/fpm/pool.d/silansia-demo.conf
scanner_override=/etc/systemd/system/silansia-demo-scanner.service.d/50-release-storage.conf
receiver=/usr/local/sbin/silansia-demo-deploy
sudo_rule=/etc/sudoers.d/silansia-demo-deploy
deploy_home=/var/lib/silansia-deploy
storage=$base/legacy/storage

if [[ $EUID != 0 || $# != 2 ]]; then
    printf 'Gunakan sudo bash setup-release-receiver.sh FILE_RECEIVER FILE_PUBLIC_KEY\n' >&2
    exit 1
fi

exec 9>/run/lock/silansia-demo-deploy.lock
flock -n 9
bash -n "$1"
ssh-keygen -lf "$2" >/dev/null
read -r key_type key_data _ < "$2"
[[ $key_type == ssh-ed25519 && $key_data =~ ^[A-Za-z0-9+/=]+$ ]]
[[ -d $base/app && ! -L $base/app && -f $base/app/.env && ! -L $base/app/.env ]]
[[ -d $base/app/storage/app/private && ! -L $base/app/storage && -f $pool ]]
[[ ! -e $base/legacy && ! -L $base/legacy && ! -e $base/releases && ! -L $base/releases ]]
[[ ! -e $scanner_override && ! -e $receiver && ! -e $sudo_rule && ! -e $deploy_home ]]
if getent passwd silansia-deploy >/dev/null || grep -q 'env\[LARAVEL_STORAGE_PATH\]' "$pool"; then
    printf 'Akun deploy atau konfigurasi storage sudah tersedia. Periksa pemasangan sebelumnya.\n' >&2
    exit 1
fi
/usr/bin/python3 -c 'import tarfile; assert callable(tarfile.data_filter)'
/usr/sbin/php-fpm8.4 -t
systemctl is-active --quiet nginx
systemctl is-active --quiet php8.4-fpm
systemctl is-active --quiet silansia-demo-scanner.service
runuser -u silansia-demo -- /usr/bin/php8.4 "$base/app/artisan" silansia:payment-staging check

backup=$(mktemp -d /root/silansia-demo-before-cd.XXXXXXXX)
cp -a -- "$pool" "$backup/php-fpm.conf"
account_created=0
rollback() {
    result=$?
    trap - EXIT
    if (( result != 0 )); then
        set +e
        rm -f -- "$deploy_home/.ssh/authorized_keys" "$sudo_rule" "$scanner_override" "$receiver"
        if (( account_created )); then
            userdel silansia-deploy
            rmdir -- "$deploy_home/.ssh" "$deploy_home" 2>/dev/null
        fi
        rmdir -- "$base/releases" 2>/dev/null
        cp -a -- "$backup/php-fpm.conf" "$pool"
        if [[ -d $base/legacy ]]; then
            if [[ -L $base/app && $(readlink "$base/app") == legacy ]]; then
                unlink -- "$base/app"
            fi
            if [[ ! -e $base/app && ! -L $base/app ]]; then
                mv -T -- "$base/legacy" "$base/app"
            fi
        fi
        systemctl daemon-reload
        systemctl reload php8.4-fpm
        systemctl restart silansia-demo-scanner.service
        printf 'Setup terhenti. Verifikasi layanan dan cadangan konfigurasi di %s.\n' "$backup" >&2
    fi
    exit "$result"
}
trap rollback EXIT
trap 'exit 1' HUP INT TERM

printf '\nenv[LARAVEL_STORAGE_PATH] = %s\n' "$storage" >> "$pool"
install -d -m 0755 "$(dirname "$scanner_override")"
printf '[Service]\nEnvironment=LARAVEL_STORAGE_PATH=%s\nReadWritePaths=\nReadWritePaths=%s %s\n' \
    "$storage" "$storage" "$base/app/bootstrap/cache" > "$scanner_override"
chmod 0644 "$scanner_override"
/usr/sbin/php-fpm8.4 -t

install -d -o root -g root -m 0711 "$base/releases"
mv -T -- "$base/app" "$base/legacy"
ln -s legacy "$base/app"
runuser -u silansia-demo -- env LARAVEL_STORAGE_PATH="$storage" /usr/bin/php8.4 "$base/app/artisan" silansia:payment-staging check
systemctl daemon-reload
systemctl reload php8.4-fpm
systemctl restart silansia-demo-scanner.service
for path in /up /login; do
    status=$(curl --silent --show-error --output /dev/null --write-out '%{http_code}' \
        --connect-timeout 3 --max-time 8 --retry 3 --retry-connrefused \
        --resolve silansia.web.id:443:127.0.0.1 "https://silansia.web.id$path")
    [[ $status == 200 ]]
done
systemctl is-active --quiet silansia-demo-scanner.service

useradd --system --user-group --home-dir "$deploy_home" --shell /bin/sh silansia-deploy
account_created=1
install -d -o root -g root -m 0755 "$deploy_home" "$deploy_home/.ssh"
install -o root -g root -m 0755 "$1" "$receiver"
printf 'silansia-deploy ALL=(root) NOPASSWD: %s ""\n' "$receiver" > "$backup/sudoers"
visudo -cf "$backup/sudoers"
install -o root -g root -m 0440 "$backup/sudoers" "$sudo_rule"
printf 'restrict,command="/usr/bin/sudo -n %s" %s %s\n' "$receiver" "$key_type" "$key_data" > "$deploy_home/.ssh/authorized_keys"
chmod 0644 "$deploy_home/.ssh/authorized_keys"
printf 'Penerima rilis demo siap. Cadangan konfigurasi awal: %s\n' "$backup"
printf 'Known hosts untuk GitHub Actions:\n'
awk 'NR==1 { print "silansia.web.id " $1 " " $2 }' /etc/ssh/ssh_host_ed25519_key.pub
