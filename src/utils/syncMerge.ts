import type {
    AppData,
    CalendarEvent,
    DeletedItem,
    Memo,
    NotebookNote,
    Period,
    StickyFolder,
    StickyNote,
    TimetableCell
} from '../types';

export const DEFAULT_TIMETABLE_NAME = '通常出勤';
export const DEFAULT_PERIODS: Period[] = [
    { num: 1, start: '09:00', end: '09:30' },
    { num: 2, start: '09:30', end: '11:30' },
    { num: 3, start: '11:30', end: '12:30' },
    { num: 4, start: '12:30', end: '15:00' },
    { num: 5, start: '15:00', end: '18:00' }
];

/** 削除の墓標の保持期間 (90日) */
export const TOMBSTONE_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;

export type TombstoneKind =
    | 'event'
    | 'memo'
    | 'sticky'
    | 'stickyFolder'
    | 'notebook'
    | 'timetableCell';

export const tombstoneKey = (kind: TombstoneKind, id: string): string => `${kind}:${id}`;

export const EMPTY_DATA: AppData = {
    timetable: {
        name: DEFAULT_TIMETABLE_NAME,
        periods: DEFAULT_PERIODS,
        cells: {}
    },
    events: [],
    memos: [],
    stickies: [],
    stickyFolders: [],
    notebookNotes: [],
    isPremium: false,
    deletedItems: []
};

/**
 * 墓標配列を重複排除し、保持期間(90日)を超過した古い墓標を掃除する。
 * 同じ key がある場合は deletedAt が新しい方を優先する。
 */
export const pruneDeletedItems = (
    items: DeletedItem[] | undefined,
    nowMs: number = Date.now()
): DeletedItem[] => {
    if (!Array.isArray(items) || items.length === 0) return [];
    const map = new Map<string, DeletedItem>();
    for (const item of items) {
        if (!item || typeof item.key !== 'string' || !item.key) continue;
        if (typeof item.deletedAt !== 'string' || !item.deletedAt) continue;
        const ts = Date.parse(item.deletedAt);
        if (Number.isNaN(ts)) continue;
        if (nowMs - ts > TOMBSTONE_RETENTION_MS) continue;

        const prev = map.get(item.key);
        if (!prev || ts > Date.parse(prev.deletedAt)) {
            map.set(item.key, { key: item.key, deletedAt: item.deletedAt });
        }
    }
    return Array.from(map.values());
};

/** 2つの墓標配列を統合し、重複排除・90日超過の掃除を行う */
export const mergeDeletedItems = (
    a: DeletedItem[] | undefined,
    b: DeletedItem[] | undefined,
    nowMs: number = Date.now()
): DeletedItem[] => {
    return pruneDeletedItems([...(a || []), ...(b || [])], nowMs);
};

/** 指定キーの墓標を追加する */
export const addTombstones = (
    existing: DeletedItem[] | undefined,
    keys: string[],
    nowIso: string = new Date().toISOString()
): DeletedItem[] => {
    const added: DeletedItem[] = keys
        .filter((k) => typeof k === 'string' && k.length > 0)
        .map((key) => ({ key, deletedAt: nowIso }));
    return mergeDeletedItems(existing, added, Date.parse(nowIso) || Date.now());
};

/** 指定キーの墓標を解除（削除）する（時間割セル再登録やインポート復元時用） */
export const removeTombstones = (
    existing: DeletedItem[] | undefined,
    keys: string[]
): DeletedItem[] => {
    if (!existing || existing.length === 0) return [];
    const removeSet = new Set(keys);
    return existing.filter((item) => !removeSet.has(item.key));
};

/** AppData 内の全アイテムの墓標キー一覧を抽出する */
export const extractAllItemKeys = (appData: AppData): string[] => {
    const keys: string[] = [];
    (appData.events || []).forEach((e) => keys.push(tombstoneKey('event', e.id)));
    (appData.memos || []).forEach((m) => keys.push(tombstoneKey('memo', m.id)));
    (appData.stickies || []).forEach((s) => keys.push(tombstoneKey('sticky', s.id)));
    (appData.stickyFolders || []).forEach((f) => keys.push(tombstoneKey('stickyFolder', f.id)));
    (appData.notebookNotes || []).forEach((n) => keys.push(tombstoneKey('notebook', n.id)));
    Object.keys(appData.timetable?.cells || {}).forEach((cellKey) =>
        keys.push(tombstoneKey('timetableCell', cellKey))
    );
    return keys;
};

