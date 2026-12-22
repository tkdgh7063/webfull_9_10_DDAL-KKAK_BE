/*
 * 결산표 컨트롤러(getTripSettlement) 단위 테스트.
 *
 * 토큰의 사용자 ID가 서비스까지 전달되는지, 에러가 전역 에러 핸들러로 한 번만 넘어가는지 검증한다.
 * DB 조회(settlement.repository)만 가짜 데이터로 대체하고 서비스는 실제 코드를 쓴다.
 */
import type { Request, Response } from 'express';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { getTripSettlement } from '../../src/controllers/settlement.controller.js';
import * as settlementRepository from '../../src/repositories/settlement.repository.js';

vi.mock('../../src/repositories/settlement.repository.js', () => ({
  getSettlementData: vi.fn(),
  getMySettlementData: vi.fn(),
}));
vi.mock('../../src/repositories/users.repository.js', () => ({
  findByUserId: vi.fn(),
}));

const getSettlementData = vi.mocked(settlementRepository.getSettlementData);

async function request(userId: string) {
  const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };
  const next = vi.fn();
  await getTripSettlement(
    { params: { tripId: 'trip-1' }, user: { sub: userId } } as never as Request,
    res as never as Response,
    next,
  );

  return { res, next };
}

beforeEach(() => {
  vi.clearAllMocks();
  getSettlementData.mockResolvedValue({
    id: 'trip-1',
    ownerUserId: 'user-owner',
    participants: [],
  } as never);
});

describe('getTripSettlement', () => {
  it('여행 생성자에게는 결산표를 응답한다', async () => {
    const { res, next } = await request('user-owner');

    expect(res.status).toHaveBeenCalledWith(200);
    expect(next).not.toHaveBeenCalled();
  });

  it('다른 사용자에게는 응답하지 않고 403을 한 번만 넘긴다', async () => {
    const { res, next } = await request('user-other');

    expect(res.json).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledTimes(1);
    expect(next.mock.calls[0]![0]).toMatchObject({
      status: 403,
      code: 'FORBIDDEN_ACCESS',
    });
  });

  it('예상하지 못한 오류는 500 SETTLEMENT_CALC_ERROR로 넘긴다', async () => {
    getSettlementData.mockRejectedValue(new Error('connection lost'));

    const { next } = await request('user-owner');

    expect(next).toHaveBeenCalledTimes(1);
    expect(next.mock.calls[0]![0]).toMatchObject({
      status: 500,
      code: 'SETTLEMENT_CALC_ERROR',
    });
  });
});
