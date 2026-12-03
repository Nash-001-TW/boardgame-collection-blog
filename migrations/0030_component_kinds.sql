CREATE TABLE v2_component_kinds (
    code TEXT NOT NULL PRIMARY KEY,
    name_zh TEXT NOT NULL,
    name_en TEXT NOT NULL,
    default_unit TEXT NOT NULL CHECK (default_unit IN ('piece','card','tile','die','sheet','box','pack','set','other')),
    sort_order INTEGER NOT NULL,
    legacy_type TEXT NOT NULL CHECK (legacy_type IN ('card','tile','token','miniature','die','board','booklet','sheet','insert','other')),
    is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1))
);

INSERT INTO v2_component_kinds (code, name_zh, name_en, default_unit, sort_order, legacy_type, is_active)
VALUES
    ('rulebook', '說明書／劇本冊', 'Rulebook / Scenario Book', 'piece', 10, 'booklet', 1),
    ('card', '卡牌', 'Cards', 'card', 20, 'card', 1),
    ('token', '標記', 'Tokens', 'piece', 30, 'token', 1),
    ('tile', '板塊', 'Tiles', 'tile', 40, 'tile', 1),
    ('board', '圖板', 'Boards', 'piece', 50, 'board', 1),
    ('die', '骰子', 'Dice', 'die', 60, 'die', 1),
    ('meeple', '棋子／米寶', 'Meeples / Pawns', 'piece', 70, 'token', 1),
    ('miniature', '模型', 'Miniatures', 'piece', 80, 'miniature', 1),
    ('score_pad', '計分紙／紀錄本', 'Score Pads / Sheets', 'sheet', 90, 'sheet', 1),
    ('reference_sheet', '紙張／參考表', 'Sheets / Reference Cards', 'card', 100, 'sheet', 1),
    ('currency', '籌碼／金屬幣／紙幣', 'Chips / Metal Coins / Paper Money', 'piece', 110, 'other', 1),
    ('player_screen', '擋板', 'Player Screens', 'piece', 120, 'other', 1),
    ('standee', '立牌', 'Standees', 'piece', 130, 'other', 1),
    ('base', '底座', 'Bases', 'piece', 140, 'other', 1),
    ('base_ring', '底座環', 'Colored Base Rings', 'piece', 150, 'other', 1),
    ('draw_bag', '抽袋', 'Draw Bags', 'piece', 160, 'other', 1),
    ('dial', '齒輪與轉輪', 'Dials / Rondels', 'piece', 170, 'other', 1),
    ('spinner', '轉盤', 'Spinners', 'piece', 180, 'other', 1),
    ('timer', '砂漏／計時器', 'Sand Timers', 'piece', 190, 'other', 1),
    ('playmat', '遊戲墊', 'Playmats', 'card', 200, 'other', 1),
    ('terrain', '立體建築／地形', '3D Terrain / Buildings', 'piece', 210, 'other', 1),
    ('electronic', '電子裝置／App 載具', 'Electronic Modules', 'piece', 220, 'other', 1),
    ('storage', '收納盒', 'Storage Box', 'box', 230, 'other', 1),
    ('insert', '收納內襯', 'Inserts / Organizers', 'piece', 240, 'insert', 1),
    ('exclusive', '專屬配件', 'Exclusive Accessories', 'piece', 250, 'other', 1),
    ('other', '其他', 'Other', 'piece', 9990, 'other', 1);

ALTER TABLE v2_component_definitions
    ADD COLUMN component_kind TEXT REFERENCES v2_component_kinds(code);

CREATE TRIGGER v2_component_kind_check_insert
BEFORE INSERT ON v2_component_definitions
WHEN NEW.component_kind IS NOT NULL
 AND NOT EXISTS (SELECT 1 FROM v2_component_kinds
                 WHERE code = NEW.component_kind AND legacy_type = NEW.component_type)
BEGIN
    SELECT RAISE(ABORT, 'COMPONENT_KIND_MISMATCH');
END;

CREATE TRIGGER v2_component_kind_check_update
BEFORE UPDATE OF component_kind, component_type ON v2_component_definitions
WHEN NEW.component_kind IS NOT NULL
 AND NOT EXISTS (SELECT 1 FROM v2_component_kinds
                 WHERE code = NEW.component_kind AND legacy_type = NEW.component_type)
BEGIN
    SELECT RAISE(ABORT, 'COMPONENT_KIND_MISMATCH');
END;

CREATE TRIGGER v2_component_kinds_protect_delete
BEFORE DELETE ON v2_component_kinds
BEGIN
    SELECT RAISE(ABORT, 'COMPONENT_KIND_IMMUTABLE');
END;

CREATE TRIGGER v2_component_kinds_protect_identity
BEFORE UPDATE OF code, legacy_type ON v2_component_kinds
BEGIN
    SELECT RAISE(ABORT, 'COMPONENT_KIND_IMMUTABLE');
END;

-- SQLite REPLACE can delete a conflicting row without firing its DELETE trigger.
CREATE TRIGGER v2_component_kinds_protect_replace
BEFORE INSERT ON v2_component_kinds
WHEN EXISTS (SELECT 1 FROM v2_component_kinds WHERE code = NEW.code)
BEGIN
    SELECT RAISE(ABORT, 'COMPONENT_KIND_IMMUTABLE');
END;
