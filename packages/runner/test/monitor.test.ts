import type { PipelineStatus } from '@boardwright/core';
import {
  describe,
  expect,
  it,
} from 'vitest';
import {
  listenMonitor,
  monitorHandler,
  type MonitorOptions,
} from '../src/monitor.ts';

const HOST = '127.0.0.1:4317';

function status(title = 'Roadmap'): PipelineStatus {
  return {
    generatedAt: new Date('2026-12-04T12:00:00Z'),
    boardTitle: title,
    statuses: ['Todo'],
    items: [],
    recentRuns: [],
    counts: {
      inFlight: 0,
      doneInWindow: 0,
      byStatus: {},
      runsInWindow: {
        started: 0,
        succeeded: 0,
        failed: 0,
        blocked: 0,
        denied: 0,
        paused: 0,
        gaveUp: 0,
      },
      waitingForTrigger: 0,
      outsideAllowlist: 0,
    },
    lastRunAt: undefined,
    windowDays: 7,
  };
}

function handlerWith(overrides: Partial<MonitorOptions> = {}): {
  handler: ReturnType<typeof monitorHandler>;
  reads: () => number;
  clock: { ms: number };
} {
  let reads = 0;
  const clock = { ms: 0 };

  const handler = monitorHandler({
    read: () => {
      reads += 1;

      return Promise.resolve(status(`Read ${reads}`));
    },
    cacheMs: 60_000,
    now: () => clock.ms,
    allowedHosts: [HOST],
    ...overrides,
  });

  return {
    handler,
    reads: () => reads,
    clock,
  };
}

function get(
  url: string,
  host = HOST,
): {
  method: string;
  url: string;
  host: string;
} {
  return {
    method: 'GET',
    url,
    host,
  };
}

describe('monitorHandler', () => {
  it('serves the page, self-contained and with a strict content security policy', async () => {
    const { handler } = handlerWith();
    const response = await handler(get('/'));

    expect(response.status).toBe(200);
    expect(response.headers['content-type']).toBe('text/html; charset=utf-8');
    expect(response.headers['content-security-policy']).toContain("default-src 'none'");
    expect(response.body).toContain('fetch("/api/status"');
    expect(response.body).not.toMatch(/<script[^>]+src=|<link[^>]+href=/u);
    expect(response.body).not.toContain('innerHTML');

    for (const section of [
      'Needs you',
      'Running now',
      'Queue',
      'Recent activity',
      'Filter by repository',
    ]) {
      expect(response.body).toContain(section);
    }
  });

  it('serves the status as JSON and reads GitHub at most once per cache interval', async () => {
    const {
      handler,
      reads,
      clock,
    } = handlerWith();

    const first = await handler(get('/api/status'));

    expect(first.status).toBe(200);
    expect(first.headers['content-type']).toBe('application/json; charset=utf-8');
    expect((JSON.parse(first.body) as { boardTitle: string }).boardTitle).toBe('Read 1');

    clock.ms = 59_999;
    await handler(get('/api/status?again'));
    expect(reads()).toBe(1);

    clock.ms = 60_000;

    const later = await handler(get('/api/status'));

    expect((JSON.parse(later.body) as { boardTitle: string }).boardTitle).toBe('Read 2');
  });

  it('answers a failed read with 502 and does not keep the failure', async () => {
    let calls = 0;

    const { handler } = handlerWith({
      read: () => {
        calls += 1;

        return calls === 1 ? Promise.reject(new Error('Bad credentials')) : Promise.resolve(status());
      },
    });

    const failed = await handler(get('/api/status'));

    expect(failed.status).toBe(502);
    expect(JSON.parse(failed.body)).toEqual({ error: 'Bad credentials' });
    expect((await handler(get('/api/status'))).status).toBe(200);
  });

  it('refuses another host, any method but GET and an unknown path', async () => {
    const { handler } = handlerWith();

    expect((await handler(get(
      '/api/status',
      'attacker.example:4317',
    ))).status).toBe(403);

    expect((await handler({
      method: 'GET',
      url: '/',
      host: undefined,
    })).status).toBe(403);

    expect((await handler({
      method: 'POST',
      url: '/api/status',
      host: HOST,
    })).status).toBe(405);

    expect((await handler(get('/nothing'))).status).toBe(404);
  });
});

describe('listenMonitor', () => {
  it('listens on 127.0.0.1, answers through the handler and stops', async () => {
    const monitor = await listenMonitor(
      0,
      (host) => monitorHandler({
        read: () => Promise.resolve(status()),
        cacheMs: 1,
        now: () => 0,
        allowedHosts: [host],
      }),
    );

    expect(monitor.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/u);

    const response = await fetch(new URL(
      'api/status',
      monitor.url,
    ));

    expect(response.status).toBe(200);
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(((await response.json()) as { boardTitle: string }).boardTitle).toBe('Roadmap');

    await monitor.close();
  });

  it('rejects when the port is taken', async () => {
    const first = await listenMonitor(
      0,
      () => () => Promise.reject(new Error('unused')),
    );

    const port = Number(new URL(first.url).port);

    await expect(listenMonitor(
      port,
      () => () => Promise.reject(new Error('unused')),
    )).rejects.toThrow(/EADDRINUSE/u);

    await first.close();
  });

  it('answers 400 when the handler fails', async () => {
    const monitor = await listenMonitor(
      0,
      () => () => Promise.reject(new Error('boom')),
    );

    expect((await fetch(monitor.url)).status).toBe(400);

    await monitor.close();
  });
});
