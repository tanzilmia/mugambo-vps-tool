#!/bin/sh
set -eu
: "${MUGAMBO_FIXTURE_PASSWORD:?Run pnpm fixture:init first}"
printf '%s\n' "mugambo:$MUGAMBO_FIXTURE_PASSWORD" | chpasswd
unset MUGAMBO_FIXTURE_PASSWORD
install -d -m 0755 /run/sshd
install -d -m 0700 /var/lib/mugambo-ssh
key=/var/lib/mugambo-ssh/ssh_host_ed25519_key
if [ ! -s "$key" ]; then
  ssh-keygen -q -t ed25519 -N '' -f "$key"
fi
workspace=/home/mugambo/.mugambo/workspace
chown mugambo:mugambo "$workspace"
chmod 0700 "$workspace"
exec /usr/sbin/sshd -D -e -f /etc/ssh/mugambo_sshd_config
