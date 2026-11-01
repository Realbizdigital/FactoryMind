import { createHmac } from 'node:crypto';
import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIP } from 'node:net';

/**
 * Outbound webhook delivery that cannot be pointed at the server's own network.
 *
 * Every address a host name resolves to must be public; the connection then uses the
 * vetted address itself, so a second DNS answer (rebinding) cannot redirect it. Redirects
 * are never followed and responses are discarded after the status line.
 */
// IPv4-mapped IPv6 addresses (::ffff:a.b.c.d) are checked against the IPv4 rules by BlockList.
const blocked = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const)
  blocked.addSubnet(network, prefix, 'ipv4');
for (const [network, prefix] of [
  // Unspecified, loopback and the deprecated IPv4-compatible form (::a.b.c.d).
  ['::', 96],
  // IPv4-translated addresses (::ffff:0:a.b.c.d).
  ['::ffff:0:0:0', 96],
  ['64:ff9b::', 96],
  ['64:ff9b:1::', 48],
  ['100::', 64],
  ['2001::', 23],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['fc00::', 7],
  ['fe80::', 10],
  ['fec0::', 10],
  ['ff00::', 8],
] as const)
  blocked.addSubnet(network, prefix, 'ipv6');

/** Whether an IP address is publicly routable (not loopback, private, link-local, reserved...). */
export function isPublicAddress(address: string) {
  const family = isIP(address);
  if (!family) return false;
  return !blocked.check(address, family === 6 ? 'ipv6' : 'ipv4');
}

/** Host names that only make sense inside a private network. */
const privateNames =
  /(^|\.)(localhost|local|internal|intranet|lan|home\.arpa)$/i;

/**
 * Validate a webhook URL when it is saved. Returns an error message, or null when the URL
 * is acceptable. Resolution is checked again at every delivery.
 */
export function webhookUrlProblem(value: string) {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return 'Enter an absolute https:// URL.';
  }
  if (url.protocol !== 'https:') return 'Webhook URLs must use https://.';
  if (url.username || url.password)
    return 'Webhook URLs cannot contain credentials; use the signing secret instead.';
  const port = url.port ? Number(url.port) : 443;
  if (port !== 443 && port < 1024)
    return 'Use port 443 or a port from 1024 upward.';
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (isIP(host) ? !isPublicAddress(host) : privateNames.test(host))
    return 'Webhook URLs must point to a public internet address.';
  if (!isIP(host) && !host.includes('.'))
    return 'Use a fully qualified host name.';
  return null;
}

/** The value of the X-FactoryMind-Signature header for a request body. */
export function signPayload(secret: string, body: string, timestamp: number) {
  const seconds = Math.floor(timestamp / 1000);
  const mac = createHmac('sha256', secret)
    .update(`${seconds}.${body}`)
    .digest('hex');
  return `t=${seconds},v1=${mac}`;
}

export type WebhookRequest = {
  url: string;
  body: string;
  headers: Record<string, string>;
};
export type WebhookResponse = { status: number };
export type WebhookTransport = (
  request: WebhookRequest
) => Promise<WebhookResponse>;

type Resolver = (
  host: string,
  callback: (error: Error | null, addresses: LookupAddress[]) => void
) => void;
const systemResolver: Resolver = (host, callback) =>
  dnsLookup(host, { all: true, verbatim: true }, callback);

/**
 * Build a transport. Tests can substitute the resolver or the address policy; production
 * uses the system resolver and allows only public addresses.
 */
export function createWebhookTransport({
  resolve = systemResolver,
  allowAddress = isPublicAddress,
  timeoutMs = 10000,
}: {
  resolve?: Resolver;
  allowAddress?: (address: string) => boolean;
  timeoutMs?: number;
} = {}): WebhookTransport {
  return ({ url, body, headers }) =>
    new Promise((resolvePromise, reject) => {
      const target = new URL(url);
      const literal = target.hostname.replace(/^\[|\]$/g, '');
      // Node connects to IP literals without calling `lookup`, so vet them here.
      if (isIP(literal) && !allowAddress(literal)) {
        reject(new Error('The webhook host is not a public address.'));
        return;
      }
      let settled = false;
      const finish = (outcome: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(deadline);
        outcome();
      };
      const send = target.protocol === 'https:' ? httpsRequest : httpRequest;
      const outgoing = send(
        target,
        {
          method: 'POST',
          agent: false,
          headers: {
            ...headers,
            'Content-Length': String(Buffer.byteLength(body)),
          },
          lookup: (hostname, options, callback) =>
            resolve(hostname, (error, addresses) => {
              if (error) return callback(error, '', 4);
              if (
                !addresses.length ||
                addresses.some((entry) => !allowAddress(entry.address))
              )
                return callback(
                  new Error(
                    'The webhook host resolved to a non-public address.'
                  ),
                  '',
                  4
                );
              if ((options as { all?: boolean }).all)
                return (
                  callback as unknown as (
                    error: null,
                    addresses: LookupAddress[]
                  ) => void
                )(null, addresses);
              callback(null, addresses[0].address, addresses[0].family);
            }),
        },
        (response) => {
          response.resume();
          finish(() => resolvePromise({ status: response.statusCode ?? 0 }));
          outgoing.destroy();
        }
      );
      // One deadline for the whole exchange: name resolution, connecting, TLS and the
      // status line. A socket idle timeout would not cover slow lookups or trickled bytes.
      const deadline = setTimeout(() => {
        const error = new Error(`No response within ${timeoutMs} ms.`);
        finish(() => reject(error));
        outgoing.destroy(error);
      }, timeoutMs);
      outgoing.on('error', (error) => finish(() => reject(error)));
      outgoing.end(body);
    });
}
