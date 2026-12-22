import { Decimal } from '@prisma/client/runtime/client';
import { StatusCodes } from 'http-status-codes';

import * as exchangeApiService from '../api/exchangeApi.js';
import { isSupportedCurrency } from '../constants/currency.js';
import { AppError } from '../errors/app-error.js';
import * as exchangeRateRepository from '../repositories/currencies.repository.js';

const PROVIDER_NAME = 'ExchangeRate-API';

/*
 * 저장된 환율을 응답 방향으로 뒤집는다.
 *
 * 제공처는 "1 기준 통화 = n 대상 통화"(1 KRW = 0.00075 USD)로 주고, DB 에도 그대로 저장한다.
 * API 명세와 지출의 fxRateTripToKrw 는 "1 대상 통화 = n 기준 통화"(1 USD = 1,333.33 KRW)라서,
 * 그대로 응답하면 화면이 금액에 곱했을 때 100달러가 0원이 된다.
 * 소수 자릿수는 이 값이 저장되는 fxRateTripToKrw Decimal(18, 6)에 맞춘다.
 */
const toBasePerQuote = (storedRate: Decimal): number =>
  new Decimal(1).div(storedRate).toDecimalPlaces(6).toNumber();

/*
 * 기준 통화별로 진행 중인 외부 환율 갱신 작업.
 *
 * 데이터가 오래된 순간(스케줄러가 못 돈 뒤, KRW 외 기준 통화의 그날 첫 요청)에 요청이 몰리면
 * 요청마다 외부 API 를 부르고 같은 스냅샷을 여러 벌 저장했다(동시 20건 → 외부 호출 20회).
 * Node.js 는 한 프로세스 안에서 JS 를 싱글 스레드로 실행하므로, 갱신 Promise 를 Map 에 두고
 * 같은 기준 통화의 동시 요청이 그 Promise 하나를 함께 기다리게 하면(single-flight) 잠금 없이
 * 외부 호출을 1회로 줄일 수 있다. 인스턴스가 여러 대가 되면 Redis·DB advisory lock 이 필요하다.
 */
const inFlightRefresh = new Map<string, Promise<void>>();

const refreshRates = (baseCode: string): Promise<void> => {
  const running = inFlightRefresh.get(baseCode);
  if (running !== undefined) {
    return running;
  }

  const task = (async () => {
    const externalData = await exchangeApiService.fetchLatestRates(baseCode);
    await exchangeRateRepository.createManyRates(
      baseCode,
      externalData.rates,
      PROVIDER_NAME,
    );
  })().finally(() => {
    inFlightRefresh.delete(baseCode);
  });

  inFlightRefresh.set(baseCode, task);
  return task;
};

export const getExchangeRates = async (base: string, quoteCodes: string[]) => {
  const baseCode = base.toUpperCase();
  if (!isSupportedCurrency(baseCode)) {
    throw new AppError(
      StatusCodes.BAD_REQUEST,
      'INVALID_CURRENCY_CODE',
      '지원하지 않는 통화 코드입니다.',
      `요청하신 통화 코드(${baseCode})는 지원되지 않습니다. ISO 4217 표준 코드를 사용해주세요.`,
    );
  }

  const unsupportedCodes = quoteCodes.filter(
    code => !isSupportedCurrency(code),
  );

  if (unsupportedCodes.length > 0) {
    throw new AppError(
      StatusCodes.BAD_REQUEST,
      'INVALID_CURRENCY_CODE',
      '지원하지 않는 통화 코드입니다.',
      `요청하신 통화 코드(${unsupportedCodes.join(', ')})는 지원되지 않습니다. ISO 4217 표준 코드를 사용해주세요.`,
    );
  }

  let rates = await exchangeRateRepository.findLatestRates(
    baseCode,
    quoteCodes,
  );

  const today = new Date();
  today.setHours(0, 0, 0, 0);

  /*
   * 통화를 지정하지 않은 전체 조회는 저장된 값이 하나도 없을 때 갱신한다
   * (이전에는 rates.length < 0 이 되어 KRW 외 기준 통화의 첫 전체 조회가 갱신 없이 404 였다)
   */
  const isMissing =
    quoteCodes.length > 0
      ? rates.length < quoteCodes.length
      : rates.length === 0;
  const isStale = rates.some(r => r.fetchedAt < today);

  if (isMissing || isStale) {
    try {
      await refreshRates(baseCode);

      rates = await exchangeRateRepository.findLatestRates(
        baseCode,
        quoteCodes,
      );
    } catch (err) {
      console.warn(
        `Exchange API Err: ${err instanceof Error ? err.message : String(err)}`,
      );

      if (rates.length === 0) {
        throw new AppError(
          StatusCodes.SERVICE_UNAVAILABLE,
          'EXCHANGE_UPDATE_FAILED',
          '실시간 환율 정보를 가져오는데 실패했습니다.',
          `외부 환율 제공처(${PROVIDER_NAME})와의 통신이 원활하지 않습니다. 시스템에 저장된 마지막 환율 데이터를 사용하거나 나중에 다시 시도해주세요.`,
        );
      }
    }
  }

  if (quoteCodes.length > 0) {
    const foundCodes = rates.map(r => r.quoteCode);
    const missingCodes = quoteCodes.filter(code => !foundCodes.includes(code));

    if (missingCodes.length > 0) {
      throw new AppError(
        StatusCodes.NOT_FOUND,
        'EXCHANGE_DATA_NOT_FOUND',
        '환율 정보를 찾을 수 없습니다.',
        `현재 시스템 내에 ${missingCodes.map(c => `${baseCode}-${c}`).join(', ')} 대한 환율 기록이 존재하지 않습니다. 잠시 후 다시 시도하거나 관리자에게 문의하세요.`,
      );
    }
  } else if (rates.length === 0) {
    throw new AppError(
      StatusCodes.NOT_FOUND,
      'EXCHANGE_DATA_NOT_FOUND',
      '환율 정보를 찾을 수 없습니다.',
      `현재 시스템 내에 ${baseCode} 기준 환율 기록이 존재하지 않습니다. 잠시 후 다시 시도하거나 관리자에게 문의하세요.`,
    );
  }

  return {
    baseCode,
    fetchedAt: rates[0]?.fetchedAt ?? new Date(),
    rates: rates.map(r => ({
      id: r.id,
      quoteCode: r.quoteCode,
      rate: toBasePerQuote(r.rate),
      provider: r.provider,
      expiresAt: r.expiresAt,
    })),
  };
};

export const updateAllRates = async () => {
  const baseCode = 'KRW';

  console.log(`${new Date().toISOString()} 정기 환율 업데이트 시작...`);

  try {
    await refreshRates(baseCode);

    console.log(`${new Date().toISOString()} 정기 환율 업데이트 완료!!!`);
  } catch (err) {
    console.error(
      `[${new Date().toISOString()}] ❌ 정기 환율 업데이트 실패:`,
      err instanceof Error ? err.message : String(err),
    );
  }
};
