/*
 * 환율 조회 서비스의 응답 환율 방향, 외부 갱신 single-flight 단위 테스트.
 *
 * DB(currencies.repository)는 메모리 저장소로, 외부 API(exchangeApi)는 호출 횟수를 세는
 * 모킹으로 바꿔, 데이터가 오래된 순간 동시 요청이 몰려도 외부 호출이 1회만 나가는지 검증한다.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import * as exchangeApi from '../../src/api/exchangeApi.js';
import * as repository from '../../src/repositories/currencies.repository.js';
import {
  getExchangeRates,
  updateAllRates,
} from '../../src/services/currencies.service.js';

interface Row {
  id: string;
  baseCode: string;
  quoteCode: string;
  rate: number;
  provider: string;
  fetchedAt: Date;
  expiresAt: Date | null;
}

// 통화별 최신 1건만 들고 있는 메모리 저장소
let latest: Row[] = [];

const yesterday = () => {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return new Date(d.getTime() - 3600_000);
};

vi.mock('../../src/repositories/currencies.repository.js', () => ({
  findLatestRates: vi.fn(async (baseCode: string, quoteCodes: string[]) =>
    latest.filter(
      r =>
        r.baseCode === baseCode &&
        (quoteCodes.length === 0 || quoteCodes.includes(r.quoteCode)),
    ),
  ),
  createManyRates: vi.fn(
    async (baseCode: string, rates: Record<string, number>) => {
      const fetchedAt = new Date();
      latest = latest.filter(r => r.baseCode !== baseCode);
      for (const [quoteCode, rate] of Object.entries(rates)) {
        latest.push({
          id: `${baseCode}-${quoteCode}-${fetchedAt.getTime()}`,
          baseCode,
          quoteCode,
          rate,
          provider: 'ExchangeRate-API',
          fetchedAt,
          expiresAt: null,
        });
      }
      return { count: Object.keys(rates).length };
    },
  ),
}));

vi.mock('../../src/api/exchangeApi.js', () => ({
  fetchLatestRates: vi.fn(),
}));

const fetchMock = vi.mocked(exchangeApi.fetchLatestRates);
const createManyMock = vi.mocked(repository.createManyRates);

// 외부 API 응답을 직접 풀어 줄 수 있게 해서, 응답 전에 동시 요청이 겹치는 상황을 만든다
function deferredFetch() {
  const pending: { resolve: () => void; reject: (err: Error) => void }[] = [];
  fetchMock.mockImplementation(
    baseCode =>
      new Promise((res, rej) => {
        pending.push({
          resolve: () =>
            res({
              baseCode,
              rates: { USD: 0.00072, JPY: 0.11 },
              expiresAt: new Date(),
            }),
          reject: rej,
        });
      }),
  );
  return {
    resolve: () => pending.forEach(p => p.resolve()),
    reject: (err: Error) => pending.forEach(p => p.reject(err)),
  };
}

const flush = () => new Promise(r => setTimeout(r, 0));

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  latest = [
    {
      id: 'old-usd',
      baseCode: 'KRW',
      quoteCode: 'USD',
      rate: 0.0007,
      provider: 'ExchangeRate-API',
      fetchedAt: yesterday(),
      expiresAt: null,
    },
  ];
});

describe('getExchangeRates 응답 환율 방향', () => {
  // 제공처가 주는 방향 그대로 저장된 값 (1 KRW = n 외화)
  const store = (rates: Record<string, number>) => {
    latest = Object.entries(rates).map(([quoteCode, rate]) => ({
      id: `today-${quoteCode}`,
      baseCode: 'KRW',
      quoteCode,
      rate,
      provider: 'ExchangeRate-API',
      fetchedAt: new Date(),
      expiresAt: null,
    }));
  };
  const rateOf = async (quoteCode: string) =>
    (await getExchangeRates('KRW', [quoteCode])).rates[0]!.rate;

  it('외화 1단위가 원화로 얼마인지 응답해, 금액에 곱하면 원화가 된다', async () => {
    store({ USD: 0.00075, JPY: 0.121191 });

    expect(Math.round(100 * (await rateOf('USD')))).toBe(133333);
    expect(Math.round(10000 * (await rateOf('JPY')))).toBe(82514);
  });

  it('1원보다 가치가 작은 통화도 같은 방향으로 응답한다', async () => {
    store({ VND: 19.545953 });

    expect(await rateOf('VND')).toBe(0.051161);
  });

  it('외부 갱신이 실패해 이전 값으로 응답할 때도 방향이 같다', async () => {
    fetchMock.mockRejectedValue(new Error('quota exceeded'));

    // beforeEach 가 넣어 둔 어제 값: 1 KRW = 0.0007 USD
    expect(await rateOf('USD')).toBe(1428.571429);
  });
});

describe('getExchangeRates 외부 갱신 single-flight', () => {
  it('데이터가 오래된 상태에서 동시 요청 20건이 와도 외부 호출과 저장은 1회다', async () => {
    const api = deferredFetch();

    const requests = Array.from({ length: 20 }, () =>
      getExchangeRates('KRW', ['USD']),
    );
    await flush();
    api.resolve();
    const results = await Promise.all(requests);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(createManyMock).toHaveBeenCalledTimes(1);
    for (const res of results) {
      expect(res.rates).toHaveLength(1);
      expect(res.rates[0].rate).toBe(1388.888889); // 1 / 0.00072
    }
  });

  it('기준 통화가 다르면 갱신을 따로 한다', async () => {
    const api = deferredFetch();

    const requests = [
      getExchangeRates('KRW', ['USD']),
      getExchangeRates('KRW', ['USD']),
      getExchangeRates('USD', []),
    ];
    await flush();
    api.resolve();
    await Promise.allSettled(requests);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls.map(c => c[0]).sort()).toEqual(['KRW', 'USD']);
  });

  it('갱신이 실패하면 기다리던 요청 모두 저장된 이전 값으로 응답하고, 다음 요청은 다시 갱신을 시도한다', async () => {
    const api = deferredFetch();

    const requests = Array.from({ length: 5 }, () =>
      getExchangeRates('KRW', ['USD']),
    );
    await flush();
    api.reject(new Error('quota exceeded'));
    const results = await Promise.all(requests);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    for (const res of results) {
      expect(res.rates[0].id).toBe('old-usd');
    }

    // 실패한 Promise 가 Map 에 남아 있지 않아야 다음 요청이 다시 갱신한다
    const retry = deferredFetch();
    const next = getExchangeRates('KRW', ['USD']);
    await flush();
    retry.resolve();
    await next;
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('정기 스케줄러 갱신이 진행 중이면 요청은 같은 갱신을 기다린다', async () => {
    const api = deferredFetch();

    const scheduled = updateAllRates();
    const request = getExchangeRates('KRW', ['USD']);
    await flush();
    api.resolve();
    await Promise.all([scheduled, request]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(createManyMock).toHaveBeenCalledTimes(1);
  });

  it('오늘 데이터가 있으면 외부 API 를 부르지 않는다', async () => {
    latest[0].fetchedAt = new Date();

    for (let i = 0; i < 10; i++) {
      await getExchangeRates('KRW', ['USD']);
    }

    expect(fetchMock).not.toHaveBeenCalled();
  });
});
