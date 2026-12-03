#!/bin/sh
# Starts as root only to give the data folders to the runtime user, then drops privileges.
# PUID / PGID pick that user (default 1000, the image's `node` user), so a bind-mounted host
# folder works whoever owns it on the host.
set -eu
if [ "$(id -u)" = "0" ]; then
  uid="${PUID:-1000}"
  gid="${PGID:-1000}"
  for dir in "${DATA_DIR:-/data}" /backups; do
    [ "$dir" = "/backups" ] && [ ! -d "$dir" ] && continue
    mkdir -p "$dir"
    # first start or a changed PUID/PGID: hand the whole tree over; otherwise nothing to do
    if [ "$(stat -c %u:%g "$dir")" != "$uid:$gid" ]; then chown -R "$uid:$gid" "$dir"; fi
  done
  export HOME=/home/node
  exec setpriv --reuid="$uid" --regid="$gid" --clear-groups "$@"
fi
exec "$@"
