'use strict';
/** Talks to the SidePiper server: one long-lived event stream, plus ordinary requests. Reconnects on its own. */
const http = require('node:http');
const https = require('node:https');
const { EventEmitter } = require('node:events');

const STALE_MS = 40000; // the server sends something at least every 15 seconds

/** Tidies what the user typed, and refuses to send the key unencrypted over the internet. */
function parseServerUrl(input) {
  let text = String(input || '').trim();
  if (!text) throw new Error('Enter the server address.');
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = `${isPrivateHost(text.split(/[:/]/)[0]) ? 'http' : 'https'}://${text}`;
  let url;
  try { url = new URL(text); } catch { throw new Error('That does not look like a web address.'); }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('The address must start with https://');
  if (url.username || url.password) throw new Error('Leave the username and password out of the address.');
  if (url.protocol === 'http:' && !isPrivateHost(url.hostname)) throw new Error('This address is not encrypted. Use one that starts with https://');
  return { href: url.origin + url.pathname.replace(/\/+$/, ''), unencrypted: url.protocol === 'http:' && !isLoopback(url.hostname) };
}
const isLoopback = (h) => h === 'localhost' || h === '[::1]' || /^127\./.test(h);
const isPrivateHost = (h) => isLoopback(h) || /\.local$/i.test(h) || /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)\d/.test(h)
  || /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(h); // the last one is Tailscale's range

class Connection extends EventEmitter {
  /** @param {{url: string, key: string, project: string}} options */
  constructor({ url, key, project }) {
    super();
    this.base = url;
    this.key = key;
    this.project = project;
    this.closed = false;
    this.attempt = 0;
  }

  /** Emits 'event' for each server event and 'status' with 'connected' | 'reconnecting' | 'refused'. */
  open() {
    if (this.closed) return;
    const request = this.raw('GET', `/v1/events?project=${this.project}`);
    this.stream = request;
    let ended = false;
    const lost = () => {
      if (ended || this.closed) return;
      ended = true;
      clearInterval(watchdog);
      request.destroy();
      this.emit('status', 'reconnecting');
      const wait = Math.min(30000, 1000 * 2 ** this.attempt++) * (0.8 + Math.random() * 0.4);
      this.retry = setTimeout(() => this.open(), wait);
    };
    let heard = Date.now();
    const watchdog = setInterval(() => { if (Date.now() - heard > STALE_MS) lost(); }, 5000);
    this.watchdog = watchdog;
    request.on('error', lost);
    request.on('response', (res) => {
      if (res.statusCode === 401) {
        ended = true;
        clearInterval(watchdog);
        res.resume();
        this.emit('status', 'refused');
        return;
      }
      if (res.statusCode !== 200) { res.resume(); lost(); return; }
      this.attempt = 0;
      let buffer = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        heard = Date.now();
        buffer += chunk;
        let end;
        while ((end = buffer.indexOf('\n\n')) >= 0) {
          const block = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          if (!block.startsWith('data: ')) continue;
          const event = JSON.parse(block.slice(6));
          if (event.type === 'hello') this.emit('status', 'connected');
          this.emit('event', event);
        }
      });
      res.on('end', lost);
      res.on('error', lost);
      res.on('close', lost);
    });
    request.end();
  }

  close() {
    this.closed = true;
    clearTimeout(this.retry);
    clearInterval(this.watchdog);
    if (this.stream) this.stream.destroy();
  }

  raw(method, path, headers = {}) {
    const url = new URL(this.base + path);
    return (url.protocol === 'https:' ? https : http).request(url, { method, agent: false, headers: { Authorization: `Bearer ${this.key}`, ...headers } });
  }

  /** One request, one JSON answer. Throws an Error whose message can be shown to the user. */
  call(method, path, body) {
    return new Promise((resolve, reject) => {
      const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
      const request = this.raw(method, path, data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {});
      request.setTimeout(30000, () => request.destroy(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })));
      request.on('error', (error) => reject(new Error(explain(error))));
      request.on('response', (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => { text += chunk; });
        res.on('error', (error) => reject(new Error(explain(error))));
        res.on('end', () => {
          let json;
          try { json = JSON.parse(text); } catch { return reject(new Error('That address answered, but it is not a SidePiper server.')); }
          if (res.statusCode >= 400) return reject(Object.assign(new Error(json.error || `The server answered with error ${res.statusCode}.`), { status: res.statusCode }));
          resolve(json);
        });
      });
      request.end(data);
    });
  }
}

function explain(error) {
  switch (error.code) {
    case 'ENOTFOUND': case 'EAI_AGAIN': return 'That server address could not be found. Check the spelling and your internet connection.';
    case 'ECONNREFUSED': return 'The server is there, but SidePiper is not running on it.';
    case 'ETIMEDOUT': case 'EHOSTUNREACH': case 'ENETUNREACH': return 'The server did not answer. It may be switched off, or blocked by a firewall.';
    case 'DEPTH_ZERO_SELF_SIGNED_CERT': case 'SELF_SIGNED_CERT_IN_CHAIN': case 'UNABLE_TO_VERIFY_LEAF_SIGNATURE': case 'ERR_TLS_CERT_ALTNAME_INVALID': case 'CERT_HAS_EXPIRED':
      return 'The server\'s security certificate is not valid, so the connection was stopped.';
    default: return `Could not reach the server (${error.code || error.message}).`;
  }
}

module.exports = { Connection, parseServerUrl };
