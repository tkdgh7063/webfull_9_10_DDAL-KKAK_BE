/*
 * 정산 송금 목록 계산.
 *
 * 송금 최소 횟수 = (순정산액이 0이 아닌 인원) − (합이 0인 그룹으로 나눌 수 있는 최대 그룹 수).
 * 그룹 안에서는 k명이 k−1건으로 정산되므로, 그룹을 최대한 많이 찾으면 송금 횟수가 최소가 된다.
 * 이 그룹 분할을 비트마스크 DP(O(2^N × N))로 정확히 구한다.
 *
 * DP는 동기 CPU 작업이라 인원이 많으면 이벤트 루프를 막는다. 그래서 0이 아닌 인원이
 * MAX_EXACT_PARTICIPANTS명을 넘으면 DP를 건너뛰고 그리디(N−1건 이하, 최소 보장 없음)로 계산한다.
 */

/** 정확한 최소 송금을 계산할 최대 인원 (2^15 × 15 ≈ 49만 회 연산, 수 ms 이내) */
export const MAX_EXACT_PARTICIPANTS = 15;

export type Balance = {
  id: string;
  name: string;
  /** 순정산액(낸 돈 − 쓸 몫)을 원의 1/100 단위 정수로 표현한 값. 양수는 받을 사람, 음수는 보낼 사람 */
  cents: number;
};

export type Remittance = {
  sender: { id: string; name: string };
  receiver: { id: string; name: string };
  amount: number;
};

/** 입력 순서대로 보낼 사람과 받을 사람을 짝짓는다. 송금은 N−1건 이하 */
const greedyRemittances = (balances: Balance[]): Remittance[] => {
  const debtors = balances
    .filter(b => b.cents < 0)
    .map(b => ({ ...b, cents: -b.cents }));
  const creditors = balances.filter(b => b.cents > 0).map(b => ({ ...b }));
  const remittances: Remittance[] = [];

  let dIdx = 0;
  let cIdx = 0;
  while (dIdx < debtors.length && cIdx < creditors.length) {
    const debtor = debtors[dIdx]!;
    const creditor = creditors[cIdx]!;
    const cents = Math.min(debtor.cents, creditor.cents);

    remittances.push({
      sender: { id: debtor.id, name: debtor.name },
      receiver: { id: creditor.id, name: creditor.name },
      amount: cents / 100,
    });

    debtor.cents -= cents;
    creditor.cents -= cents;
    if (debtor.cents === 0) {
      dIdx++;
    }

    if (creditor.cents === 0) {
      cIdx++;
    }
  }

  return remittances;
};

/** 합이 0인 그룹을 최대한 많이 만드는 분할을 비트마스크 DP로 찾는다 */
const maxZeroSumGroups = (balances: Balance[]): Balance[][] => {
  const n = balances.length;
  const full = (1 << n) - 1;
  const sum = new Float64Array(1 << n);
  const dp = new Int32Array(1 << n);

  for (let mask = 1; mask <= full; mask++) {
    const low = 31 - Math.clz32(mask & -mask);
    sum[mask] = sum[mask & (mask - 1)]! + balances[low]!.cents;

    // dp[mask]: mask를 한 명씩 쌓아 갈 때 누적합이 0이 되는 순간(=그룹 완성)의 최대 횟수
    let best = 0;
    for (let i = 0; i < n; i++) {
      if (mask & (1 << i)) {
        best = Math.max(best, dp[mask ^ (1 << i)]!);
      }
    }
    dp[mask] = best + (sum[mask] === 0 ? 1 : 0);
  }

  // 최적값을 만든 순서를 거꾸로 따라가 그룹을 복원한다
  const order: number[] = [];
  let mask = full;
  while (mask) {
    const target = dp[mask]! - (sum[mask] === 0 ? 1 : 0);
    for (let i = 0; i < n; i++) {
      if (mask & (1 << i) && dp[mask ^ (1 << i)] === target) {
        order.push(i);
        mask ^= 1 << i;
        break;
      }
    }
  }
  order.reverse();

  const groups: Balance[][] = [];
  let current: Balance[] = [];
  let running = 0;
  for (const i of order) {
    current.push(balances[i]!);
    running += balances[i]!.cents;
    if (running === 0) {
      groups.push(current);
      current = [];
    }
  }

  return groups;
};

export const calculateRemittances = (balances: Balance[]): Remittance[] => {
  const nonZero = balances.filter(b => b.cents !== 0);

  if (nonZero.length > MAX_EXACT_PARTICIPANTS) {
    return greedyRemittances(nonZero);
  }

  // 원래 입력 순서를 유지해 결과를 결정적으로 만든다
  const position = new Map(nonZero.map((b, i) => [b.id, i]));

  return maxZeroSumGroups(nonZero)
    .map(group =>
      group.sort((a, b) => position.get(a.id)! - position.get(b.id)!),
    )
    .sort((a, b) => position.get(a[0]!.id)! - position.get(b[0]!.id)!)
    .flatMap(greedyRemittances);
};
