// Purchase amounts (`*_minor` columns) are stored as whole currency amounts: TWD is stored in
// dollars (WF2 "整數，台幣以元"; the purchase editor only accepts integers and the purchase list
// shows them as-is). Do not scale by Intl's ISO fraction digits — that showed TWD 5,365 as 53.65.
export function formatStoredMoney(lang: string, currency: string, amount: number | bigint, showCurrency = true): string | null {
    if (!/^[A-Z]{3}$/.test(currency) || !Intl.supportedValuesOf('currency').includes(currency)) return null;
    const value = BigInt(amount);
    const formatter = new Intl.NumberFormat(lang, {
        style: 'currency', currency, currencyDisplay: 'code', minimumFractionDigits: 0, maximumFractionDigits: 0,
    });
    return formatter.formatToParts(value)
        .filter(part => showCurrency || part.type !== 'currency')
        .map(part => part.value).join('').trim();
}
