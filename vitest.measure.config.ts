import { defineConfig } from 'vitest/config';

/*
 * 성능·수치 측정 전용 설정. 일반 `npm test` 에서는 돌지 않는다.
 * 실제 Postgres(DATABASE_URL)에 데이터를 넣고 지우므로 반드시 로컬 측정용 DB 를 쓴다.
 * 사용법은 test/measure/README.md 참고.
 */
export default defineConfig({
  test: {
    include: ['test/measure/**/*.measure.test.ts'],
    fileParallelism: false,
    testTimeout: 600_000,
    hookTimeout: 600_000,
    env: {
      OPENAI_API_KEY: process.env.OPENAI_API_KEY ?? 'test-openai-key',
      EXCHANGE_RATE_API_KEY:
        process.env.EXCHANGE_RATE_API_KEY ?? 'test-exchange-key',
      JWT_ACCESS_SECRET: process.env.JWT_ACCESS_SECRET ?? 'test-access-secret',
      JWT_REFRESH_SECRET:
        process.env.JWT_REFRESH_SECRET ?? 'test-refresh-secret',
      // Prisma query 로그가 측정 시간을 왜곡하지 않도록 production 로그 레벨(error)로 둔다
      NODE_ENV: 'production',
    },
  },
});
