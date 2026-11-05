/**
 * In-process network isolation for unit tests (Vitest setup file, runs in every test worker).
 *
 * Enforced here, inside each test worker:
 *   - net.Socket.prototype.connect: every TCP/TLS connection in Node passes through it,
 *     including node:http, node:https, node:net, node:tls and the built-in fetch (undici).
 *     Local IPC paths (Unix sockets / named pipes) stay allowed so the runner can work.
 *   - globalThis.fetch is replaced with a rejecting stub that gives a clearer message.
 *     vi.unstubAllGlobals() restores this stub, not the real fetch.
 *   - dgram (UDP) sockets refuse to send.
 *
 * NOT enforced here (depends on the execution environment):
 *   - child processes (curl, another node process), new worker_threads that skip this setup,
 *     native addons, and code that restores the original prototypes on purpose.
 * Full isolation needs an OS-level control such as a network-less container or namespace.
 */
import dgram from 'node:dgram';
import net from 'node:net';

const message = (target: string) =>
  `Network access is disabled in unit tests (attempted ${target}). Inject or stub a mock.`;

type ConnectArgs = Parameters<net.Socket['connect']>;
function describeTarget(args: ConnectArgs): { ipc: boolean; target: string } {
  // connect() is called with (options, cb), (port, host?, cb?) or (path, cb?), possibly
  // wrapped in an internal array by Node's own normalization.
  const first = (Array.isArray(args[0]) ? args[0][0] : args[0]) as unknown;
  if (typeof first === 'string') return { ipc: true, target: first };
  if (typeof first === 'number') {
    const host = typeof args[1] === 'string' ? args[1] : 'localhost';
    return { ipc: false, target: `${host}:${first}` };
  }
  const options = (first ?? {}) as { path?: string; host?: string; port?: number | string };
  if (options.path) return { ipc: true, target: options.path };
  return { ipc: false, target: `${options.host ?? 'localhost'}:${options.port ?? '?'}` };
}

const originalConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function guardedConnect(this: net.Socket, ...args: ConnectArgs) {
  const { ipc, target } = describeTarget(args);
  if (ipc) return originalConnect.apply(this, args);
  const error = new Error(message(target));
  // Emit asynchronously, like a real connection failure, without ever opening the socket.
  process.nextTick(() => this.destroy(error));
  return this;
} as typeof net.Socket.prototype.connect;

const originalSend = dgram.Socket.prototype.send;
dgram.Socket.prototype.send = function guardedSend(this: dgram.Socket) {
  void originalSend;
  throw new Error(message('UDP'));
} as typeof dgram.Socket.prototype.send;

globalThis.fetch = async (input: RequestInfo | URL) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  throw new Error(message(new URL(url).host));
};
