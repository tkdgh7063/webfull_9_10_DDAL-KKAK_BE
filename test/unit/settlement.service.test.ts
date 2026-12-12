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

vi.mock('../../src/repositories/settlement.repository.js', () => ({
  getSettlementData: vi.fn(),
  getMySettlementData: vi.fn(),
}));
vi.mock('../../src/repositories/users.repository.js', () => ({
  findByUserId: vi.fn(),
}));

type Participant = { id: string; paid: string[]; shares: string[] };

// 참가자별 결제 금액(paid)과 분담 몫(shares)으로 가짜 여행을 만든다
function mockTrip(participants: Participant[]) {
  vi.mocked(settlementRepository.getSettlementData).mockResolvedValue({
    id: 'trip-1',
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

    await expect(calculateSettlement('missing')).rejects.toMatchObject({
      code: 'TRIP_NOT_FOUND',
    });
  });

  it('한 명이 전부 내고 셋이 똑같이 나누면 나머지 둘이 그 사람에게 송금한다', async () => {
    mockTrip([
      { id: 'A', paid: ['30000'], shares: ['10000'] },
      { id: 'B', paid: [], shares: ['10000'] },
      { id: 'C', paid: [], shares: ['10000'] },
    ]);

    const result = await calculateSettlement('trip-1');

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

    const result = await calculateSettlement('trip-1');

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

    const result = await calculateSettlement('trip-1');

    expect(balanceAfter(result)).toEqual([0, 0, 0, 0]);
    expect(result.remittances.length).toBeLessThanOrEqual(4 - 1);
  });

  it('원 단위 미만으로 나뉜 몫(33,333.33원 등)도 합계를 보존한다', async () => {
    mockTrip([
      { id: 'A', paid: ['100000'], shares: ['33333.33'] },
      { id: 'B', paid: [], shares: ['33333.33'] },
      { id: 'C', paid: [], shares: ['33333.34'] },
    ]);

    const result = await calculateSettlement('trip-1');

    expect(result.remittances.map(r => r.amount)).toEqual([33333.33, 33333.34]);
    expect(balanceAfter(result)).toEqual([0, 0, 0]);
  });

  it('[한계] 정렬 없는 그리디라 최소 송금 횟수를 보장하지 않는다', async () => {
    /*
     * 순정산액 A +6만, B +4만, C −4만, D −6만.
     * 최소 해는 C→B 4만, D→A 6만의 2건이지만, 현재 알고리즘은 입력 순서대로
     * 짝지어 C→A, D→A, D→B 3건을 만든다. 이력서에 "최소 송금"이라고 쓰지 않는 근거.
     */
    mockTrip([
      { id: 'A', paid: ['60000'], shares: [] },
      { id: 'B', paid: ['40000'], shares: [] },
      { id: 'C', paid: [], shares: ['40000'] },
      { id: 'D', paid: [], shares: ['60000'] },
    ]);

    const result = await calculateSettlement('trip-1');

    expect(
      result.remittances.map(r => [r.sender.id, r.receiver.id, r.amount]),
    ).toEqual([
      ['C', 'A', 40000],
      ['D', 'A', 20000],
      ['D', 'B', 40000],
    ]);
    expect(balanceAfter(result)).toEqual([0, 0, 0, 0]);
  });
});
