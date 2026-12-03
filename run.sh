#!/bin/bash
# starts game server + free cloudflare quick tunnel, prints URL
cd /downloads/jackaroo
pkill -f 'node server.js'; pkill -f 'cloudflared tunnel'; sleep 1
[ -x /tmp/cloudflared ] || { curl -sL -o /tmp/cloudflared https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64 && chmod +x /tmp/cloudflared; }
setsid nohup env PORT=8099 node server.js >/tmp/srv.log 2>&1 </dev/null &
setsid nohup /tmp/cloudflared tunnel --url http://localhost:8099 --no-autoupdate >/tmp/cf.log 2>&1 </dev/null &
for i in $(seq 1 30); do u=$(grep -o 'https://[a-z0-9-]*\.trycloudflare.com' /tmp/cf.log | head -1); [ -n "$u" ] && break; sleep 1; done
echo "$u"
