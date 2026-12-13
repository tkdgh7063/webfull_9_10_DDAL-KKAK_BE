# 성과 수치 측정 스크립트

이력서·포트폴리오에 쓰는 수치를 재현하기 위한 측정 코드다. 일반 `npm test`와 분리돼 있다.
결과는 터미널(stderr)과 `test/measure/results.jsonl`(gitignore)에 JSON 한 줄씩 남는다.

## 2-4 환율 조회: DB 경로 vs 외부 API, 외부 호출 수

⚠️ `ExchangeRate` 테이블을 비우고 시드한다. **로컬 측정용 DB에서만** 실행한다(호스트가 localhost가 아니면 스스로 멈춘다).

```bash
docker run -d --name tt-measure -e POSTGRES_PASSWORD=pw -p 55432:5432 postgres:17
export DATABASE_URL=postgresql://postgres:pw@localhost:55432/postgres
export DIRECT_URL=$DATABASE_URL
npx prisma migrate deploy
npm run measure                     # A(누적량별 DB 경로 응답 시간) + B(외부 호출 수, 외부 API 모킹)

# C. 실제 ExchangeRate-API 응답 시간 (무료 한도를 MEASURE_LIVE_RUNS 회 소모)
MEASURE_EXCHANGE_LIVE=1 EXCHANGE_RATE_API_KEY=... MEASURE_LIVE_RUNS=5 npm run measure
```

| 환경변수                      | 기본값 | 뜻              |
| ----------------------------- | ------ | --------------- |
| `MEASURE_ITERATIONS`          | 50     | A의 반복 횟수   |
| `MEASURE_SEQ_REQUESTS`        | 1000   | B1 순차 요청 수 |
| `MEASURE_CONCURRENT_REQUESTS` | 20     | B2 동시 요청 수 |
