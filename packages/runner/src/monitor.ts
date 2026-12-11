import {
  createServer,
  type Server,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import type { PipelineStatus } from '@boardwright/core';
import { MONITOR_PAGE } from './monitor-page.ts';

/** What the monitoring server answers to one request. */
interface MonitorResponse {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}

/** One request, as the handler needs it. */
interface MonitorRequest {
  readonly method: string | undefined;
  readonly url: string | undefined;

  /** The `Host` header: only the address the server listens on is answered. */
  readonly host: string | undefined;
}

/** How the handler reads the status and how long it keeps it. */
export interface MonitorOptions {
  /** Reads the status from GitHub. */
  readonly read: () => Promise<PipelineStatus>;
  readonly cacheMs: number;

  /** The current time in milliseconds. */
  readonly now: () => number;

  /** The `host:port` values a request may name; anything else is refused. */
  readonly allowedHosts: readonly string[];
}

/** Answers one request of the monitoring server. */
export type MonitorHandler = (request: MonitorRequest) => Promise<MonitorResponse>;

/** A server that listens, with the address it got and a way to stop it. */
export interface ListeningMonitor {
  readonly url: string;
  close(): Promise<void>;
}

const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;
const HTTP_UNAVAILABLE = 503;
const HTTP_BAD_GATEWAY = 502;
const HTTP_FORBIDDEN = 403;
const HTTP_NOT_FOUND = 404;
const HTTP_METHOD_NOT_ALLOWED = 405;

/** The only address the server binds to: the screen is for this machine. */
const MONITOR_HOST = '127.0.0.1';

const SECURITY_HEADERS = {
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'content-security-policy': [
    "default-src 'none'",
    "script-src 'unsafe-inline'",
    "style-src 'unsafe-inline'",
    "connect-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join('; '),
};

const JSON_TYPE = 'application/json; charset=utf-8';

function json(
  status: number,
  value: unknown,
): MonitorResponse {
  return {
    status,
    headers: {
      ...SECURITY_HEADERS,
      'content-type': JSON_TYPE,
    },
    body: JSON.stringify(value),
  };
}

/**
 * The monitoring server's routes: `GET /` (the page) and `GET /api/status` (the status as JSON).
 *
 * @remarks
 * The status is read at most once per `cacheMs`, however many pages are open, so the screen does not
 * spend the token's rate limit; a failed read is not cached. A request naming another host is refused,
 * so a web page that rebinds its domain to this machine cannot read the status.
 */
export function monitorHandler(options: MonitorOptions): MonitorHandler {
  let cached: {
    readonly at: number;
    readonly status: Promise<PipelineStatus>;
  } | undefined;

  const statusOf = (): Promise<PipelineStatus> => {
    const now = options.now();

    if (
      cached === undefined
      || now - cached.at >= options.cacheMs
    ) {
      const status = options.read();

      cached = {
        at: now,
        status,
      };

      status.catch(() => {
        if (cached?.status === status) {
          cached = undefined;
        }
      });
    }

    return cached.status;
  };

  return async (request) => {
    if (
      request.host === undefined
      || !options.allowedHosts.includes(request.host)
    ) {
      return json(
        HTTP_FORBIDDEN,
        { error: 'Unknown host.' },
      );
    }

    if (request.method !== 'GET') {
      return json(
        HTTP_METHOD_NOT_ALLOWED,
        { error: 'The monitoring server only reads.' },
      );
    }

    const path = new URL(
      request.url ?? '/',
      'http://localhost',
    ).pathname;

    if (path === '/') {
      return {
        status: HTTP_OK,
        headers: {
          ...SECURITY_HEADERS,
          'content-type': 'text/html; charset=utf-8',
        },
        body: MONITOR_PAGE,
      };
    }

    if (path !== '/api/status') {
      return json(
        HTTP_NOT_FOUND,
        { error: 'Not found.' },
      );
    }

    try {
      return json(
        HTTP_OK,
        await statusOf(),
      );
    } catch (error) {
      return json(
        HTTP_BAD_GATEWAY,
        { error: error instanceof Error ? error.message : String(error) },
      );
    }
  };
}

/**
 * Serves the handler on `127.0.0.1` and the given port; port 0 takes any free port.
 *
 * @throws {@link Error} when the port cannot be bound, for example because it is taken.
 */
export function listenMonitor(
  port: number,
  handler: (host: string) => MonitorHandler,
): Promise<ListeningMonitor> {
  return new Promise((
    resolve,
    reject,
  ) => {
    let handle: MonitorHandler | undefined;

    const server = createServer((
      request,
      response,
    ) => {
      const answer = handle?.({
        method: request.method,
        url: request.url,
        host: request.headers.host,
      }) ?? Promise.resolve(json(
        HTTP_UNAVAILABLE,
        { error: 'Not listening yet.' },
      ));

      void answer.catch(() => json(
        HTTP_BAD_REQUEST,
        { error: 'Bad request.' },
      )).then((reply) => {
        response.writeHead(
          reply.status,
          reply.headers,
        );

        response.end(reply.body);
      });
    });

    server.once(
      'error',
      reject,
    );

    server.listen(
      port,
      MONITOR_HOST,
      () => {
        const address = server.address() as AddressInfo;
        const host = `${MONITOR_HOST}:${address.port}`;

        handle = handler(host);

        resolve({
          url: `http://${host}/`,
          close: () => closeServer(server),
        });
      },
    );
  });
}

function closeServer(server: Server): Promise<void> {
  server.closeAllConnections();

  return new Promise((resolve) => {
    server.close(() => {
      resolve();
    });
  });
}
