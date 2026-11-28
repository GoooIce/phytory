import net from 'node:net';
import { chmod, unlink } from 'node:fs/promises';

export function activeTurns(text, expectedId) {
  const open = new Set();
  const events = text.split('\n').filter(line => line.trim()).map(line => JSON.parse(line));
  if (events[0]?.type !== 'session' || typeof events[0].id !== 'string'
    || expectedId !== undefined && events[0].id !== expectedId) throw new Error('Native session identity unavailable');
  for (const event of events) {
    if (!event || typeof event !== 'object') throw new Error('Unreadable native journal');
    if (!['turn/start', 'turn/end'].includes(event.type)) continue;
    const turn = event.data?.turn;
    if (!Number.isSafeInteger(turn) || turn < 1) throw new Error('Unidentified native turn');
    if (event.type === 'turn/start') {
      if (open.has(turn)) throw new Error('Duplicate native turn');
      open.add(turn);
    } else {
      if (!open.delete(turn)) throw new Error('Incomplete native turn history');
    }
  }
  return [...open];
}

export async function nativeActivity(port, cookie) {
  const read = async path => {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, {
      headers: { cookie: await cookie() }, redirect: 'manual', signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) throw new Error('Native task status unavailable');
    return response.text();
  };
  const catalog = JSON.parse(await read('/thoughtdag/api/sessions'));
  if (!Array.isArray(catalog.sessions) || catalog.sessions.length > 10000) throw new Error('Native session catalog unavailable');
  const active = [];
  for (const session of catalog.sessions) {
    if (typeof session.id !== 'string' || !session.id) throw new Error('Unidentified native session');
    const turns = activeTurns(await read(`/thoughtdag/api/sessions/${encodeURIComponent(session.id)}/log`), session.id);
    if (turns.length) active.push({ sessionId: session.id, turns });
  }
  return { active, observedSessions: catalog.sessions.length };
}

/** Private, instance-bound local control. It is never exposed as an HTTP route. */
export async function startWorkbenchControl({ path, instance, inspect, drain, resume }) {
  if (!path || !instance) throw new Error('Managed service control requires an instance identity');
  const sockets = new Set();
  let queue = Promise.resolve();
  const server = net.createServer(socket => {
    sockets.add(socket); socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => socket.destroy()); socket.setTimeout(60000, () => socket.destroy());
    let input = '', used = false;
    socket.on('data', bytes => {
      input += bytes.toString();
      if (input.length > 4096) { socket.destroy(); return; }
      if (used || !input.includes('\n')) return;
      used = true;
      queue = queue.then(async () => {
        let request, didDrain = false;
        try {
          request = JSON.parse(input.slice(0, input.indexOf('\n')));
          if (request.instance !== instance || !['status', 'drain', 'resume'].includes(request.op)) throw new Error('Control identity or operation mismatch');
          if (request.op === 'resume') resume();
          if (request.op === 'drain') { didDrain = true; await drain(); }
          const status = await inspect();
          socket.end(JSON.stringify({ ok: true, instance, ...status }) + '\n');
        } catch {
          if (didDrain) resume();
          socket.end(JSON.stringify({ ok: false, instance, error: 'Native status or control identity could not be verified' }) + '\n');
        }
      }).catch(() => socket.destroy());
    });
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(path, resolve); });
  await chmod(path, 0o600);
  return async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise(resolve => server.close(resolve));
    await unlink(path).catch(() => {});
  };
}
