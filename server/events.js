'use strict';
// Server-Sent-Events-Hub. Zwei Kanäle:
//   public  -> Beamer (/display): nur anzeigetaugliche Daten
//   staff   -> Stand/Admin: zusätzlich Statistik-Updates
const clients = new Set(); // { res, channel }

function subscribe(req, res, channel) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no', // Nginx: kein Buffering
  });
  res.write('retry: 3000\n\n');
  const client = { res, channel };
  clients.add(client);
  req.on('close', () => clients.delete(client));
}

function send(event, data, channel = 'all') {
  const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const c of clients) {
    if (channel === 'all' || c.channel === channel) c.res.write(msg);
  }
}

// Heartbeat gegen Proxy-Timeouts
setInterval(() => { for (const c of clients) c.res.write(': ping\n\n'); }, 25000).unref();

module.exports = { subscribe, send, count: () => clients.size };
