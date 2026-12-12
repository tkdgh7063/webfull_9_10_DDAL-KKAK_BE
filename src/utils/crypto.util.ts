import { createHash, timingSafeEqual } from 'crypto';

/**
 * 토큰(리프레시 토큰 등)을 SHA-256으로 해싱합니다.
 *
 * bcrypt는 입력의 앞 72바이트만 사용합니다. JWT는 헤더와 payload 앞부분(sub)이
 * 같은 사용자라면 항상 같아서, bcrypt로 해싱하면 같은 사용자의 "어떤" 리프레시 토큰이든
 * 비교에 통과합니다(재사용 감지 무력화). 서명된 JWT는 충분히 무작위라 느린 해시가
 * 필요 없으므로, 전체 문자열을 SHA-256으로 해싱합니다.
 * @param token 해싱할 토큰 원문
 */
export const hashToken = (token: string): string => {
  return createHash('sha256').update(token).digest('hex');
};

/**
 * 토큰 원문과 저장된 SHA-256 해시를 상수 시간으로 비교합니다.
 * @param plainToken 사용자가 보낸 토큰 원문
 * @param hashedToken DB에 저장된 해시(hex)
 */
export const compareToken = (
  plainToken: string,
  hashedToken: string,
): boolean => {
  const a = Buffer.from(hashToken(plainToken), 'hex');
  const b = Buffer.from(hashedToken, 'hex');

  // 길이가 다르면(예: 예전 bcrypt 해시가 남아 있는 경우) 불일치로 처리
  if (a.length !== b.length) {
    return false;
  }

  return timingSafeEqual(a, b);
};
