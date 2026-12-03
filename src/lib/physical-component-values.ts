export const componentTypes = ['card', 'token', 'miniature', 'tile', 'board', 'die', 'other'] as const;
export const componentUnits = ['piece', 'card', 'tile', 'die', 'sheet', 'box', 'pack', 'set', 'other'] as const;
export const maxComponentQuantity = 100_000;
export const earliestCountDate = '2000-01-01';

const taipeiDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei', year: 'numeric',
    month: '2-digit', day: '2-digit',
    calendar: 'gregory', numberingSystem: 'latn' });

export function todayInTaipei(now = new Date()): string {
    const parts = taipeiDate.formatToParts(now);
    const part = (type: 'year' | 'month' | 'day') => parts.find(value => value.type === type)!.value;
    return `${part('year')}-${part('month').padStart(2, '0')}-${part('day').padStart(2, '0')}`;
}

export function isCountDate(value: unknown, today = todayInTaipei()): value is string {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)
        || value < earliestCountDate || value > today) return false;
    const time = Date.parse(value + 'T00:00:00Z');
    // Parsing alone can normalize an impossible day into the next month.
    return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
}

export const componentKinds = [
    { code: "rulebook", name_zh: "說明書／劇本冊", name_en: "Rulebook / Scenario Book", default_unit: "piece", sort_order: 10, legacy_type: "booklet", is_active: 1 },
    { code: "card", name_zh: "卡牌", name_en: "Cards", default_unit: "card", sort_order: 20, legacy_type: "card", is_active: 1 },
    { code: "token", name_zh: "標記", name_en: "Tokens", default_unit: "piece", sort_order: 30, legacy_type: "token", is_active: 1 },
    { code: "tile", name_zh: "板塊", name_en: "Tiles", default_unit: "tile", sort_order: 40, legacy_type: "tile", is_active: 1 },
    { code: "board", name_zh: "圖板", name_en: "Boards", default_unit: "piece", sort_order: 50, legacy_type: "board", is_active: 1 },
    { code: "die", name_zh: "骰子", name_en: "Dice", default_unit: "die", sort_order: 60, legacy_type: "die", is_active: 1 },
    { code: "meeple", name_zh: "棋子／米寶", name_en: "Meeples / Pawns", default_unit: "piece", sort_order: 70, legacy_type: "token", is_active: 1 },
    { code: "miniature", name_zh: "模型", name_en: "Miniatures", default_unit: "piece", sort_order: 80, legacy_type: "miniature", is_active: 1 },
    { code: "score_pad", name_zh: "計分紙／紀錄本", name_en: "Score Pads / Sheets", default_unit: "sheet", sort_order: 90, legacy_type: "sheet", is_active: 1 },
    { code: "reference_sheet", name_zh: "紙張／參考表", name_en: "Sheets / Reference Cards", default_unit: "card", sort_order: 100, legacy_type: "sheet", is_active: 1 },
    { code: "currency", name_zh: "籌碼／金屬幣／紙幣", name_en: "Chips / Metal Coins / Paper Money", default_unit: "piece", sort_order: 110, legacy_type: "other", is_active: 1 },
    { code: "player_screen", name_zh: "擋板", name_en: "Player Screens", default_unit: "piece", sort_order: 120, legacy_type: "other", is_active: 1 },
    { code: "standee", name_zh: "立牌", name_en: "Standees", default_unit: "piece", sort_order: 130, legacy_type: "other", is_active: 1 },
    { code: "base", name_zh: "底座", name_en: "Bases", default_unit: "piece", sort_order: 140, legacy_type: "other", is_active: 1 },
    { code: "base_ring", name_zh: "底座環", name_en: "Colored Base Rings", default_unit: "piece", sort_order: 150, legacy_type: "other", is_active: 1 },
    { code: "draw_bag", name_zh: "抽袋", name_en: "Draw Bags", default_unit: "piece", sort_order: 160, legacy_type: "other", is_active: 1 },
    { code: "dial", name_zh: "齒輪與轉輪", name_en: "Dials / Rondels", default_unit: "piece", sort_order: 170, legacy_type: "other", is_active: 1 },
    { code: "spinner", name_zh: "轉盤", name_en: "Spinners", default_unit: "piece", sort_order: 180, legacy_type: "other", is_active: 1 },
    { code: "timer", name_zh: "砂漏／計時器", name_en: "Sand Timers", default_unit: "piece", sort_order: 190, legacy_type: "other", is_active: 1 },
    { code: "playmat", name_zh: "遊戲墊", name_en: "Playmats", default_unit: "card", sort_order: 200, legacy_type: "other", is_active: 1 },
    { code: "terrain", name_zh: "立體建築／地形", name_en: "3D Terrain / Buildings", default_unit: "piece", sort_order: 210, legacy_type: "other", is_active: 1 },
    { code: "electronic", name_zh: "電子裝置／App 載具", name_en: "Electronic Modules", default_unit: "piece", sort_order: 220, legacy_type: "other", is_active: 1 },
    { code: "storage", name_zh: "收納盒", name_en: "Storage Box", default_unit: "box", sort_order: 230, legacy_type: "other", is_active: 1 },
    { code: "insert", name_zh: "收納內襯", name_en: "Inserts / Organizers", default_unit: "piece", sort_order: 240, legacy_type: "insert", is_active: 1 },
    { code: "exclusive", name_zh: "專屬配件", name_en: "Exclusive Accessories", default_unit: "piece", sort_order: 250, legacy_type: "other", is_active: 1 },
    { code: "other", name_zh: "其他", name_en: "Other", default_unit: "piece", sort_order: 9990, legacy_type: "other", is_active: 1 },
] as const;

export function findComponentKind(code: unknown) {
    return componentKinds.find(kind => kind.code === code);
}

export function displayedComponentKind(kind: string | null, legacyType: string) {
    const fallback = legacyType === 'booklet' ? 'rulebook' : legacyType === 'sheet' ? 'score_pad' : legacyType;
    return findComponentKind(kind ?? fallback) ?? findComponentKind('other')!;
}

export function resolveComponentKind(value: string) {
    const normalized = value.trim().toLowerCase();
    const matches = componentKinds.filter(kind =>
        [kind.code, kind.name_zh, kind.name_en, ...kind.name_zh.split('／'), ...kind.name_en.split('/')]
            .some(alias => alias.trim().toLowerCase() === normalized));
    return matches.length === 1 ? matches[0] : undefined;
}
