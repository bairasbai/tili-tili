const ORGANIZATION_WEIGHTS = [2, 4, 10, 3, 5, 9, 4, 6, 8]
const PERSON_FIRST_WEIGHTS = [7, ...ORGANIZATION_WEIGHTS]
const PERSON_SECOND_WEIGHTS = [3, ...PERSON_FIRST_WEIGHTS]

function controlDigit(inn: string, weights: readonly number[]): number {
  const sum = weights.reduce((total, weight, index) => total + weight * Number(inn[index]), 0)
  return sum % 11 % 10
}

/** Проверяет цифры номера. Сверка с реестром выполняется отдельно при проверке документов. */
export function hasValidInnChecksum(inn: string): boolean {
  if (/[^0-9]/.test(inn) || /^0+$/.test(inn)) return false
  if (inn.length === 10) return controlDigit(inn, ORGANIZATION_WEIGHTS) === Number(inn[9])
  return inn.length === 12 &&
    controlDigit(inn, PERSON_FIRST_WEIGHTS) === Number(inn[10]) &&
    controlDigit(inn, PERSON_SECOND_WEIGHTS) === Number(inn[11])
}
