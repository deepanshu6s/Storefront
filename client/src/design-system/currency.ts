const INR_INTEGER_FORMATTER = new Intl.NumberFormat('en-IN', {
  minimumFractionDigits: 0,
  maximumFractionDigits: 0,
});

/**
 * BigInt-safe INR paise formatter (OD-08 / DOC-08 §3).
 * Never converts arbitrary-precision BIGINT paise values through JS Number.
 *
 * Example: formatInrPaise("125000") -> "₹1,250.00"
 */
export function formatInrPaise(paiseInput: string | bigint): string {
  const raw =
    typeof paiseInput === 'bigint'
      ? paiseInput
      : (() => {
          const trimmed = paiseInput.trim();
          if (!/^-?\d+$/.test(trimmed)) {
            throw new Error(`Invalid integer paise string: "${paiseInput}"`);
          }
          return BigInt(trimmed);
        })();

  const isNegative = raw < 0n;
  const absPaise = isNegative ? -raw : raw;
  const rupees = absPaise / 100n;
  const paise = absPaise % 100n;

  const formattedRupees = INR_INTEGER_FORMATTER.format(rupees);
  const formattedPaise = paise.toString(10).padStart(2, '0');
  const sign = isNegative ? '-' : '';

  return `${sign}₹${formattedRupees}.${formattedPaise}`;
}
