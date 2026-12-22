/*
 * 정산 결산표(calculateSettlement) 단위 테스트.
 *
 * DB 조회(settlement.repository)는 가짜 여행 데이터로 대체하고,
 * 참가자별 순정산액(낸 돈 − 쓸 몫)과 송금 목록 계산만 검증한다.
 */
import { Decimal } from '@prisma/client/runtime/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import * as settlementRepository from '../../src/repositories/settlement.repository.js';
import { calculateSettlement } from '../../src/services/settlement.service.js';
import {
  type Balance,
  calculateRemittances,
  MAX_EXACT_PARTICIPANTS,
  type Remittance,
} from '../../src/utils/settlement.util.js';

vi.mock('../../src/repositories/settlement.repository.js', () => ({
  getSettlementData: vi.fn(),
  getMySettlementData: vi.fn(),
}));
vi.mock('../../src/repositories/users.repository.js', () => ({
  findByUserId: vi.fn(),
}));

const OWNER_ID = 'user-owner';

type Participant = { id: string; paid: string[]; shares: string[] };

// 참가자별 결제 금액(paid)과 분담 몫(shares)으로 가짜 여행을 만든다
function mockTrip(participants: Participant[]) {
  vi.mocked(settlementRepository.getSettlementData).mockResolvedValue({
    id: 'trip-1',
    ownerUserId: OWNER_ID,
    participants: participants.map(p => ({
      id: p.id,
      name: p.id,
      expenses: p.paid.map(a => ({ amountKrw: new Decimal(a) })),
      expenseShares: p.shares.map(a => ({ shareAmountKrw: new Decimal(a) })),
    })),
  } as never);
}

