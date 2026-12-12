/*
 * 리프레시 토큰 회전(rotation)과 재사용 감지 단위 테스트.
 *
 * DB 접근(auth.repository)은 메모리 저장소로 대체해, 서비스가 실제로 무엇을
 * 저장하고 어떻게 비교하는지만 검증한다.
 */
import jwt from 'jsonwebtoken';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { refreshAccessToken } from '../../src/services/auth.service.js';
import { hashToken } from '../../src/utils/crypto.util.js';

const USER_ID = 'ckz8w2x0l0000qzrmn1c2d3e4';

// userId → 저장된 refreshToken 값(서비스가 저장한 그대로)
const store = new Map<string, string | null>();

vi.mock('../../src/repositories/auth.repository.js', () => ({
  findByUserId: vi.fn(async (userId: string) =>
    store.has(userId)
      ? { id: userId, refreshToken: store.get(userId) ?? null }
      : null,
  ),
  updateRefreshToken: vi.fn(async (userId: string, token: string) => {
    store.set(userId, token);
  }),
  deleteRefreshToken: vi.fn(async (userId: string) => {
    store.set(userId, null);
  }),
}));

// 로그인 때 발급되는 것과 같은 형태의 리프레시 토큰
function issueRefreshToken(jwtid: string) {
  return jwt.sign({ sub: USER_ID }, process.env.JWT_REFRESH_SECRET as string, {
    expiresIn: '14d',
    issuer: 'travel-tick',
    jwtid,
  });
}

// 로그인 직후 상태: 발급한 토큰의 해시가 DB 에 저장돼 있다
function loginWith(token: string) {
  store.set(USER_ID, hashToken(token));
}

beforeEach(() => {
  store.clear();
  vi.clearAllMocks();
});

describe('refreshAccessToken', () => {
  it('회전한 새 토큰으로 두 번째 갱신도 성공한다', async () => {
    const loginToken = issueRefreshToken('login');
    loginWith(loginToken);

    const first = await refreshAccessToken(loginToken);
    const second = await refreshAccessToken(first.refreshToken);

    expect(second.accessToken).toEqual(expect.any(String));
    expect(second.refreshToken).not.toBe(first.refreshToken);
  });

  it('DB 에는 토큰 원문이 아니라 해시를 저장한다', async () => {
    const loginToken = issueRefreshToken('login');
    loginWith(loginToken);

    const { refreshToken } = await refreshAccessToken(loginToken);

    expect(store.get(USER_ID)).not.toBe(refreshToken);
    expect(store.get(USER_ID)).toBe(hashToken(refreshToken));
  });

  it('이미 회전된 이전 토큰을 다시 쓰면 재사용으로 감지하고 저장된 토큰을 지운다', async () => {
    const loginToken = issueRefreshToken('login');
    loginWith(loginToken);
    await refreshAccessToken(loginToken);

    await expect(refreshAccessToken(loginToken)).rejects.toMatchObject({
      code: 'TOKEN_REUSE_DETECTED',
    });
    expect(store.get(USER_ID)).toBeNull();
  });

  it('같은 사용자의 다른 유효 토큰은 저장된 토큰과 일치하지 않는다 (bcrypt 72바이트 절단 회귀)', async () => {
    // 두 토큰은 헤더와 sub 가 같아 앞 72바이트가 동일하다
    const stored = issueRefreshToken('a');
    const other = issueRefreshToken('b');
    expect(stored.slice(0, 72)).toBe(other.slice(0, 72));
    loginWith(stored);

    await expect(refreshAccessToken(other)).rejects.toMatchObject({
      code: 'TOKEN_REUSE_DETECTED',
    });
  });
});
