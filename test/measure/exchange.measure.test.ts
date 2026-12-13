/*
 * [측정 2-4] 환율 조회: DB 조회 경로 vs 외부 API 호출 경로, 외부 호출 수
 *
 * getExchangeRates()(GET /currencies 의 서비스)를 실제 Postgres 에 붙여 그대로 호출한다.
 * 외부 API(fetchLatestRates)는 기본적으로 모킹해 "호출 횟수"만 센다.
 *
 * 측정 항목
 *  A. DB 조회 경로 응답 시간: 정시 스케줄러가 쌓은 스냅샷이 1일/30일/90일 분량일 때
 *     (스냅샷 1회 = 통화 163개, 하루 24회)
 *  B. 외부 호출 수
 *     B1. 오늘 데이터가 있을 때 순차 요청 N회 → 외부 호출 0회여야 한다
 *     B2. 데이터가 오래됐을 때(어제 것만) 동시 요청 M회 → 외부 호출 수
 *  C. (선택) 실제 외부 API 응답 시간: MEASURE_EXCHANGE_LIVE=1 + 실제 EXCHANGE_RATE_API_KEY
 *     (ExchangeRate-API 무료 한도를 MEASURE_LIVE_RUNS 회만큼 소모한다)
 *
 * ⚠️ ExchangeRate 테이블을 비우고 시드한다. 로컬 측정용 DB 에서만 실행한다.
 *    DATABASE_URL 호스트가 localhost/127.0.0.1 이 아니면 MEASURE_ALLOW_REMOTE=1 없이는 멈춘다.
 */
import { appendFileSync } from 'node:fs';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const LIVE = process.env.MEASURE_EXCHANGE_LIVE === '1';

const fetchMock = vi.hoisted(() => ({ calls: 0 }));

vi.mock('../../src/api/exchangeApi.js', async importActual => {
  const actual =
    await importActual<typeof import('../../src/api/exchangeApi.js')>();
  const { CURRENCY_CONSTANTS } =
    await import('../../src/constants/currency.js');
  return {
    fetchLatestRates: async (baseCode: string) => {
      fetchMock.calls += 1;
      if (process.env.MEASURE_EXCHANGE_LIVE === '1') {
        return actual.fetchLatestRates(baseCode);
      }
      const rates = Object.fromEntries(
        CURRENCY_CONSTANTS.SUPPORTED_CURRENCIES.map((c, i) => [
          c,
          1 + i / 1000,
        ]),
      );
      return { baseCode, rates, expiresAt: new Date() };
    },
  };
});

const { prisma } = await import('../../src/lib/prisma.js');
const { getExchangeRates } =
  await import('../../src/services/currencies.service.js');
const { fetchLatestRates } = await import('../../src/api/exchangeApi.js');
const { CURRENCY_CONSTANTS } = await import('../../src/constants/currency.js');

const CODES: readonly string[] = CURRENCY_CONSTANTS.SUPPORTED_CURRENCIES;
const ITER = Number(process.env.MEASURE_ITERATIONS ?? 50);
const OUT = process.env.MEASURE_OUT ?? 'test/measure/results.jsonl';

function report(name: string, data: Record<string, unknown>) {
  const line = JSON.stringify({ name, at: new Date().toISOString(), ...data });
  appendFileSync(OUT, `${line}\n`);
  process.stderr.write(`[measure:${name}] ${line}\n`);
}

function stats(samples: number[]) {
  const s = [...samples].sort((a, b) => a - b);
  const pick = (q: number) =>
    s[Math.min(s.length - 1, Math.ceil(q * s.length) - 1)];
  return {
    n: s.length,
    avg_ms: +(s.reduce((a, b) => a + b, 0) / s.length).toFixed(2),
    p50_ms: +pick(0.5).toFixed(2),
    p95_ms: +pick(0.95).toFixed(2),
    max_ms: +s[s.length - 1].toFixed(2),
  };
}

async function timedRuns(fn: () => Promise<unknown>, n: number) {
  await fn(); // 워밍업
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const t0 = performance.now();
    await fn();
    out.push(performance.now() - t0);
  }
  return stats(out);
}

