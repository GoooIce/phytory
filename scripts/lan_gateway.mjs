/** Explicit unauthenticated LAN entry; native dsh stays on loopback. */
import http from 'node:http';
import { isIP } from 'node:net';
import { nativeActivity, startWorkbenchControl } from './lib/workbench-control.mjs';

export async function startLanGateway({ host, name, port, token, upstreamPort = port, controlPath, instance }) {
  if (isIP(host) !== 4 || !/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host)) throw new Error('A private LAN IPv4 address is required');
  if (!/^[a-z0-9.-]+\.local$/.test(name) || !token || !Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid LAN gateway configuration');
  if (!Number.isInteger(upstreamPort) || upstreamPort < 1 || upstreamPort > 65535) throw new Error('Invalid native upstream port');
  const publicHosts = new Set([`${host}:${port}`, `${name}:${port}`, `127.0.0.1:${port}`, `localhost:${port}`]);
  const upstreamHost = `127.0.0.1:${upstreamPort}`;
  let cached, pending;
  const connections = new Set();
  let draining = false, inFlight = 0, unsettledWrites = 0;
  const webSockets = new Set();
  const cookie = () => {
    if (cached && cached.until > Date.now()) return Promise.resolve(cached.value);
    if (pending) return pending;
    pending = new Promise((resolve, reject) => {
      const request = http.get({ hostname: '127.0.0.1', port: upstreamPort,
        path: `/?token=${encodeURIComponent(token)}`, headers: { Host: upstreamHost }, timeout: 5000 }, response => {
        const cookies = response.headers['set-cookie'] ?? [];
        response.resume();
        if (response.statusCode !== 303 || !cookies.length) return reject(new Error('Native login exchange failed'));
        const age = Math.min(...cookies.map(value => Number(/max-age=(\d+)/i.exec(value)?.[1] ?? 60)));
        cached = { value: cookies.map(value => value.split(';')[0]).join('; '), until: Date.now() + Math.max(0, age * 1000 - 5000) };
        resolve(cached.value);
      });
      request.on('timeout', () => request.destroy(new Error('Native login exchange timed out')));
      request.on('error', reject);
    }).finally(() => { pending = undefined; });
    return pending;
  };
  const trusted = request => {
    const address = request.socket.remoteAddress?.replace(/^::ffff:/, '') ?? '';
    if (!/^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(address)) return false;
    if (!publicHosts.has(request.headers.host) || !request.url?.startsWith('/') || request.url.startsWith('//')) return false;
    if (request.headers['sec-fetch-site'] === 'cross-site') return false;
    if (request.headers.origin !== undefined) {
      try { const origin = new URL(request.headers.origin); if (origin.protocol !== 'http:' || origin.host !== request.headers.host) return false; }
      catch { return false; }
    }
    return true;
  };
  const headers = async request => ({ ...request.headers, host: upstreamHost, cookie: await cookie(),
    ...(request.headers.origin === undefined ? {} : { origin: `http://${upstreamHost}` }) });
  const upstreamPath = request => {
    const url = new URL(request.url, 'http://lan.invalid');
    if (url.pathname !== '/' || !url.searchParams.has('token')) return request.url;
    url.searchParams.delete('token');
    return `${url.pathname}${url.search}`;
  };
  const isNativeCookie = value => cached.value.split('; ').some(cookie => cookie.split('=')[0] === value.split('=')[0]);
  const server = http.createServer(async (request, response) => {
    if (!trusted(request)) { response.writeHead(403); response.end('Forbidden'); return; }
    if (draining) { response.writeHead(503, { 'retry-after': '2' }); response.end('Workbench maintenance'); return; }
    inFlight++;
    let finished = false;
    let receivedEnd = false;
    const done = () => { if (!finished) { finished = true; inFlight--; } };
    try {
      const upstreamHeaders = await headers(request);
      if (draining) { done(); response.writeHead(503); response.end('Workbench maintenance'); return; }
      const remote = http.request({ hostname: '127.0.0.1', port: upstreamPort, method: request.method,
        path: upstreamPath(request), headers: upstreamHeaders }, incoming => {
        const responseHeaders = { ...incoming.headers };
        if (responseHeaders['set-cookie']) responseHeaders['set-cookie'] = responseHeaders['set-cookie'].filter(value => !isNativeCookie(value));
        response.writeHead(incoming.statusCode ?? 502, responseHeaders); incoming.pipe(response);
        incoming.on('error', () => response.destroy());
        incoming.once('end', () => { receivedEnd = true; done(); });
      });
      request.on('aborted', () => remote.destroy());
      remote.once('close', () => {
        if (!receivedEnd && !['GET', 'HEAD'].includes(request.method)) unsettledWrites++;
        done();
      });
      request.on('error', () => remote.destroy());
      response.on('error', () => remote.destroy());
      response.on('close', () => { if (!response.writableEnded) remote.destroy(); });
      remote.on('error', () => { if (!response.headersSent) response.writeHead(502); response.end('Native host unavailable'); });
      request.pipe(remote);
    } catch { done(); response.writeHead(502); response.end('Native host unavailable'); }
  });
  const trackConnection = socket => { connections.add(socket); socket.on('close', () => connections.delete(socket)); };
  server.on('connection', trackConnection);
  server.on('upgrade', async (request, socket, head) => {
    socket.on('error', () => socket.destroy());
    if (!trusted(request)) { socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'); return; }
    if (draining) { socket.end('HTTP/1.1 503 Maintenance\r\nConnection: close\r\n\r\n'); return; }
    webSockets.add(socket); socket.on('close', () => webSockets.delete(socket));
    try {
      const upstreamHeaders = await headers(request);
      if (socket.destroyed) return;
      const remote = http.request({ hostname: '127.0.0.1', port: upstreamPort, path: upstreamPath(request), headers: upstreamHeaders });
      remote.on('upgrade', (response, upstream, upstreamHead) => {
        connections.add(upstream); upstream.on('close', () => connections.delete(upstream));
        const rawHeaders = response.rawHeaders.reduce((text, value, i, all) => i % 2
          || value.toLowerCase() === 'set-cookie' && isNativeCookie(all[i + 1]) ? text : `${text}${value}: ${all[i + 1]}\r\n`, '');
        socket.write(`HTTP/1.1 ${response.statusCode} ${response.statusMessage}\r\n${rawHeaders}\r\n`);
        if (upstreamHead.length) socket.write(upstreamHead);
        if (head.length) upstream.write(head);
        socket.on('error', () => upstream.destroy()); upstream.on('error', () => socket.destroy());
        socket.on('close', () => upstream.destroy()); upstream.on('close', () => socket.destroy());
        upstream.pipe(socket); socket.pipe(upstream);
      });
      remote.on('response', response => { response.resume(); socket.end(`HTTP/1.1 ${response.statusCode} Rejected\r\nConnection: close\r\n\r\n`); });
      remote.on('error', () => socket.destroy()); remote.end();
    } catch { socket.destroy(); }
  });
  const readyDeadline = Date.now() + 15000;
  for (;;) {
    try { await cookie(); break; }
    catch (error) { if (Date.now() >= readyDeadline) throw error; await new Promise(resolve => setTimeout(resolve, 100)); }
  }
  const servers = [server];
  let closeControl;
  if (upstreamPort !== port) {
    const local = http.createServer(server.listeners('request')[0]);
    local.on('upgrade', server.listeners('upgrade')[0]);
    local.on('connection', trackConnection);
    servers.push(local);
  }
  const close = async () => { await closeControl?.(); for (const socket of connections) socket.destroy(); await Promise.all(servers.map(item => new Promise(resolve => item.close(resolve)))); };
  try {
    if (controlPath) closeControl = await startWorkbenchControl({ path: controlPath, instance,
      resume: () => { draining = false; },
      drain: async () => {
        draining = true;
        if (webSockets.size > 0) throw new Error('Native connections remain open');
        const deadline = Date.now() + 5000;
        while (inFlight > 0 && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
        if (inFlight > 0 || unsettledWrites > 0) throw new Error('Native requests lack an observed completion');
      },
      inspect: async () => ({ draining, inFlight, openWebSockets: webSockets.size, unsettledWrites, ...await nativeActivity(upstreamPort, cookie) }),
    });
    for (const [index, item] of servers.entries()) await new Promise((resolve, reject) => {
      item.once('error', reject); item.listen(port, index === 0 ? host : '127.0.0.1', resolve);
    });
  } catch (error) { await close(); throw error; }
  return { server, close };
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const gateway = await startLanGateway({ host: process.env.GENIEYUMI_LAN_IP, name: process.env.GENIEYUMI_LAN_NAME,
    port: Number(process.env.GENIEYUMI_WEB_PORT), token: process.env.GENIEYUMI_NATIVE_WEB_TOKEN,
    upstreamPort: Number(process.env.GENIEYUMI_NATIVE_WEB_PORT ?? process.env.GENIEYUMI_WEB_PORT),
    controlPath: process.env.GENIEYUMI_SERVICE_CONTROL, instance: process.env.GENIEYUMI_SERVICE_INSTANCE });
  console.log(`LAN HTTP ready: http://${process.env.GENIEYUMI_LAN_NAME}:${process.env.GENIEYUMI_WEB_PORT}/`);
  const stop = async () => { await gateway.close(); process.exit(0); };
  process.once('SIGTERM', stop); process.once('SIGINT', stop);
}
