import { collectionItemTypeLabel } from './collection-item-types';

const status = {
 owned: ['已收藏', 'Owned'], preordered: ['預購中', 'Preordered'],
 wishlist: ['願望清單', 'Wishlist'], not_owned: ['未收藏', 'Not owned'],
 sold: ['已售出', 'Sold'], gifted_away: ['已贈出', 'Gifted away'],
 unknown: ['未知', 'Unknown'], archived: ['已封存', 'Archived'],
} as const;
const scope = {production: ['正式', 'Production'], test: ['測試', 'Test']} as const;
const seals = {unknown: status.unknown, sealed: ['未拆封', 'Sealed'], unsealed: ['已拆封', 'Unsealed']} as const;
const trades = {
 unknown: status.unknown, new: ['全新', 'New'],
 secondhand_like_new: ['二手近全新', 'Secondhand, like new'],
 secondhand_used: ['二手使用過', 'Secondhand, used'],
 secondhand_incomplete: ['二手缺件', 'Secondhand, incomplete'],
 secondhand_damaged: ['二手損壞', 'Secondhand, damaged'],
} as const;
const catalogTypes = new Map([
 ['boardgame', 'base'], ['boardgameexpansion', 'expansion'], ['boardgameaccessory', 'accessory'],
]);

function label(table: Record<string, readonly [string, string]>, key: string, en: boolean) {
 return Object.hasOwn(table, key) ? table[key][en ? 1 : 0] : key;
}

export const adminStatusLabel = (key: string, en: boolean) => label(status, key, en);
export const adminScopeLabel = (key: string, en: boolean) => label(scope, key, en);
export const adminSealLabel = (key: string, en: boolean) => label(seals, key, en);
export const adminTradeLabel = (key: string, en: boolean) => label(trades, key, en);
export const adminGameTypeLabel = (key: string, en: boolean) => {
 const type = catalogTypes.get(key) ?? key;
 return ['base','expansion','standalone','bundle','accessory','storage','promo','other','unknown'].includes(type)
  ? collectionItemTypeLabel(type, en) : key;
};
