/*
 * 송금 건수 비교: 이전 알고리즘(입력 순서 그리디) vs 최소 송금(비트마스크 DP).
 * 실행: npx tsx scripts/bench-settlement.ts
 *
 * 무작위 여행 데이터(시드 고정) 두 종류로 두 알고리즘의 송금 건수를 비교하고,
 * DP 상한 인원(15명)에서 계산 시간을 잰다. DB 없이 순정산액만으로 계산한다.
 */
import {
  type Balance,
  calculateRemittances,
  MAX_EXACT_PARTICIPANTS,
} from '../src/utils/settlement.util.js';

const TRIPS = 1000;

let seed = 20260515;
const rand = () => {
  seed = (seed * 1103515245 + 12345) % 2 ** 31;

  return seed / 2 ** 31;
};
const randInt = (min: number, max: number) =>
  min + Math.floor(rand() * (max - min + 1));

/** 여행 1건: 3~8명, 지출 5~30건, 1건당 5천~20만 원(100원 단위)을 결제자 1명이 내고 2명 이상이 1/N로 분담 */
function randomTrip(): Balance[] {
  const n = randInt(3, 8);
  const cents = new Array<number>(n).fill(0);
  const expenses = randInt(5, 30);

  for (let e = 0; e < expenses; e++) {
    const amount = randInt(50, 2000) * 100 * 100; // 원 → 1/100원
    const payer = randInt(0, n - 1);
    const sharers = [...Array(n).keys()].filter(() => rand() < 0.7);
    if (sharers.length < 2) {
      sharers.splice(0, sharers.length, ...[...Array(n).keys()]);
    }

    cents[payer]! += amount;
    // 1/N 분담, 나누어떨어지지 않는 1/100원은 마지막 사람이 부담 (33,333.33 / 33,333.34 방식)
    const share = Math.floor(amount / sharers.length);
    sharers.forEach((s, i) => {
      cents[s]! -=
        i === sharers.length - 1
          ? amount - share * (sharers.length - 1)
          : share;
    });
  }

  return cents.map((c, i) => ({ id: `P${i}`, name: `P${i}`, cents: c }));
}

/** 여행 1건: 3~8명, 지출 2~10건, 1인당 몫이 1만 원 단위(1~10만 원)이고 전원 또는 2명이 분담 */
function roundTrip(): Balance[] {
  const n = randInt(3, 8);
  const cents = new Array<number>(n).fill(0);
  const expenses = randInt(2, 10);

  for (let e = 0; e < expenses; e++) {
    const payer = randInt(0, n - 1);
    const sharers =
      rand() < 0.5
        ? [payer, (payer + randInt(1, n - 1)) % n]
        : [...Array(n).keys()];
    const share = randInt(1, 10) * 10000 * 100;

    cents[payer]! += share * sharers.length;
    sharers.forEach(s => {
      cents[s]! -= share;
    });
  }

  return cents.map((c, i) => ({ id: `P${i}`, name: `P${i}`, cents: c }));
}

/** 이전 알고리즘과 같은 입력 순서 그리디의 송금 건수 */
function oldGreedyCount(balances: Balance[]): number {
  const debtors = balances.filter(b => b.cents < 0).map(b => -b.cents);
  const creditors = balances.filter(b => b.cents > 0).map(b => b.cents);
  let count = 0;
  let d = 0;
  let c = 0;
  while (d < debtors.length && c < creditors.length) {
    const amount = Math.min(debtors[d]!, creditors[c]!);
    count++;
    debtors[d]! -= amount;
    creditors[c]! -= amount;
    if (debtors[d] === 0) {
      d++;
    }
    if (creditors[c] === 0) {
      c++;
    }
  }

  return count;
}

function compare(label: string, makeTrip: () => Balance[]) {
  let oldTotal = 0;
  let newTotal = 0;
  let improved = 0;
  for (let t = 0; t < TRIPS; t++) {
    const trip = makeTrip();
    const before = oldGreedyCount(trip);
    const after = calculateRemittances(trip).length;
    oldTotal += before;
    newTotal += after;
    if (after < before) {
      improved++;
    }
    if (after > before) {
      throw new Error(
        `${label} ${t}: 최소 송금이 이전보다 많음 (${before} → ${after})`,
      );
    }
  }

  console.log(`[${label}, ${TRIPS}건]`);
  console.log(
    `  송금 건수 합계   이전 ${oldTotal}건 → 최소 송금 ${newTotal}건`,
  );
  console.log(
    `  여행당 평균      이전 ${(oldTotal / TRIPS).toFixed(2)}건 → ${(newTotal / TRIPS).toFixed(2)}건`,
  );
  console.log(
    `  송금이 줄어든 여행 ${improved}건 (${((improved / TRIPS) * 100).toFixed(1)}%)`,
  );
}

compare('A. 100원 단위 임의 금액을 1/N 분담', randomTrip);
compare('B. 1인당 1만 원 단위 몫, 전원 또는 2명 분담', roundTrip);

// DP 상한 인원에서 계산 시간 (합 0 그룹이 많도록 ±1만 원 단위 순정산액)
const times: number[] = [];
for (let r = 0; r < 30; r++) {
  const cents = Array.from(
    { length: MAX_EXACT_PARTICIPANTS - 1 },
    () => randInt(1, 5) * (rand() < 0.5 ? 1 : -1) * 1000000,
  );
  cents.push(-cents.reduce((a, b) => a + b, 0) || 1000000);
  if (cents.reduce((a, b) => a + b, 0) !== 0) {
    cents.push(-1000000);
  }
  const balances = cents
    .slice(0, MAX_EXACT_PARTICIPANTS)
    .map((c, i) => ({ id: `P${i}`, name: `P${i}`, cents: c }));
  const fix = balances.reduce((a, b) => a + b.cents, 0);
  balances[balances.length - 1]!.cents -= fix;

  const start = performance.now();
  calculateRemittances(balances);
  if (r >= 5) {
    times.push(performance.now() - start); // 처음 5회는 JIT 워밍업으로 제외
  }
}
times.sort((a, b) => a - b);
console.log(
  `\n[${MAX_EXACT_PARTICIPANTS}명 DP 계산 시간, 25회, 워밍업 5회 제외] 중앙값 ${times[12]!.toFixed(2)}ms, 최대 ${times[24]!.toFixed(2)}ms`,
);
