import { createId } from '@paralleldrive/cuid2';

import { type ExchangeRate, Prisma } from '../generated/prisma/client.js';
import { prisma } from '../lib/prisma.js';

/*
 * 통화별 최신 환율 1건씩 조회한다.
 *
 * 이전 구현은 Prisma `findMany({ distinct: ['quoteCode'] })`였는데, Prisma 는 이 distinct 를
 * SQL `DISTINCT ON` 으로 보내지 않고 조건에 맞는 모든 행을 읽어 와 Node 메모리에서 거른다.
 * 정시 스케줄러가 스냅샷(통화 약 160개)을 하루 24번 쌓으므로 행 수가 계속 늘고,
 * 90일치(약 35만 행)면 전체 통화 조회 한 번에 수백 ms 동안 이벤트 루프를 점유했다.
 *
 * 여기서는 (baseCode, quoteCode, fetchedAt) 인덱스를 통화마다 한 번씩만 타도록 쓴다.
 *  - quoteCodes 가 있으면: 요청한 코드 목록을 unnest 해서 코드별 LATERAL ... LIMIT 1
 *  - 없으면: 재귀 CTE 로 저장된 quoteCode 를 인덱스에서 하나씩 건너뛰며 찾고(loose index scan)
 *    같은 방식으로 코드별 최신 1건
 * 결과 의미(통화별 가장 최근 fetchedAt 의 행)는 이전 구현과 같다.
 */
export const findLatestRates = async (
  baseCode: string,
  quoteCodes: string[],
): Promise<ExchangeRate[]> => {
  const base = baseCode.toUpperCase();

  const codes =
    quoteCodes.length > 0
      ? Prisma.sql`
          SELECT DISTINCT code AS "quoteCode"
          FROM unnest(${quoteCodes.map(code => code.toUpperCase())}::text[]) AS code`
      : Prisma.sql`
          WITH RECURSIVE t AS (
            (SELECT "quoteCode" FROM "ExchangeRate"
              WHERE "baseCode" = ${base}
              ORDER BY "quoteCode" LIMIT 1)
            UNION ALL
            SELECT (SELECT e."quoteCode" FROM "ExchangeRate" e
                     WHERE e."baseCode" = ${base} AND e."quoteCode" > t."quoteCode"
                     ORDER BY e."quoteCode" LIMIT 1)
            FROM t WHERE t."quoteCode" IS NOT NULL
          )
          SELECT "quoteCode" FROM t WHERE "quoteCode" IS NOT NULL`;

  return await prisma.$queryRaw<ExchangeRate[]>`
    SELECT r.*
    FROM (${codes}) AS q
    CROSS JOIN LATERAL (
      SELECT * FROM "ExchangeRate" e
      WHERE e."baseCode" = ${base} AND e."quoteCode" = q."quoteCode"
      ORDER BY e."fetchedAt" DESC
      LIMIT 1
    ) AS r
    ORDER BY r."fetchedAt" DESC, r."quoteCode"
  `;
};

export const createManyRates = async (
  baseCode: string,
  rates: Record<string, number>,
  provider: string,
) => {
  const fetchedAt = new Date();

  const data = Object.entries(rates).map(([quoteCode, rate]) => ({
    id: `cl-rate-${createId()}`,
    baseCode,
    quoteCode,
    rate,
    provider,
    fetchedAt,
    expiresAt: new Date(fetchedAt.getTime() + 60 * 60 * 1000),
  }));

  return prisma.exchangeRate.createMany({
    data,
    skipDuplicates: true,
  });
};
