import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    // src/config 가 import 시점에 필수 env 를 검사하므로 테스트용 더미 값을 주입한다
    env: {
      DATABASE_URL: 'postgresql://test:test@localhost:5432/test',
      DIRECT_URL: 'postgresql://test:test@localhost:5432/test',
      OPENAI_API_KEY: 'test-openai-key',
      EXCHANGE_RATE_API_KEY: 'test-exchange-key',
      JWT_ACCESS_SECRET: 'test-access-secret',
      JWT_REFRESH_SECRET: 'test-refresh-secret',
    },
  },
});