// 송금 목록을 모두 실행한 뒤 참가자별 남은 순정산액 (원 단위 미만 오차 제거)
function balanceAfter(result: Awaited<ReturnType<typeof calculateSettlement>>) {
  const balance = new Map(
    result.settlementSummary.map(s => [s.participantId, s.netAmount]),
  );
  for (const r of result.remittances) {
    balance.set(r.sender.id, (balance.get(r.sender.id) ?? 0) + r.amount);
    balance.set(r.receiver.id, (balance.get(r.receiver.id) ?? 0) - r.amount);
  }
  return [...balance.values()].map(v => Math.round(v * 100) / 100);
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('calculateSettlement', () => {
  it('여행이 없으면 TRIP_NOT_FOUND', async () => {
    vi.mocked(settlementRepository.getSettlementData).mockResolvedValue(
      null as never,
    );

    await expect(
      calculateSettlement('missing', OWNER_ID),
    ).rejects.toMatchObject({
      code: 'TRIP_NOT_FOUND',
    });
  });

  it('여행 생성자가 아니면 정산 내역 대신 403 FORBIDDEN_ACCESS', async () => {
    mockTrip([
      { id: 'A', paid: ['30000'], shares: ['15000'] },
      { id: 'B', paid: [], shares: ['15000'] },
    ]);

    await expect(
      calculateSettlement('trip-1', 'user-other'),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN_ACCESS' });
  });

  it('한 명이 전부 내고 셋이 똑같이 나누면 나머지 둘이 그 사람에게 송금한다', async () => {
    mockTrip([
      { id: 'A', paid: ['30000'], shares: ['10000'] },
      { id: 'B', paid: [], shares: ['10000'] },
      { id: 'C', paid: [], shares: ['10000'] },
    ]);

    const result = await calculateSettlement('trip-1', OWNER_ID);

    expect(result.totalAmountKrw).toBe(30000);
    expect(result.settlementSummary.map(s => s.netAmount)).toEqual([
      20000, -10000, -10000,
    ]);
    expect(
      result.remittances.map(r => [r.sender.id, r.receiver.id, r.amount]),
    ).toEqual([
      ['B', 'A', 10000],
      ['C', 'A', 10000],
    ]);
  });

  it('모두 낸 만큼 썼으면 송금이 없다', async () => {
    mockTrip([
      { id: 'A', paid: ['15000'], shares: ['15000'] },
      { id: 'B', paid: ['15000'], shares: ['15000'] },
    ]);

    const result = await calculateSettlement('trip-1', OWNER_ID);

    expect(result.remittances).toEqual([]);
  });

  it('여러 명이 번갈아 냈을 때 송금 후 모두 0이 되고, 송금은 N−1건 이하다', async () => {
    // 4명이 지출 3건(12만·8만·4만)을 1/4씩 분담
    mockTrip([
      { id: 'A', paid: ['120000'], shares: ['30000', '20000', '10000'] },
      { id: 'B', paid: ['80000'], shares: ['30000', '20000', '10000'] },
      { id: 'C', paid: ['40000'], shares: ['30000', '20000', '10000'] },
      { id: 'D', paid: [], shares: ['30000', '20000', '10000'] },
    ]);

    const result = await calculateSettlement('trip-1', OWNER_ID);

    expect(balanceAfter(result)).toEqual([0, 0, 0, 0]);
    expect(result.remittances.length).toBeLessThanOrEqual(4 - 1);
  });

  it('원 단위 미만으로 나뉜 몫(33,333.33원 등)도 합계를 보존한다', async () => {
    mockTrip([
      { id: 'A', paid: ['100000'], shares: ['33333.33'] },
      { id: 'B', paid: [], shares: ['33333.33'] },
      { id: 'C', paid: [], shares: ['33333.34'] },
    ]);

    const result = await calculateSettlement('trip-1', OWNER_ID);

    expect(result.remittances.map(r => r.amount)).toEqual([33333.33, 33333.34]);
    expect(balanceAfter(result)).toEqual([0, 0, 0]);
  });

  it('합이 0인 그룹을 찾아 최소 송금 횟수로 정산한다', async () => {
    /*
     * 순정산액 A +6만, B +4만, C −4만, D −6만.
     * 이전 알고리즘은 입력 순서대로 짝지어 C→A, D→A, D→B 3건을 만들었다.
     * {B, C}, {A, D}가 각각 합 0인 그룹이므로 최소는 2건이다.
     */
    mockTrip([
      { id: 'A', paid: ['60000'], shares: [] },
      { id: 'B', paid: ['40000'], shares: [] },
      { id: 'C', paid: [], shares: ['40000'] },
      { id: 'D', paid: [], shares: ['60000'] },
    ]);

    const result = await calculateSettlement('trip-1', OWNER_ID);

    expect(
      result.remittances.map(r => [r.sender.id, r.receiver.id, r.amount]),
    ).toEqual([
      ['D', 'A', 60000],
      ['C', 'B', 40000],
    ]);
    expect(balanceAfter(result)).toEqual([0, 0, 0, 0]);
  });
});

describe('calculateRemittances', () => {
  // 작은 정수 난수 (시드 고정)
  function rng(seed: number) {
    return () => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31;

      return seed / 2 ** 31;
    };
  }

  // 무작위 순정산액 (합이 0이 되도록 마지막 사람이 나머지를 떠안는다)
  function randomBalances(n: number, next: () => number): Balance[] {
    const cents = Array.from(
      { length: n - 1 },
      () => (Math.floor(next() * 11) - 5) * 1000000,
    );
    cents.push(-cents.reduce((a, b) => a + b, 0));

    return cents.map((c, i) => ({ id: `P${i}`, name: `P${i}`, cents: c }));
  }

  // 정답 확인용: 모든 부분집합을 직접 나눠 보며 합 0 그룹의 최대 개수를 구한다
  function bruteForceMin(cents: number[]): number {
    const values = cents.filter(c => c !== 0);
    const best = (rest: number[]): number => {
      if (rest.length === 0) {
        return 0;
      }
      const [first, ...others] = rest as [number, ...number[]];
      let max = 0;
      for (let mask = 0; mask < 1 << others.length; mask++) {
        const pick = others.filter((_, i) => mask & (1 << i));
        if (pick.reduce((a, b) => a + b, first) === 0) {
          const left = others.filter((_, i) => !(mask & (1 << i)));
          max = Math.max(max, 1 + best(left));
        }
      }

      return max;
    };

    return values.length - best(values);
  }

  function balanceOf(balances: Balance[], remittances: Remittance[]) {
    const left = new Map(balances.map(b => [b.id, b.cents]));
    for (const r of remittances) {
      left.set(
        r.sender.id,
        left.get(r.sender.id)! + Math.round(r.amount * 100),
      );
      left.set(
        r.receiver.id,
        left.get(r.receiver.id)! - Math.round(r.amount * 100),
      );
    }

    return [...left.values()];
  }

  it('무작위 500건에서 완전 탐색과 같은 최소 송금 횟수를 내고, 모두 0으로 정산된다', () => {
    const next = rng(42);
    for (let t = 0; t < 500; t++) {
      const balances = randomBalances(2 + Math.floor(next() * 7), next);
      const remittances = calculateRemittances(balances);

      expect(remittances).toHaveLength(
        bruteForceMin(balances.map(b => b.cents)),
      );
      expect(balanceOf(balances, remittances).every(c => c === 0)).toBe(true);
      expect(remittances.every(r => r.amount > 0)).toBe(true);
    }
  });

  it(`0이 아닌 인원이 ${MAX_EXACT_PARTICIPANTS}명을 넘으면 그리디로 계산해 N−1건 이하로 정산한다`, () => {
    const n = MAX_EXACT_PARTICIPANTS + 5;
    const balances = randomBalances(n, rng(7)).map((b, i) => ({
      ...b,
      cents: i < n - 1 ? (i % 2 === 0 ? 100 : -100) * (i + 1) : 0,
    }));
    balances[n - 1]!.cents = -balances.reduce((a, b) => a + b.cents, 0);

    const start = performance.now();
    const remittances = calculateRemittances(balances);
    const elapsed = performance.now() - start;

    expect(remittances.length).toBeLessThanOrEqual(n - 1);
    expect(balanceOf(balances, remittances).every(c => c === 0)).toBe(true);
    expect(elapsed).toBeLessThan(50);
  });
});
