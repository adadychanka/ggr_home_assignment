/** DECISIONS.md #7: no rate for the currency, the event goes to the DLQ. */
export class UnknownCurrencyError extends Error {
  override readonly name = 'UnknownCurrencyError';

  constructor(readonly currency: string) {
    super(`No rate for currency ${currency}`);
  }
}
