// events.js - in-process event bus + Server-Sent Events (admin panel live updates)
const clients = new Set();

// emit('call.completed', {...}) - SSE subscribers ko event bhejta hai
function emit(type, data) {
  if (!clients.size) return;
  const payload = `event: ${type}\ndata: ${JSON.stringify(data || {})}\n\n`;
  for (const res of clients) {
    try { res.write(payload); } catch { clients.delete(res); }
  }
}

// Express handler: GET /api/events (requireAuth ke baad mount hota hai)
function sseHandler(req, res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write(': connected\n\n');
  clients.add(res);
  const hb = setInterval(() => { try { res.write(': ping\n\n'); } catch { /* closed */ } }, 25000);
  req.on('close', () => { clearInterval(hb); clients.delete(res); });
}

module.exports = { emit, sseHandler, clientCount: () => clients.size };
