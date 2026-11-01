// @vitest-environment node
import { createHmac } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createWebhookTransport,
  isPublicAddress,
  signPayload,
  webhookUrlProblem,
} from './webhook-transport';

let server: Server | undefined;
afterEach(
  () =>
    new Promise<void>((resolve) => {
      if (!server) return resolve();
      server.closeAllConnections();
      server.close(() => resolve());
      server = undefined;
    })
);
/** A local receiver; `respond` controls each reply. */
async function receiver(
  respond: (request: IncomingMessage, body: string) => number | null
) {
  const received: { headers: IncomingMessage['headers']; body: string }[] = [];
  server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => (body += chunk));
    request.on('end', () => {
      received.push({ headers: request.headers, body });
      const status = respond(request, body);
      if (status === null) return; // never answer
      response.writeHead(status, { Location: 'https://example.com/elsewhere' });
      response.end('x'.repeat(10000));
    });
  });
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return { received, url: `http://receiver.test:${port}/hook` };
}
const local = (
  _host: string,
  callback: (
    error: Error | null,
    addresses: { address: string; family: number }[]
  ) => void
) => callback(null, [{ address: '127.0.0.1', family: 4 }]);

describe('address policy', () => {
  it('allows public addresses and refuses private, loopback and reserved ranges', () => {
    for (const address of [
      '8.8.8.8',
      '1.1.1.1',
      '::ffff:8.8.8.8',
      '2606:4700:4700::1111',
    ])
      expect(isPublicAddress(address), address).toBe(true);
    for (const address of [
      '127.0.0.1',
      '10.0.0.5',
      '172.20.1.1',
      '192.168.1.10',
      '169.254.169.254',
      '100.64.0.1',
      '0.0.0.0',
      '224.0.0.1',
      '255.255.255.255',
      '198.18.0.1',
      '::1',
      '::',
      '::ffff:127.0.0.1',
      'fe80::1',
      'fd00::1',
      'ff02::1',
      '64:ff9b::7f00:1',
      '2002:7f00:1::',
      '::7f00:1',
      '::a9fe:a9fe',
      '::ffff:0:7f00:1',
      'fec0::1',
      'not-an-ip',
    ])
      expect(isPublicAddress(address), address).toBe(false);
  });

  it('accepts only public https URLs without credentials', () => {
    expect(webhookUrlProblem('https://hooks.example.com/a?b=c')).toBeNull();
    expect(webhookUrlProblem('https://8.8.8.8/hook')).toBeNull();
    expect(webhookUrlProblem('https://[2606:4700:4700::1111]/hook')).toBeNull();
    expect(webhookUrlProblem('https://hooks.example.com:65535/')).toBeNull();
    for (const url of [
      'ftp://hooks.example.com/',
      'https://hooks.example.com:80/',
      'https://[fd00::1]/',
      'https://router.home.arpa/',
      'https://svc.internal/',
      'https://a:b@hooks.example.com/',
    ])
      expect(webhookUrlProblem(url), url).not.toBeNull();
  });
});

describe('signatures', () => {
  it('signs the timestamp and body with HMAC-SHA256', () => {
    const expected = createHmac('sha256', 'whsec_test')
      .update('1700000000.{"a":1}')
      .digest('hex');
    expect(signPayload('whsec_test', '{"a":1}', 1700000000999)).toBe(
      't=1700000000,v1=' + expected
    );
    expect(signPayload('other', '{"a":1}', 1700000000999)).not.toBe(
      signPayload('whsec_test', '{"a":1}', 1700000000999)
    );
  });
});

describe('transport', () => {
  it('posts the body with headers to the vetted address and ignores redirects', async () => {
    const target = await receiver(() => 302);
    const send = createWebhookTransport({
      resolve: local,
      allowAddress: () => true,
    });
    const result = await send({
      url: target.url,
      body: '{"event":"webhook.test"}',
      headers: { 'Content-Type': 'application/json', 'X-Test': 'yes' },
    });
    expect(result).toEqual({ status: 302 });
    expect(target.received).toHaveLength(1);
    expect(target.received[0].body).toBe('{"event":"webhook.test"}');
    expect(target.received[0].headers).toMatchObject({
      'content-type': 'application/json',
      'x-test': 'yes',
      'content-length': '24',
      host: expect.stringContaining('receiver.test'),
    });
  });

  it('refuses hosts that resolve to private addresses and private IP literals', async () => {
    const target = await receiver(() => 200);
    const send = createWebhookTransport({ resolve: local });
    await expect(
      send({ url: target.url, body: '{}', headers: {} })
    ).rejects.toThrow('non-public address');
    const port = new URL(target.url).port;
    await expect(
      send({ url: `http://127.0.0.1:${port}/hook`, body: '{}', headers: {} })
    ).rejects.toThrow('not a public address');
    // Mixed answers are refused too: one private address is enough.
    const mixed = createWebhookTransport({
      resolve: (_host, callback) =>
        callback(null, [
          { address: '8.8.8.8', family: 4 },
          { address: '10.0.0.1', family: 4 },
        ]),
    });
    await expect(
      mixed({ url: target.url, body: '{}', headers: {} })
    ).rejects.toThrow('non-public address');
    const empty = createWebhookTransport({
      resolve: (_host, callback) => callback(null, []),
    });
    await expect(
      empty({ url: target.url, body: '{}', headers: {} })
    ).rejects.toThrow('non-public address');
    const failing = createWebhookTransport({
      resolve: (_host, callback) => callback(new Error('ENOTFOUND'), []),
    });
    await expect(
      failing({ url: target.url, body: '{}', headers: {} })
    ).rejects.toThrow('ENOTFOUND');
    expect(target.received).toHaveLength(0);
  });

  it('bounds name resolution and trickled responses by one overall deadline', async () => {
    const hanging = createWebhookTransport({
      resolve: () => {},
      allowAddress: () => true,
      timeoutMs: 100,
    });
    const started = Date.now();
    await expect(
      hanging({ url: 'http://receiver.test/hook', body: '{}', headers: {} })
    ).rejects.toThrow('No response within 100 ms.');
    expect(Date.now() - started).toBeLessThan(1000);
    // A server that never finishes its status line cannot keep the idle timer alive.
    server = createServer((request) => {
      request.resume();
      request.on('end', () => {
        const socket = request.socket;
        const line = 'HTTP/1.1 200 OK\r\n';
        let index = 0;
        const drip = setInterval(() => {
          if (socket.destroyed || index >= line.length)
            return clearInterval(drip);
          socket.write(line[index++]);
        }, 30);
      });
    });
    await new Promise<void>((resolve) =>
      server!.listen(0, '127.0.0.1', resolve)
    );
    const { port } = server.address() as AddressInfo;
    const slow = createWebhookTransport({
      resolve: local,
      allowAddress: () => true,
      timeoutMs: 200,
    });
    const begun = Date.now();
    await expect(
      slow({
        url: `http://receiver.test:${port}/hook`,
        body: '{}',
        headers: {},
      })
    ).rejects.toThrow('No response within 200 ms.');
    expect(Date.now() - begun).toBeLessThan(450);
  });

  it('gives up on endpoints that do not answer in time', async () => {
    const target = await receiver(() => null);
    const send = createWebhookTransport({
      resolve: local,
      allowAddress: () => true,
      timeoutMs: 100,
    });
    await expect(
      send({ url: target.url, body: '{}', headers: {} })
    ).rejects.toThrow('No response within 100 ms.');
  });
});