// 정시 스케줄러가 days 일 동안 쌓았을 스냅샷을 만든다 (마지막 스냅샷 = endAt)
async function seedSnapshots(days: number, endAt: Date) {
  await prisma.exchangeRate.deleteMany({});
  const hours = days * 24;
  for (let h = hours - 1; h >= 0; h--) {
    const fetchedAt = new Date(endAt.getTime() - h * 3600_000);
    await prisma.exchangeRate.createMany({
      data: CODES.map((quoteCode, i) => ({
        id: `measure-${h}-${quoteCode}`,
        baseCode: 'KRW',
        quoteCode,
        rate: 1 + i / 1000,
        provider: 'MEASURE',
        fetchedAt,
        expiresAt: new Date(fetchedAt.getTime() + 3600_000),
      })),
    });
  }
  return prisma.exchangeRate.count();
}

describe('[측정] 환율 조회 DB vs 외부 API', () => {
  beforeAll(() => {
    const host = new URL(process.env.DATABASE_URL ?? '').hostname;
    if (
      !['localhost', '127.0.0.1'].includes(host) &&
      process.env.MEASURE_ALLOW_REMOTE !== '1'
    ) {
      throw new Error(
        `DATABASE_URL 호스트(${host})가 로컬이 아니다. 측정은 ExchangeRate 테이블을 지우므로 로컬 DB 에서만 실행한다.`,
      );
    }
  });

  afterAll(async () => {
    await prisma.exchangeRate.deleteMany({});
    await prisma.$disconnect();
  });

  it.skipIf(LIVE)('A. DB 조회 경로 응답 시간 (데이터 누적량별)', async () => {
    const now = new Date();
    for (const days of [1, 30, 90]) {
      const rows = await seedSnapshots(days, now);
      fetchMock.calls = 0;
      const three = await timedRuns(
        () => getExchangeRates('KRW', ['USD', 'JPY', 'EUR']),
        ITER,
      );
      const all = await timedRuns(() => getExchangeRates('KRW', []), ITER);
      report('exchange-db-path', {
        days,
        table_rows: rows,
        iterations: ITER,
        symbols_3: three,
        symbols_all: all,
        external_calls: fetchMock.calls,
      });
      expect(fetchMock.calls).toBe(0);
    }
  });

  it.skipIf(LIVE)(
    'B. 외부 호출 수 (오늘 데이터 있음 / 오래된 데이터 + 동시 요청)',
    async () => {
      const N = Number(process.env.MEASURE_SEQ_REQUESTS ?? 1000);
      const M = Number(process.env.MEASURE_CONCURRENT_REQUESTS ?? 20);

      await seedSnapshots(1, new Date());
      fetchMock.calls = 0;
      for (let i = 0; i < N; i++) {
        await getExchangeRates('KRW', ['USD']);
      }
      const freshCalls = fetchMock.calls;

      // 어제 23시 스냅샷만 있는 상태 (오늘 0시 이전 = stale)
      const yesterday = new Date();
      yesterday.setHours(0, 0, 0, 0);
      await seedSnapshots(1, new Date(yesterday.getTime() - 3600_000));
      fetchMock.calls = 0;
      await Promise.all(
        Array.from({ length: M }, () => getExchangeRates('KRW', ['USD'])),
      );
      const staleConcurrentCalls = fetchMock.calls;

      fetchMock.calls = 0;
      for (let i = 0; i < 10; i++) {
        await getExchangeRates('KRW', ['USD']);
      }
      const afterRefreshCalls = fetchMock.calls;

      report('exchange-external-calls', {
        fresh_sequential_requests: N,
        fresh_external_calls: freshCalls,
        stale_concurrent_requests: M,
        stale_external_calls: staleConcurrentCalls,
        after_refresh_sequential_requests: 10,
        after_refresh_external_calls: afterRefreshCalls,
      });
      expect(freshCalls).toBe(0);
    },
  );

  it.skipIf(!LIVE)('C. 실제 외부 API 응답 시간', async () => {
    const runs = Number(process.env.MEASURE_LIVE_RUNS ?? 5);
    const ms: number[] = [];
    for (let i = 0; i < runs; i++) {
      const t0 = performance.now();
      await fetchLatestRates('KRW');
      ms.push(performance.now() - t0);
    }
    report('exchange-live-api', { runs, ...stats(ms) });
  });
});