/** どんなデータが入っていてもクラッシュさせない安全ガード関数（後方互換維持） */
export const sanitizeData = (raw: any): AppData => {
    if (!raw || typeof raw !== 'object') return EMPTY_DATA;
    const sanitized: AppData = {
        timetable: {
            name: raw.timetable?.name || DEFAULT_TIMETABLE_NAME,
            periods:
                Array.isArray(raw.timetable?.periods) && raw.timetable.periods.length > 0
                    ? raw.timetable.periods
                    : DEFAULT_PERIODS,
            cells:
                raw.timetable?.cells && typeof raw.timetable.cells === 'object'
                    ? raw.timetable.cells
                    : {}
        },
        events: Array.isArray(raw.events) ? raw.events : [],
        memos: Array.isArray(raw.memos) ? raw.memos : [],
        stickies: Array.isArray(raw.stickies) ? raw.stickies : [],
        stickyFolders: Array.isArray(raw.stickyFolders) ? raw.stickyFolders : [],
        notebookNotes: Array.isArray(raw.notebookNotes) ? raw.notebookNotes : [],
        isPremium: typeof raw.isPremium === 'boolean' ? raw.isPremium : false,
        deletedItems: pruneDeletedItems(raw.deletedItems)
    };
    if (typeof raw.resetAt === 'string' && raw.resetAt && !Number.isNaN(Date.parse(raw.resetAt))) {
        sanitized.resetAt = raw.resetAt;
    }
    return sanitized;
};

const parseResetMs = (resetAt?: string): number => {
    if (!resetAt) return 0;
    const ms = Date.parse(resetAt);
    return Number.isNaN(ms) ? 0 : ms;
};

/**
 * 2つのデータを安全に合体（マージ）するスマート関数。
 * - resetAt（全リセット世代）が異なる場合は、新しいリセット世代側のデータを正とする。
 * - 同じ世代の場合は、両側の削除の墓標を統合したうえで、墓標に含まれる項目を除外して和集合マージを行う。
 */
export const mergeAppData = (base: AppData, incoming: AppData, nowMs: number = Date.now()): AppData => {
    const baseResetMs = parseResetMs(base.resetAt);
    const inResetMs = parseResetMs(incoming.resetAt);

    if (inResetMs > baseResetMs) {
        // incoming 側で全リセットが実行された後なので、古い base の項目は復活させない
        return sanitizeData({
            ...incoming,
            deletedItems: pruneDeletedItems(incoming.deletedItems, nowMs)
        });
    }
    if (baseResetMs > inResetMs) {
        // base 側で全リセットが実行された後なので、古い incoming の項目は復活させない
        return sanitizeData({
            ...base,
            deletedItems: pruneDeletedItems(base.deletedItems, nowMs)
        });
    }

    const mergedDeletedItems = mergeDeletedItems(base.deletedItems, incoming.deletedItems, nowMs);
    const deletedKeySet = new Set(mergedDeletedItems.map((d) => d.key));

    // 付箋の統合 (ID重複排除 + 墓標除外)
    const stickyMap = new Map<string, StickyNote>();
    (base.stickies || []).forEach((s) => stickyMap.set(s.id, s));
    (incoming.stickies || []).forEach((s) => stickyMap.set(s.id, s));
    const stickies = Array.from(stickyMap.values()).filter(
        (s) => !deletedKeySet.has(tombstoneKey('sticky', s.id))
    );

    // 付箋フォルダーの統合 (ID重複排除 + 墓標除外)
    const folderMap = new Map<string, StickyFolder>();
    (base.stickyFolders || []).forEach((f) => folderMap.set(f.id, f));
    (incoming.stickyFolders || []).forEach((f) => folderMap.set(f.id, f));
    const stickyFolders = Array.from(folderMap.values()).filter(
        (f) => !deletedKeySet.has(tombstoneKey('stickyFolder', f.id))
    );

    // カレンダー予定の統合 (ID重複排除 + 墓標除外)
    const eventMap = new Map<string, CalendarEvent>();
    (base.events || []).forEach((e) => eventMap.set(e.id, e));
    (incoming.events || []).forEach((e) => eventMap.set(e.id, e));
    const events = Array.from(eventMap.values()).filter(
        (e) => !deletedKeySet.has(tombstoneKey('event', e.id))
    );

    // メモの統合 (ID重複排除 + 墓標除外)
    const memoMap = new Map<string, Memo>();
    (base.memos || []).forEach((m) => memoMap.set(m.id, m));
    (incoming.memos || []).forEach((m) => memoMap.set(m.id, m));
    const memos = Array.from(memoMap.values()).filter(
        (m) => !deletedKeySet.has(tombstoneKey('memo', m.id))
    );

    // ノートの統合 (ID重複排除 + 墓標除外)
    const notebookMap = new Map<string, NotebookNote>();
    (base.notebookNotes || []).forEach((n) => notebookMap.set(n.id, n));
    (incoming.notebookNotes || []).forEach((n) => notebookMap.set(n.id, n));
    const notebookNotes = Array.from(notebookMap.values()).filter(
        (n) => !deletedKeySet.has(tombstoneKey('notebook', n.id))
    );

    // 時間割セルの統合 (両方にあるコマを保持しつつ、墓標にあるセルを除外)
    const mergedCells: { [key: string]: TimetableCell } = {
        ...(base.timetable?.cells || {}),
        ...(incoming.timetable?.cells || {})
    };
    Object.keys(mergedCells).forEach((cellKey) => {
        if (deletedKeySet.has(tombstoneKey('timetableCell', cellKey))) {
            delete mergedCells[cellKey];
        }
    });

    const result: AppData = {
        timetable: {
            name: incoming.timetable?.name || base.timetable?.name || DEFAULT_TIMETABLE_NAME,
            periods:
                incoming.timetable?.periods && incoming.timetable.periods.length > 0
                    ? incoming.timetable.periods
                    : base.timetable?.periods || DEFAULT_PERIODS,
            cells: mergedCells
        },
        events,
        memos,
        stickies,
        stickyFolders,
        notebookNotes,
        isPremium: !!(incoming.isPremium || base.isPremium),
        deletedItems: mergedDeletedItems
    };

    const latestResetAt = incoming.resetAt || base.resetAt;
    if (latestResetAt) {
        result.resetAt = latestResetAt;
    }

    return result;
};

