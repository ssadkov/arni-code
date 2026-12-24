#!/usr/bin/env bash
# Installs the .deb in a clean container, starts the .deb and the archive as a normal user, then removes the package.
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq /packages/ArniCode-linux-x64.deb xvfb xauth imagemagick dbus-x11 procps desktop-file-utils >/dev/null

echo '== package leaves foreign repositories alone'
if grep -rqs 'packages.microsoft.com' /etc/apt; then echo 'The package added a Microsoft repository' >&2; exit 1; fi

echo '== sign-in link handler'
desktop-file-validate /usr/share/applications/arni-code-url-handler.desktop
grep -q 'x-scheme-handler/arni-code' /usr/share/applications/mimeinfo.cache

useradd -m tester
chmod 777 /shots
cat > /tmp/start.sh <<'START'
set -euo pipefail
name=$1; app=$2
"$app/bin/arni-code" --version | tee "/tmp/$name-version"
grep -qx "$EXPECTED_COMMIT" "/tmp/$name-version"
"$app/arni-code" --user-data-dir "/tmp/$name-data" --extensions-dir "/tmp/$name-ext" --password-store=basic >"/shots/$name.log" 2>&1 &
pid=$!
sleep 45
import -window root "/shots/$name.png"
if ! kill -0 "$pid" 2>/dev/null; then echo "$name exited early" >&2; tail -40 "/shots/$name.log" >&2; exit 1; fi
if ! pgrep -u "$(id -u)" -f 'type=renderer' >/dev/null; then echo "$name opened no window" >&2; tail -40 "/shots/$name.log" >&2; exit 1; fi
if grep -m5 -E '\[CLI subprocess\].*(Error|not found)|Agent host.*(crash|exited)' "/shots/$name.log" >&2; then echo "$name: the agent did not start" >&2; exit 1; fi
kill "$pid"; wait "$pid" || true
cp -r "/tmp/$name-data/logs" "/shots/$name-logs" 2>/dev/null || true
START
chmod 755 /tmp/start.sh
su tester -c 'tar -xzf /packages/ArniCode-linux-x64.tar.gz -C /home/tester'

run() { su tester -c "EXPECTED_COMMIT=$EXPECTED_COMMIT dbus-run-session -- xvfb-run -a -s '-screen 0 1440x900x24' bash /tmp/start.sh $1 $2"; }
echo '== start installed package'
run deb /usr/share/arni-code
echo '== start archive'
run archive /home/tester/ArniCode

echo '== remove'
apt-get remove -y -qq arni-code >/dev/null
test ! -e /usr/bin/arni-code
echo OK