/** Firestore用に全オブジェクトを100%安全なプレーンJSONへ変換・クリーン化する関数 */
export const cleanForFirestore = (data: AppData): any => {
    const sanitized = sanitizeData(data);
    return JSON.parse(
        JSON.stringify(sanitized, (_, value) => {
            if (value === undefined) return null;
            return value;
        })
    );
};

/**
 * マージ結果 (merged) に、クラウド側 (cloud) へまだ反映されていないローカル差分があるかを判定する。
 * 墓標で消えた項目があってもクラウド側にすでにその墓標があれば false となり、不要な書き戻しを防ぐ。
 */
export const hasUnsyncedLocalChanges = (merged: AppData, cloud: AppData): boolean => {
    // 1. resetAt が更新された場合
    if ((merged.resetAt || '') !== (cloud.resetAt || '')) return true;

    // 2. クラウドにまだ無い墓標（またはより新しい削除時刻）がある場合
    const cloudTombstones = new Map((cloud.deletedItems || []).map((d) => [d.key, d.deletedAt]));
    for (const item of merged.deletedItems || []) {
        const cloudAt = cloudTombstones.get(item.key);
        if (!cloudAt || Date.parse(item.deletedAt) > Date.parse(cloudAt)) {
            return true;
        }
    }

    // 3. クラウドにまだ無い項目がある場合（オフライン作成など）
    const hasNewId = <T extends { id: string }>(mergedList: T[] = [], cloudList: T[] = []): boolean => {
        const cloudIds = new Set(cloudList.map((i) => i.id));
        return mergedList.some((i) => !cloudIds.has(i.id));
    };

    if (hasNewId(merged.events, cloud.events)) return true;
    if (hasNewId(merged.memos, cloud.memos)) return true;
    if (hasNewId(merged.stickies, cloud.stickies)) return true;
    if (hasNewId(merged.stickyFolders, cloud.stickyFolders)) return true;
    if (hasNewId(merged.notebookNotes, cloud.notebookNotes)) return true;

    const cloudCells = cloud.timetable?.cells || {};
    const mergedCells = merged.timetable?.cells || {};
    for (const cellKey of Object.keys(mergedCells)) {
        if (!(cellKey in cloudCells)) return true;
    }

    // 4. 墓標によりクラウド側の古い項目が除外された結果、クラウド側にも残骸がある場合は墓標と除外済み結果を同期するため書き戻す
    const mergedDeletedSet = new Set((merged.deletedItems || []).map((d) => d.key));
    const hasDeletedInCloud = (
        (cloud.events || []).some((e) => mergedDeletedSet.has(tombstoneKey('event', e.id))) ||
        (cloud.memos || []).some((m) => mergedDeletedSet.has(tombstoneKey('memo', m.id))) ||
        (cloud.stickies || []).some((s) => mergedDeletedSet.has(tombstoneKey('sticky', s.id))) ||
        (cloud.stickyFolders || []).some((f) => mergedDeletedSet.has(tombstoneKey('stickyFolder', f.id))) ||
        (cloud.notebookNotes || []).some((n) => mergedDeletedSet.has(tombstoneKey('notebook', n.id))) ||
        Object.keys(cloudCells).some((k) => mergedDeletedSet.has(tombstoneKey('timetableCell', k)))
    );
    if (hasDeletedInCloud) return true;

    return false;
};
