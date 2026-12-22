import { createWorldbookBindings } from './worldbook-bindings.js';
import { normalizeComparableText, renderTextDifference, renderTextEditor } from './compare-diff.js';

function worldbookEntryIdentifier(entry, fallback = '') {
    const value = entry?.uid ?? entry?.id ?? fallback;
    const number = Number(value);
    return Number.isSafeInteger(number) && number >= 0 ? number : null;
}

function worldbookOriginalExtensionValue(raw, camelKey, snakeKey = camelKey, fallback = null) {
    if (raw?.[camelKey] !== undefined) return raw[camelKey];
    if (raw?.extensions?.[snakeKey] !== undefined) return raw.extensions[snakeKey];
    return fallback;
}

function synchronizeWorldbookOriginalEntry(existing, raw, uid, displayIndex) {
    const source = raw && typeof raw === 'object' ? raw : {};
    const original = existing && typeof existing === 'object' ? { ...existing } : {};
    const extensions = {
        ...(original.extensions && typeof original.extensions === 'object' ? original.extensions : {}),
        ...(source.extensions && typeof source.extensions === 'object' ? source.extensions : {}),
    };
    const position = Number(source.position ?? extensions.position);
    const triggers = worldbookOriginalExtensionValue(source, 'triggers', 'triggers', []);

    extensions.display_index = Number.isFinite(Number(source.displayIndex)) ? Number(source.displayIndex) : displayIndex;
    extensions.exclude_recursion = Boolean(worldbookOriginalExtensionValue(source, 'excludeRecursion', 'exclude_recursion', false));
    extensions.prevent_recursion = Boolean(worldbookOriginalExtensionValue(source, 'preventRecursion', 'prevent_recursion', false));
    extensions.delay_until_recursion = Boolean(worldbookOriginalExtensionValue(source, 'delayUntilRecursion', 'delay_until_recursion', false));
    extensions.depth = Number(worldbookOriginalExtensionValue(source, 'depth', 'depth', 4));
    extensions.probability = Number(worldbookOriginalExtensionValue(source, 'probability', 'probability', 100));
    extensions.useProbability = Boolean(worldbookOriginalExtensionValue(source, 'useProbability', 'useProbability', true));
    extensions.position = Number.isInteger(position) ? position : 1;
    extensions.role = Number(worldbookOriginalExtensionValue(source, 'role', 'role', 0));
    extensions.selectiveLogic = Number(worldbookOriginalExtensionValue(source, 'selectiveLogic', 'selectiveLogic', 0));
    extensions.outlet_name = String(worldbookOriginalExtensionValue(source, 'outletName', 'outlet_name', ''));
    extensions.group = String(worldbookOriginalExtensionValue(source, 'group', 'group', ''));
    extensions.group_override = Boolean(worldbookOriginalExtensionValue(source, 'groupOverride', 'group_override', false));
    extensions.group_weight = Number(worldbookOriginalExtensionValue(source, 'groupWeight', 'group_weight', 100));
    extensions.scan_depth = worldbookOriginalExtensionValue(source, 'scanDepth', 'scan_depth', null);
    extensions.case_sensitive = worldbookOriginalExtensionValue(source, 'caseSensitive', 'case_sensitive', null);
    extensions.match_whole_words = worldbookOriginalExtensionValue(source, 'matchWholeWords', 'match_whole_words', null);
    extensions.use_group_scoring = worldbookOriginalExtensionValue(source, 'useGroupScoring', 'use_group_scoring', null);
    extensions.automation_id = String(worldbookOriginalExtensionValue(source, 'automationId', 'automation_id', ''));
    extensions.vectorized = Boolean(worldbookOriginalExtensionValue(source, 'vectorized', 'vectorized', false));
    extensions.sticky = worldbookOriginalExtensionValue(source, 'sticky', 'sticky', null);
    extensions.cooldown = worldbookOriginalExtensionValue(source, 'cooldown', 'cooldown', null);
    extensions.delay = worldbookOriginalExtensionValue(source, 'delay', 'delay', null);
    extensions.match_persona_description = Boolean(worldbookOriginalExtensionValue(source, 'matchPersonaDescription', 'match_persona_description', false));
    extensions.match_character_description = Boolean(worldbookOriginalExtensionValue(source, 'matchCharacterDescription', 'match_character_description', false));
    extensions.match_character_personality = Boolean(worldbookOriginalExtensionValue(source, 'matchCharacterPersonality', 'match_character_personality', false));
    extensions.match_character_depth_prompt = Boolean(worldbookOriginalExtensionValue(source, 'matchCharacterDepthPrompt', 'match_character_depth_prompt', false));
    extensions.match_scenario = Boolean(worldbookOriginalExtensionValue(source, 'matchScenario', 'match_scenario', false));
    extensions.match_creator_notes = Boolean(worldbookOriginalExtensionValue(source, 'matchCreatorNotes', 'match_creator_notes', false));
    extensions.triggers = Array.isArray(triggers) ? [...triggers] : [];
    extensions.ignore_budget = Boolean(worldbookOriginalExtensionValue(source, 'ignoreBudget', 'ignore_budget', false));

    return {
        ...original,
        id: uid,
        uid,
        keys: Array.isArray(source.key) ? [...source.key] : [],
        secondary_keys: Array.isArray(source.keysecondary) ? [...source.keysecondary] : [],
        comment: String(source.comment ?? ''),
        content: String(source.content ?? ''),
        constant: Boolean(source.constant),
        selective: Boolean(source.selective),
        selectiveLogic: Number(source.selectiveLogic ?? extensions.selectiveLogic ?? 0),
        insertion_order: Number(source.order ?? 0),
        enabled: !Boolean(source.disable),
        position: extensions.position === 0 ? 'before_char' : 'after_char',
        extensions,
    };
}

/**
 * Keep the character-card copy of an embedded lorebook aligned with the
 * internal SillyTavern entries object. Standalone lorebooks have no
 * originalData.entries array and pass through unchanged.
 */
export function synchronizeWorldbookOriginalData(document) {
    if (!document || typeof document !== 'object' || !Array.isArray(document.originalData?.entries)) return document;
    const entries = document.entries && typeof document.entries === 'object' ? document.entries : {};
    const originals = document.originalData.entries;
    const originalByUid = new Map();
    originals.forEach((entry, index) => {
        const uid = worldbookEntryIdentifier(entry, index);
        if (uid !== null && !originalByUid.has(uid)) originalByUid.set(uid, entry);
    });
    const synchronized = Object.entries(entries).map(([key, raw], index) => {
        const uid = worldbookEntryIdentifier(raw, key);
        if (uid === null) return null;
        return synchronizeWorldbookOriginalEntry(originalByUid.get(uid), raw, uid, index);
    }).filter(Boolean);
    document.originalData = { ...document.originalData, entries: synchronized };
    return document;
}

export function createWorldbookModule(deps) {
    const {
        host, getContext, getChat, chatKey, currentCharacterCard, deepClone,
        stProxyJson, notify, renderPanel, getRoot, requestDialog, requestSaveBeforeClose,
        escapeHTML, messageId, messageName, messageText, infoButton, countNonWhitespaceCharacters,
    } = deps;

    let worldbookLoading = false;
    let worldbookLoadedOnce = false;
    let worldbookLoadedContextKey = '';
    let worldbookLoadScheduledContextKey = '';
    let worldbookSaving = false;
    let worldbookBooks = [];
    let worldbookBook = '';
    let worldbookDocument = null;
    let worldbookEntries = [];
    let worldbookSearch = '';
    let worldbookVisibleLimit = 120;
    let worldbookSelected = new Set();
    let worldbookEditingUid = '';
    let worldbookDraft = null;
    let worldbookDraftDirty = false;
    let worldbookBatchMode = false;
    let worldbookCopyTarget = '';
    let worldbookSimulation = null;
    let worldbookCompareOpen = false;
    let worldbookCompareLoading = false;
    let worldbookCompareTarget = '';
    let worldbookCompareDocument = null;
    let worldbookCompareEntries = [];
    let worldbookCompareDraft = null;
    const worldbookPendingDocuments = new Map();

    const bindings = createWorldbookBindings({ ...deps, entryLabel: worldbookRecordLabel }, async name => {
        const cached = name === worldbookBook ? worldbookEntries : worldbookPendingDocuments.get(name)?.records;
        const records = cached ?? worldbookRecords(await loadWorldInfoDocument(name));
        return sortWorldbookRecords(records).map(record => ({
            uid: record.uid, raw: record.raw, label: worldbookRecordLabel(record), enabled: !record.raw.disable,
        }));
    }, () => {
        worldbookSimulation = null;
        renderPanel();
    }, sortWorldbookRecords, scanWorldbook);

    function currentCharacterWorldBookName() {
        const card = currentCharacterCard();
        return String(card?.data?.extensions?.world || card?.extensions?.world || '').trim();
    }
    
    function currentWorldbookContextKey() {
        const context = getContext();
        const characterId = context.characterId ?? context.this_chid ?? host.this_chid ?? '';
        const conversation = context.groupId
            ? `group:${context.groupId}`
            : `character:${characterId}`;
        return `${conversation}\u0000${chatKey()}\u0000${currentCharacterWorldBookName()}`;
    }
    
    async function getWorldBookNames(force = false) {
        const context = getContext();
        const readNames = () => {
            try {
                const values = typeof context.getWorldInfoNames === 'function'
                    ? context.getWorldInfoNames()
                    : context.world_names || context.worldNames || host.world_names || host.worldNames;
                return Array.isArray(values)
                    ? [...new Set(values.map(String).filter(Boolean))].sort((a, b) => a.localeCompare(b))
                    : [];
            } catch (_) {
                return [];
            }
        };
        const direct = readNames();
        if (!force && direct.length) return direct;
        // 只有缓存确实不存在时才刷新列表；打开管理页不应触发酒馆全局世界书刷新。
        try { await context.updateWorldInfoList?.(); } catch (_) {}
        const refreshed = readNames();
        if (refreshed.length) return refreshed;
        const data = await stProxyJson('/api/settings/get', {});
        return [...new Set((Array.isArray(data?.world_names) ? data.world_names : []).map(String).filter(Boolean))].sort((a, b) => a.localeCompare(b));
    }
    
    async function loadWorldInfoDocument(name) {
        const context = getContext();
        if (typeof context.loadWorldInfo === 'function') {
            const data = await context.loadWorldInfo(name);
            if (data && typeof data === 'object') return deepClone(data);
        }
        return deepClone(await stProxyJson('/api/worldinfo/get', { name }));
    }
    
    async function saveWorldInfoDocument(name, data, { refreshList = false, verify: verifyAfterSave = false } = {}) {
        const context = getContext();
        if (typeof context.saveWorldInfo !== 'function') throw new Error('酒馆没有提供可用的世界书保存接口');
        const prepared = synchronizeWorldbookOriginalData(deepClone(data));
        const saved = await context.saveWorldInfo(name, prepared, true);
        if (saved === false) throw new Error('酒馆未能保存世界书');
        if (refreshList) {
            try { await context.updateWorldInfoList?.(); } catch (_) {}
        }
        if (!verifyAfterSave) return;
        // 重命名前从服务端核对，读到缓存不能证明目标已写入。
        const verified = await stProxyJson('/api/worldinfo/get', { name });
        const expected = Object.keys(prepared.entries);
        if (!verified?.entries || Object.keys(verified.entries).length !== expected.length
            || expected.some(id => JSON.stringify(verified.entries[id]) !== JSON.stringify(prepared.entries[id]))) {
            throw new Error('世界书回读内容与提交数据不一致，请核对后重试');
        }
    }

    /* Worldbook manager: numeric UID and native send order. */
    const WORLDBOOK_POSITIONS = Object.freeze([
        { value: 0, label: '角色定义前' },
        { value: 1, label: '角色定义后' },
        { value: 2, label: '作者注释前' },
        { value: 3, label: '作者注释后' },
        { value: 4, label: '深度（Depth）' },
        { value: 5, label: '示例消息前' },
        { value: 6, label: '示例消息后' },
        { value: 7, label: '命名出口' },
    ]);
    
    function worldbookInteger(value, fallback = 0) {
        const number = Number(value);
        return Number.isSafeInteger(number) && number >= 0 ? number : fallback;
    }
    
    function worldbookDisplayIndex(raw, fallback) {
        const candidates = [raw?.displayIndex, raw?.extensions?.displayIndex, raw?.extensions?.display_index];
        const value = candidates.find((candidate) => Number.isFinite(Number(candidate)));
        return value === undefined ? fallback : Number(value);
    }
    
    async function loadFreshWorldInfoDocument(name) {
        try {
            return deepClone(await stProxyJson('/api/worldinfo/get', { name }));
        } catch (_) {
            return loadWorldInfoDocument(name);
        }
    }
    
    function worldbookRecords(data) {
        const source = Object.entries(data?.entries || {});
        const reserved = new Set();
        source.forEach(([key, raw]) => {
            const candidate = Number(raw?.uid ?? key);
            if (Number.isSafeInteger(candidate) && candidate >= 0) reserved.add(candidate);
        });
        const claimed = new Set();
        let nextUid = 0;
        const allocate = () => {
            while (reserved.has(nextUid) || claimed.has(nextUid)) nextUid += 1;
            const uid = nextUid++;
            claimed.add(uid);
            return uid;
        };
        return source.map(([key, raw], index) => {
            const value = raw && typeof raw === 'object' ? deepClone(raw) : {};
            const candidate = Number(value.uid ?? key);
            const uid = Number.isSafeInteger(candidate) && candidate >= 0 && !claimed.has(candidate)
                ? candidate
                : allocate();
            claimed.add(uid);
            // 酒馆可能把递归字段放在顶层或 extensions 中，读取后统一到编辑模型。
            if (value.excludeRecursion === undefined) value.excludeRecursion = Boolean(value.extensions?.exclude_recursion);
            if (value.preventRecursion === undefined) value.preventRecursion = Boolean(value.extensions?.prevent_recursion);
            value.uid = uid;
            const displayIndex = worldbookDisplayIndex(value, index);
            value.displayIndex = displayIndex;
            return { uid: String(uid), raw: value, displayIndex, savedContent: value.content ?? '' };
        });
    }
    
    function serializeWorldbookRecords(records) {
        const entries = {};
        for (const record of records || []) {
            const raw = { ...record.raw, extensions: { ...record.raw.extensions } };
            const uid = worldbookInteger(raw.uid ?? record?.uid, 0);
            const displayIndex = Number.isFinite(Number(record?.displayIndex))
                ? Number(record.displayIndex)
                : worldbookDisplayIndex(raw, 0);
            raw.uid = uid;
            raw.displayIndex = displayIndex;
            if (raw.extensions && typeof raw.extensions === 'object') {
                if (Object.prototype.hasOwnProperty.call(raw.extensions, 'displayIndex')) raw.extensions.displayIndex = displayIndex;
                if (Object.prototype.hasOwnProperty.call(raw.extensions, 'display_index')) raw.extensions.display_index = displayIndex;
            }
            raw.excludeRecursion = Boolean(raw.excludeRecursion);
            raw.preventRecursion = Boolean(raw.preventRecursion);
            raw.extensions.exclude_recursion = raw.excludeRecursion;
            raw.extensions.prevent_recursion = raw.preventRecursion;
            entries[String(uid)] = raw;
        }
        return entries;
    }
    
    function worldbookRecordLabel(record) {
        const raw = record?.raw || {};
        const keys = Array.isArray(raw.key) ? raw.key.filter(Boolean).join('、') : '';
        return String(raw.comment || raw.name || keys || `条目 ${record?.uid || ''}`);
    }
    
    function worldbookWordCount(record) {
        return countNonWhitespaceCharacters(record?.raw?.content);
    }
    
    function worldbookRecordSearchText(record) {
        const raw = record?.raw || {};
        return [
            worldbookRecordLabel(record),
            record?.uid,
            ...(Array.isArray(raw.key) ? raw.key : []),
            ...(Array.isArray(raw.keysecondary) ? raw.keysecondary : []),
            raw.content || '',
            raw.group || '',
        ].join('\n').toLowerCase();
    }
    
    function worldbookUidNumber(record) {
        const value = Number(record?.raw?.uid ?? record?.uid);
        return Number.isFinite(value) ? value : Number.MAX_SAFE_INTEGER;
    }
    
    // Match SillyTavern's final prompt order for the internal worldbook list.
    // ST processes activated entries by Order descending, then unshifts the
    // before/after, author-note and example buckets. Thus the visible text
    // order within each position is Order ascending. Depth/chat interleaving
    // is intentionally not flattened here; only worldbook-internal order is
    // represented. UID is only a deterministic tie-breaker for equal Order.
    function worldbookPosition(raw) {
        const value = Number(raw?.position);
        return Number.isInteger(value) && value >= 0 && value <= 7 ? value : 1;
    }
    
    function worldbookOrder(raw) {
        const value = Number(raw?.order);
        return Number.isFinite(value) ? value : 0;
    }
    
    function worldbookDepth(raw) {
        const value = Number(raw?.depth);
        return Number.isFinite(value) ? value : 4;
    }
    
    function worldbookGroupKey(record) {
        const position = Number.isInteger(Number(record?.raw?.position)) ? Number(record.raw.position) : 1;
        return position === 4 ? `position-${position}-depth-${Number(record?.raw?.depth ?? 4)}` : `position-${position}`;
    }
    
    function sortWorldbookRecords(records) {
        const list = Array.isArray(records) ? records.slice() : [];
        return list.sort((a, b) => {
            const positionCompare = worldbookPosition(a.raw) - worldbookPosition(b.raw);
            if (positionCompare) return positionCompare;
            // At-depth entries are placed by chat depth first.  Larger depth
            // means an earlier position in the prompt history; Order only
            // controls entries sharing that same depth.
            if (worldbookPosition(a.raw) === 4) {
                const depthCompare = worldbookDepth(b.raw) - worldbookDepth(a.raw);
                if (depthCompare) return depthCompare;
            }
            return worldbookOrder(a.raw) - worldbookOrder(b.raw)
                || worldbookUidNumber(a) - worldbookUidNumber(b)
                || Number(a.displayIndex ?? 0) - Number(b.displayIndex ?? 0);
        });
    }
    
    function normalizeWorldbookDisplayIndexes(records) {
        const ordered = (Array.isArray(records) ? records.slice() : []).sort((a, b) => Number(a.displayIndex ?? 0) - Number(b.displayIndex ?? 0)
            || worldbookUidNumber(a) - worldbookUidNumber(b));
        ordered.forEach((record, index) => {
            record.displayIndex = index;
            record.raw.displayIndex = index;
            if (record.raw.extensions && typeof record.raw.extensions === 'object') {
                if (Object.prototype.hasOwnProperty.call(record.raw.extensions, 'displayIndex')) record.raw.extensions.displayIndex = index;
                if (Object.prototype.hasOwnProperty.call(record.raw.extensions, 'display_index')) record.raw.extensions.display_index = index;
            }
        });
        return records;
    }
    
    function currentWorldbookView() {
        // Manager and AI context use the same position-first comparator.
        return sortWorldbookRecords(worldbookEntries);
    }
    
    function markWorldbookDirty() {
        worldbookSimulation = null;
        worldbookPendingDocuments.set(worldbookBook, { document: worldbookDocument, records: worldbookEntries });
    }

    function markWorldbookDraftDirty() {
        if (worldbookDraftDirty) return;
        worldbookDraftDirty = true;
        syncSaveStatus();
    }

    function syncSaveStatus() {
        if (!getRoot()) return;
        const draftStatus = getRoot().querySelector('[data-worldbook-draft-status]');
        if (draftStatus && worldbookDraftDirty) draftStatus.textContent = '当前条目有未暂存修改';
        const saveStatus = getRoot().querySelector('[data-worldbook-save-status]');
        if (saveStatus) saveStatus.parentElement.hidden = false;
        const save = getRoot().querySelector('[data-action="save-worldbook"]');
        if (save) save.disabled = worldbookSaving;
    }
    
    function syncWorldbookSelectionUI() {
        if (!getRoot()) return;
        getRoot().querySelectorAll('[data-worldbook-row-uid]').forEach((row) => {
            row.classList.toggle('is-selected', worldbookSelected.has(String(row.dataset.worldbookRowUid)));
        });
        const count = getRoot().querySelector('[data-worldbook-selected-count]');
        if (count) count.textContent = `已选 ${worldbookSelected.size} 条`;
        getRoot().querySelectorAll('[data-worldbook-needs-selection]').forEach((button) => {
            button.disabled = worldbookSelected.size === 0;
        });
        const copyToBook = getRoot().querySelector('[data-action="copy-worldbook-entries-to-book"]');
        if (copyToBook) copyToBook.disabled = worldbookSelected.size === 0 || !worldbookCopyTarget;
    }
    
    async function loadWorldbookManager({ force = false, book = '', contextKey = currentWorldbookContextKey() } = {}) {
        if (worldbookLoading || worldbookSaving || worldbookCompareLoading) return;
        stageWorldbookDraft();
        worldbookSimulation = null;
        if (worldbookLoadScheduledContextKey === contextKey) worldbookLoadScheduledContextKey = '';
        worldbookLoading = true;
        renderPanel();
        try {
            if (force || !worldbookBooks.length) worldbookBooks = await getWorldBookNames(force);
            const boundBook = currentCharacterWorldBookName();
            if (boundBook && !worldbookBooks.includes(boundBook)) {
                const refreshed = await getWorldBookNames(true);
                if (refreshed.length) worldbookBooks = refreshed;
            }
            const contextChanged = contextKey !== worldbookLoadedContextKey;
            const preferred = String(book || (!contextChanged ? worldbookBook : '') || boundBook || '');
            worldbookBook = worldbookBooks.includes(preferred) ? preferred : (worldbookBooks[0] || '');
            const pending = worldbookPendingDocuments.get(worldbookBook);
            worldbookDocument = pending?.document ?? (worldbookBook
                ? await (force ? loadFreshWorldInfoDocument : loadWorldInfoDocument)(worldbookBook)
                : null);
            worldbookEntries = pending?.records ?? worldbookRecords(worldbookDocument);
            worldbookSelected = new Set();
            worldbookVisibleLimit = 120;
            worldbookEditingUid = '';
            worldbookDraft = null;
            worldbookDraftDirty = false;
            worldbookBatchMode = false;
            worldbookCopyTarget = worldbookBooks.find((name) => name !== worldbookBook) || '';
            worldbookCompareOpen = false;
            worldbookCompareLoading = false;
            worldbookCompareTarget = worldbookBooks.find((name) => name !== worldbookBook) || '';
            worldbookCompareDocument = null;
            worldbookCompareEntries = [];
            worldbookCompareDraft = null;
            worldbookSimulation = null;
        } catch (error) {
            worldbookDocument = null;
            worldbookEntries = [];
            worldbookEditingUid = '';
            worldbookDraft = null;
            worldbookDraftDirty = false;
            notify(`读取世界书失败：${error.message}`, 'error');
        } finally {
            worldbookLoading = false;
            worldbookLoadedOnce = true;
            if (contextKey === currentWorldbookContextKey()) worldbookLoadedContextKey = contextKey;
            renderPanel();
        }
    }
    
    function stageWorldbookDraft() {
        if (worldbookDraftDirty) applyWorldbookDraft({ quiet: true });
        stageCompareDraft();
    }
    
    function editWorldbookEntry(uid) {
        const record = worldbookEntries.find((item) => item.uid === String(uid));
        if (!record) return;
        stageWorldbookDraft();
        worldbookEditingUid = record.uid;
        worldbookDraft = deepClone(record.raw);
        worldbookDraftDirty = false;
        renderPanel();
    }
    
    function toggleWorldbookEntry(uid) {
        const id = String(uid || '');
        if (id && id === String(worldbookEditingUid)) {
            stageWorldbookDraft();
            worldbookEditingUid = '';
            worldbookDraft = null;
            worldbookDraftDirty = false;
            renderPanel();
            return;
        }
        editWorldbookEntry(id);
    }
    
    function discardWorldbookDraft() {
        if (!worldbookEditingUid) return;
        const record = worldbookEntries.find((item) => item.uid === String(worldbookEditingUid));
        worldbookDraft = record ? deepClone(record.raw) : null;
        worldbookDraftDirty = false;
        renderPanel();
    }
    
    function applyWorldbookDraft({ quiet = false } = {}) {
        if (!worldbookDraftDirty || !worldbookDraft || !worldbookEditingUid) return false;
        const record = worldbookEntries.find((item) => item.uid === String(worldbookEditingUid));
        if (!record) return false;
        record.raw = normalizeWorldbookDraft(record, worldbookDraft);
        worldbookDraft = { ...record.raw };
        worldbookDraftDirty = false;
        markWorldbookDirty();
        if (!quiet) {
            renderPanel();
            notify('条目修改已暂存，点击“现在保存”写入文件', 'success');
        }
        return true;
    }
    
    function createWorldbookEntry() {
        if (!worldbookBook) return;
        stageWorldbookDraft();
        const used = new Set(worldbookEntries.map((record) => worldbookUidNumber(record)).filter((value) => Number.isSafeInteger(value)));
        const uid = nextWorldbookUid(used);
        normalizeWorldbookDisplayIndexes(worldbookEntries);
        const displayIndex = worldbookEntries.length;
        const raw = {
            uid, comment: '新条目', key: [], keysecondary: [], content: '',
            constant: false, selective: false, selectiveLogic: 0,
            order: 1, position: 0, disable: false,
            depth: 4, probability: 100, useProbability: true, group: '',
            excludeRecursion: false, preventRecursion: false, displayIndex,
        };
        const maxOrder = worldbookEntries
            .filter((record) => worldbookGroupKey(record) === worldbookGroupKey({ raw }))
            .reduce((max, record) => Math.max(max, Number(record.raw?.order) || 0), 0);
        raw.order = maxOrder + 1;
        worldbookEntries.push({ uid: String(uid), raw, displayIndex });
        worldbookEditingUid = String(uid);
        worldbookDraft = deepClone(raw);
        worldbookDraftDirty = false;
        markWorldbookDirty();
        renderPanel();
    }
    
    async function savePendingWorldbooks(onlyBook) {
        if (worldbookSaving || worldbookLoading || worldbookCompareLoading) return false;
        stageWorldbookDraft();
        if (!worldbookPendingDocuments.size) {
            renderPanel();
            return true;
        }
        worldbookSaving = true;
        renderPanel();
        try {
            for (const [name, pending] of [...worldbookPendingDocuments]) {
                if (onlyBook && name !== onlyBook) continue;
                const data = { ...pending.document, entries: serializeWorldbookRecords(pending.records) };
                try {
                    await saveWorldInfoDocument(name, data, { verify: Boolean(onlyBook || worldbookCompareOpen) });
                } catch (error) {
                    notify(`保存世界书“${name}”失败：${error.message}`, 'error');
                    return false;
                }
                // 以本次实际提交的内容为准，保存期间仍可能有新编辑。
                for (const record of pending.records) record.savedContent = data.entries[record.uid]?.content ?? '';
                if (worldbookPendingDocuments.get(name) === pending) worldbookPendingDocuments.delete(name);
            }
            if ((onlyBook ? worldbookPendingDocuments.has(onlyBook) : worldbookPendingDocuments.size) || worldbookDraftDirty) {
                notify('保存期间有新的修改，请再次保存。', 'info');
                return false;
            }
            notify('世界书已保存', 'success');
            return true;
        } finally {
            worldbookSaving = false;
            renderPanel();
        }
    }

    async function createWorldbookBook() {
        stageWorldbookDraft();
        const name = String(await requestDialog({
            kind: 'prompt',
            title: '新建世界书',
            label: '世界书名称',
            placeholder: '输入世界书名称',
            confirmLabel: '创建',
        }) || '').trim();
        if (!name) return;
        if (worldbookBooks.includes(name)) return notify('已经存在同名世界书', 'warning');
        try {
            await saveWorldInfoDocument(name, { entries: {} }, { refreshList: true });
            worldbookBooks = [];
            await loadWorldbookManager({ force: true, book: name });
            notify(`世界书“${name}”已创建`, 'success');
        } catch (error) {
            notify(`创建世界书失败：${error.message}`, 'error');
        }
    }
    
    async function deleteWorldbookBook(name) {
        const book = String(name || worldbookBook || '');
        if (!book) return;
        const confirmed = await requestDialog({
            title: '删除世界书',
            message: `确定删除世界书“${book}”吗？此操作会删除文件。`,
            confirmLabel: '删除',
            danger: true,
        });
        if (!confirmed) return;
        try {
            await stProxyJson('/api/worldinfo/delete', { name: book });
            if (worldbookCompareDraft?.side === 'left') worldbookCompareDraft = null;
            worldbookPendingDocuments.delete(book);
            worldbookDraftDirty = false;
            worldbookBooks = [];
            await loadWorldbookManager({ force: true });
            notify(`世界书“${book}”已删除`, 'success');
        } catch (error) {
            notify(`删除世界书失败：${error.message}`, 'error');
        }
    }
    
    async function renameWorldbookBook() {
        if (!worldbookBook) return;
        const oldName = worldbookBook;
        const name = String(await requestDialog({
            kind: 'prompt',
            title: '重命名世界书',
            label: '世界书名称',
            value: oldName,
            placeholder: '输入新的世界书名称',
            confirmLabel: '保存',
        }) || '').trim();
        if (!name || name === oldName) return;
        if (worldbookBooks.includes(name)) return notify('已经存在同名世界书', 'warning');
        try {
            stageWorldbookDraft();
            const next = { ...(worldbookDocument || {}), entries: serializeWorldbookRecords(worldbookEntries) };
            await saveWorldInfoDocument(name, next, { refreshList: true, verify: true });
            await stProxyJson('/api/worldinfo/delete', { name: oldName });
            worldbookPendingDocuments.delete(oldName);
            worldbookBooks = [];
            await loadWorldbookManager({ force: true, book: name });
            notify(`世界书已重命名为“${name}”`, 'success');
        } catch (error) {
            notify(`重命名世界书失败：${error.message}`, 'error');
        }
    }
    
    async function deleteSelectedWorldbookEntries() {
        const ids = [...worldbookSelected];
        if (!ids.length) return;
        const confirmed = await requestDialog({
            title: '删除世界书条目',
            message: `确定删除选中的 ${ids.length} 个条目吗？删除会在当前世界书中暂存，并在保存时写入。`,
            confirmLabel: '删除',
            danger: true,
        });
        if (!confirmed) return;
        if (worldbookDraftDirty && !ids.includes(String(worldbookEditingUid))) applyWorldbookDraft({ quiet: true });
        worldbookEntries = worldbookEntries.filter((record) => !worldbookSelected.has(record.uid));
        normalizeWorldbookDisplayIndexes(worldbookEntries);
        worldbookSelected = new Set();
        if (ids.includes(String(worldbookEditingUid))) {
            worldbookEditingUid = '';
            worldbookDraft = null;
            worldbookDraftDirty = false;
        }
        markWorldbookDirty();
        renderPanel();
        notify(`已暂存删除 ${ids.length} 个条目；关闭世界书管理时再统一保存`, 'success');
    }
    
    function nextWorldbookUid(existing) {
        const used = new Set([...existing].map((value) => Number(value)).filter((value) => Number.isSafeInteger(value) && value >= 0));
        let uid = 0;
        while (used.has(uid)) uid += 1;
        existing.add(uid);
        return uid;
    }
    
    function copySelectedWorldbookEntries() {
        if (!worldbookBook) return notify('请先选择一本世界书', 'warning');
        stageWorldbookDraft();
        const selected = currentWorldbookView().filter((record) => worldbookSelected.has(record.uid));
        if (!selected.length) return notify('请先勾选要复制的条目', 'warning');
        const used = new Set(worldbookEntries.map((record) => worldbookUidNumber(record)));
        const nextDisplayIndex = worldbookEntries.reduce((max, record) => Math.max(max, Number(record.displayIndex) || 0), -1) + 1;
        const copiedIds = [];
        selected.forEach((source, offset) => {
            const raw = deepClone(source.raw);
            const uid = nextWorldbookUid(used);
            const originalName = String(raw.comment || raw.name || `条目 ${source.uid}`);
            raw.uid = uid;
            raw.comment = `${originalName}（副本）`;
            raw.displayIndex = nextDisplayIndex + offset;
            worldbookEntries.push({ uid: String(uid), raw, displayIndex: raw.displayIndex });
            copiedIds.push(String(uid));
        });
        worldbookSelected = new Set(copiedIds);
        markWorldbookDirty();
        renderPanel();
        notify(`已在当前世界书复制 ${copiedIds.length} 个条目；深度、优先级、位置等设置均已保留`, 'success');
    }
    
    async function copySelectedWorldbookEntriesToBook() {
        if (!worldbookBook) return notify('请先选择一本世界书', 'warning');
        stageWorldbookDraft();
        const target = String(worldbookCopyTarget || '').trim();
        if (!target || target === worldbookBook) return notify('请先选择一本不同名的目标世界书', 'warning');
        const selected = currentWorldbookView().filter((record) => worldbookSelected.has(record.uid));
        if (!selected.length) return notify('请先勾选要复制的条目', 'warning');
        try {
            const pending = worldbookPendingDocuments.get(target);
            const document = pending?.document ?? await loadFreshWorldInfoDocument(target);
            const records = pending ? pending.records.slice() : worldbookRecords(document);
            const used = new Set(records.map((record) => worldbookUidNumber(record)));
            let displayIndex = records.reduce((max, record) => Math.max(max, Number(record.displayIndex) || 0), -1) + 1;
            const names = new Set(records.map((record) => worldbookRecordLabel(record)));
            selected.forEach((source) => {
                const raw = deepClone(source.raw);
                const uid = nextWorldbookUid(used);
                const originalName = String(raw.comment || raw.name || `条目 ${source.uid}`);
                let name = `${originalName}（复制）`;
                let suffix = 2;
                while (names.has(name)) name = `${originalName}（复制 ${suffix++}）`;
                names.add(name);
                raw.uid = uid;
                raw.comment = name;
                raw.displayIndex = displayIndex++;
                records.push({ uid: String(uid), raw, displayIndex: raw.displayIndex });
            });
            worldbookPendingDocuments.set(target, { document, records });
            renderPanel();
            notify(`已暂存复制 ${selected.length} 个条目到“${target}”`, 'success');
        } catch (error) {
            notify(`复制到目标世界书失败：${error.message}`, 'error');
        }
    }

    function worldbookCompareName(record) {
        return String(worldbookRecordLabel(record) || '').trim();
    }

    const knownTop = new Set([
        'uid', 'displayIndex', 'comment', 'name', 'title', 'content', 'key', 'keysecondary', 'constant', 'selective', 'selectiveLogic',
        'order', 'position', 'depth', 'disable', 'excludeRecursion', 'preventRecursion', 'delayUntilRecursion', 'probability', 'useProbability',
        'role', 'outletName', 'group', 'groupOverride', 'groupWeight', 'scanDepth', 'caseSensitive', 'matchWholeWords', 'useGroupScoring',
        'automationId', 'vectorized', 'sticky', 'cooldown', 'delay', 'matchPersonaDescription', 'matchCharacterDescription',
        'matchCharacterPersonality', 'matchCharacterDepthPrompt', 'matchScenario', 'matchCreatorNotes', 'triggers', 'ignoreBudget',
        'characterFilter', 'addMemo', 'extensions',
    ]);
    const knownExtensions = new Set([
        'displayIndex', 'display_index', 'exclude_recursion', 'prevent_recursion', 'delay_until_recursion', 'depth', 'probability', 'useProbability',
        'position', 'role', 'selectiveLogic', 'outlet_name', 'group', 'group_override', 'group_weight', 'scan_depth', 'case_sensitive',
        'match_whole_words', 'use_group_scoring', 'automation_id', 'vectorized', 'sticky', 'cooldown', 'delay', 'match_persona_description',
        'match_character_description', 'match_character_personality', 'match_character_depth_prompt', 'match_scenario', 'match_creator_notes',
        'triggers', 'ignore_budget',
    ]);

    function worldbookUnknownDifferenceKeys(a, b) {
        const changed = [];
        const addChanged = (prefix, left, right, known) => {
            const keys = new Set([...Object.keys(left || {}), ...Object.keys(right || {})]);
            keys.forEach((key) => {
                if (!known.has(key) && JSON.stringify(left?.[key]) !== JSON.stringify(right?.[key])) changed.push(prefix ? `${prefix}.${key}` : key);
            });
        };
        addChanged('', a, b, knownTop);
        addChanged('extensions', a?.extensions, b?.extensions, knownExtensions);
        return changed;
    }

    function worldbookCompareDifferenceLabels(left, right) {
        const a = left?.raw || {};
        const b = right?.raw || {};
        const same = (first, second) => JSON.stringify(first) === JSON.stringify(second);
        const differences = [];
        if (normalizeComparableText(a.content) !== normalizeComparableText(b.content)) differences.push('正文');
        if (!same(a.key || [], b.key || []) || !same(a.keysecondary || [], b.keysecondary || []) || Number(a.selectiveLogic || 0) !== Number(b.selectiveLogic || 0)) differences.push('关键词');
        if (Boolean(a.disable) !== Boolean(b.disable) || Boolean(a.constant) !== Boolean(b.constant)) differences.push('状态');
        if (worldbookPosition(a) !== worldbookPosition(b)) differences.push('位置');
        if (worldbookDepth(a) !== worldbookDepth(b)) differences.push('深度');
        if (worldbookOrder(a) !== worldbookOrder(b)) differences.push('优先级');
        if (Boolean(a.excludeRecursion) !== Boolean(b.excludeRecursion) || Boolean(a.preventRecursion) !== Boolean(b.preventRecursion) || worldbookOriginalExtensionValue(a, 'delayUntilRecursion', 'delay_until_recursion', false) !== worldbookOriginalExtensionValue(b, 'delayUntilRecursion', 'delay_until_recursion', false)) differences.push('递归设置');
        if (worldbookOriginalExtensionValue(a, 'useProbability', 'useProbability', true) !== worldbookOriginalExtensionValue(b, 'useProbability', 'useProbability', true) || Number(worldbookOriginalExtensionValue(a, 'probability', 'probability', 100)) !== Number(worldbookOriginalExtensionValue(b, 'probability', 'probability', 100))) differences.push('触发概率');
        if (worldbookOriginalExtensionValue(a, 'role', 'role', 0) !== worldbookOriginalExtensionValue(b, 'role', 'role', 0)) differences.push('消息角色');
        if (worldbookOriginalExtensionValue(a, 'scanDepth', 'scan_depth', null) !== worldbookOriginalExtensionValue(b, 'scanDepth', 'scan_depth', null)) differences.push('扫描深度');
        if (worldbookOriginalExtensionValue(a, 'caseSensitive', 'case_sensitive', null) !== worldbookOriginalExtensionValue(b, 'caseSensitive', 'case_sensitive', null) || worldbookOriginalExtensionValue(a, 'matchWholeWords', 'match_whole_words', null) !== worldbookOriginalExtensionValue(b, 'matchWholeWords', 'match_whole_words', null) || worldbookOriginalExtensionValue(a, 'useGroupScoring', 'use_group_scoring', null) !== worldbookOriginalExtensionValue(b, 'useGroupScoring', 'use_group_scoring', null)) differences.push('匹配规则');
        if (String(worldbookOriginalExtensionValue(a, 'group', 'group', '')) !== String(worldbookOriginalExtensionValue(b, 'group', 'group', '')) || Boolean(worldbookOriginalExtensionValue(a, 'groupOverride', 'group_override', false)) !== Boolean(worldbookOriginalExtensionValue(b, 'groupOverride', 'group_override', false)) || Number(worldbookOriginalExtensionValue(a, 'groupWeight', 'group_weight', 100)) !== Number(worldbookOriginalExtensionValue(b, 'groupWeight', 'group_weight', 100))) differences.push('分组设置');
        if (worldbookOriginalExtensionValue(a, 'sticky', 'sticky', null) !== worldbookOriginalExtensionValue(b, 'sticky', 'sticky', null) || worldbookOriginalExtensionValue(a, 'cooldown', 'cooldown', null) !== worldbookOriginalExtensionValue(b, 'cooldown', 'cooldown', null) || worldbookOriginalExtensionValue(a, 'delay', 'delay', null) !== worldbookOriginalExtensionValue(b, 'delay', 'delay', null)) differences.push('定时效果');
        if (String(worldbookOriginalExtensionValue(a, 'automationId', 'automation_id', '')) !== String(worldbookOriginalExtensionValue(b, 'automationId', 'automation_id', ''))) differences.push('自动化 ID');
        if (Boolean(worldbookOriginalExtensionValue(a, 'vectorized', 'vectorized', false)) !== Boolean(worldbookOriginalExtensionValue(b, 'vectorized', 'vectorized', false))) differences.push('向量化');
        if (String(worldbookOriginalExtensionValue(a, 'outletName', 'outlet_name', '')) !== String(worldbookOriginalExtensionValue(b, 'outletName', 'outlet_name', ''))) differences.push('命名出口');
        const matchSourceKeys = ['matchPersonaDescription', 'matchCharacterDescription', 'matchCharacterPersonality', 'matchCharacterDepthPrompt', 'matchScenario', 'matchCreatorNotes'];
        if (matchSourceKeys.some((key) => Boolean(worldbookOriginalExtensionValue(a, key, key.replace(/[A-Z]/g, (value) => `_${value.toLowerCase()}`), false)) !== Boolean(worldbookOriginalExtensionValue(b, key, key.replace(/[A-Z]/g, (value) => `_${value.toLowerCase()}`), false))) || !same(a.characterFilter || null, b.characterFilter || null)) differences.push('匹配范围');
        if (!same(worldbookOriginalExtensionValue(a, 'triggers', 'triggers', []), worldbookOriginalExtensionValue(b, 'triggers', 'triggers', []))) differences.push('生成触发器');
        if (Boolean(worldbookOriginalExtensionValue(a, 'ignoreBudget', 'ignore_budget', false)) !== Boolean(worldbookOriginalExtensionValue(b, 'ignoreBudget', 'ignore_budget', false))) differences.push('预算设置');
        if (Boolean(a.addMemo) !== Boolean(b.addMemo)) differences.push('备注设置');
        if (String(a.comment || '') !== String(b.comment || '') || String(a.name || '') !== String(b.name || '') || String(a.title || '') !== String(b.title || '')) differences.push('名称字段');
        const unknown = worldbookUnknownDifferenceKeys(a, b);
        if (unknown.length) differences.push(`扩展字段：${unknown.slice(0, 6).join('、')}${unknown.length > 6 ? '等' : ''}`);
        return differences;
    }

    function worldbookCompareRows() {
        if (!worldbookCompareOpen || !worldbookCompareTarget) return [];
        const query = worldbookSearch.trim().toLowerCase();
        const byName = (records) => new Map(records.map((record) => [worldbookCompareName(record), record]));
        const left = byName(currentWorldbookView());
        const right = byName(sortWorldbookRecords(worldbookCompareEntries));
        const rows = [];
        left.forEach((record, name) => {
            const target = right.get(name);
            if (!name || !target) return;
            if (query && !worldbookRecordSearchText(record).includes(query) && !worldbookRecordSearchText(target).includes(query)) return;
            const differences = worldbookCompareDifferenceLabels(record, target);
            if (differences.length) rows.push({ name, left: record, right: target, differences });
        });
        return rows;
    }

    async function loadWorldbookCompareTarget(name = worldbookCompareTarget) {
        stageCompareDraft();
        const target = String(name || '').trim();
        if (!target || target === worldbookBook) {
            worldbookCompareTarget = worldbookBooks.find((book) => book !== worldbookBook) || '';
        } else {
            worldbookCompareTarget = target;
        }
        if (!worldbookCompareTarget) {
            worldbookCompareDocument = null;
            worldbookCompareEntries = [];
            worldbookCompareDraft = null;
            renderPanel();
            return false;
        }
        worldbookCompareLoading = true;
        worldbookVisibleLimit = 120;
        worldbookCompareDraft = null;
        renderPanel();
        try {
            const pending = worldbookPendingDocuments.get(worldbookCompareTarget);
            worldbookCompareDocument = pending?.document ?? await loadFreshWorldInfoDocument(worldbookCompareTarget);
            worldbookCompareEntries = pending?.records ?? worldbookRecords(worldbookCompareDocument);
            return true;
        } catch (error) {
            worldbookCompareDocument = null;
            worldbookCompareEntries = [];
            notify(`读取对比世界书失败：${error.message}`, 'error');
            return false;
        } finally {
            worldbookCompareLoading = false;
            renderPanel();
        }
    }

    async function toggleWorldbookCompare() {
        if (worldbookCompareOpen) {
            stageCompareDraft();
            worldbookCompareOpen = false;
            renderPanel();
            return;
        }
        if (!worldbookBook) return notify('请先选择一本世界书', 'warning');
        if (worldbookBooks.filter((name) => name !== worldbookBook).length === 0) return notify('至少需要两本世界书才能比较', 'warning');
        stageWorldbookDraft();
        worldbookEditingUid = '';
        worldbookDraft = null;
        worldbookCompareOpen = true;
        await loadWorldbookCompareTarget(worldbookCompareTarget);
    }

    function worldbookCompareRecord(side, uid) {
        const records = side === 'right' ? worldbookCompareEntries : worldbookEntries;
        return records.find((record) => String(record.uid) === String(uid)) || null;
    }

    function startWorldbookCompareEdit(side, uid) {
        const normalizedSide = side === 'right' ? 'right' : 'left';
        stageCompareDraft();
        const record = worldbookCompareRecord(normalizedSide, uid);
        if (!record) return notify('找不到要编辑的世界书条目', 'error');
        worldbookCompareDraft = { side: normalizedSide, uid: String(record.uid), raw: deepClone(record.raw) };
        renderPanel();
    }

    function normalizeWorldbookDraft(record, draft) {
        const raw = deepClone(draft || {});
        raw.uid = worldbookInteger(record?.raw?.uid ?? record?.uid, 0);
        raw.displayIndex = Number.isFinite(Number(record?.displayIndex)) ? Number(record.displayIndex) : worldbookDisplayIndex(record?.raw, 0);
        raw.selective = Array.isArray(raw.keysecondary) && raw.keysecondary.length > 0;
        raw.selectiveLogic = [0, 1, 2, 3].includes(Number(raw.selectiveLogic)) ? Number(raw.selectiveLogic) : 0;
        return raw;
    }

    function compareDraftChanged() {
        if (!worldbookCompareDraft) return false;
        const { side, uid, raw } = worldbookCompareDraft;
        return JSON.stringify(raw) !== JSON.stringify(worldbookCompareRecord(side, uid)?.raw);
    }

    function stageCompareDraft() {
        if (!worldbookCompareDraft) return;
        const { side, uid, raw } = worldbookCompareDraft;
        const record = worldbookCompareRecord(side, uid);
        const changed = compareDraftChanged();
        worldbookCompareDraft = null;
        if (!record || !changed) return;
        record.raw = normalizeWorldbookDraft(record, raw);
        if (side === 'right') {
            worldbookPendingDocuments.set(worldbookCompareTarget, { document: worldbookCompareDocument, records: worldbookCompareEntries });
        } else markWorldbookDirty();
    }

    async function commitWorldbookCompareDraft() {
        if (!worldbookCompareDraft) return;
        const name = worldbookCompareDraft.side === 'right' ? worldbookCompareTarget : worldbookBook;
        stageCompareDraft();
        if (worldbookPendingDocuments.has(name)) await savePendingWorldbooks(name);
        else renderPanel();
    }

    async function overwriteWorldbookCompareEntry(direction, leftUid, rightUid) {
        if (worldbookCompareLoading) return;
        stageWorldbookDraft();
        const left = worldbookCompareRecord('left', leftUid);
        const right = worldbookCompareRecord('right', rightUid);
        if (!left || !right) return notify('对比条目已经变化，请刷新后重试', 'warning');
        const leftToRight = direction !== 'right-to-left';
        const source = leftToRight ? left : right;
        const destination = leftToRight ? right : left;
        const destinationSide = leftToRight ? 'right' : 'left';
        const sourceBook = leftToRight ? worldbookBook : worldbookCompareTarget;
        const destinationBook = leftToRight ? worldbookCompareTarget : worldbookBook;
        const confirmed = await requestDialog({
            title: '覆盖世界书条目',
            message: `确定用“${sourceBook}”中的“${worldbookRecordLabel(source)}”完整覆盖“${destinationBook}”的同名条目吗？正文、关键词、位置、深度、优先级和状态都会一起替换。`,
            confirmLabel: '覆盖',
            danger: true,
        });
        if (!confirmed || source !== worldbookCompareRecord(leftToRight ? 'left' : 'right', source.uid)
            || destination !== worldbookCompareRecord(destinationSide, destination.uid)) return;
        worldbookCompareDraft = { side: destinationSide, uid: destination.uid, raw: source.raw };
        await commitWorldbookCompareDraft();
    }

    function toggleWorldbookFlag(uid, field, button) {
        const record = worldbookEntries.find((item) => item.uid === String(uid));
        if (!record) return;
        const editing = record.uid === worldbookEditingUid && worldbookDraft;
        const raw = editing || record.raw;
        raw[field] = !raw[field];
        if (editing) markWorldbookDraftDirty();
        else markWorldbookDirty();
        const row = button?.closest('.ctb-worldbook-entry');
        if (!row) return renderPanel();
        row.outerHTML = renderWorldbookRows([record]);
        if (!worldbookSimulation) getRoot().querySelector('.ctb-worldbook-simulation')?.remove();
        syncSaveStatus();
    }

    function setWorldbookRecursionFlags(raw) {
        raw.excludeRecursion = true;
        raw.preventRecursion = true;
    }

    function enableCurrentWorldbookRecursionGuards() {
        if (!worldbookDraft || !worldbookEditingUid) return;
        setWorldbookRecursionFlags(worldbookDraft);
        markWorldbookDraftDirty();
        renderPanel();
    }
    
    function enableSelectedWorldbookRecursionGuards() {
        if (!worldbookSelected.size) return notify('请先勾选要处理的世界书条目', 'warning');
        stageWorldbookDraft();
        let count = 0;
        worldbookEntries.forEach((record) => {
            if (!worldbookSelected.has(record.uid)) return;
            setWorldbookRecursionFlags(record.raw);
            count += 1;
        });
        if (count) markWorldbookDirty();
        if (worldbookEditingUid) {
            const record = worldbookEntries.find((item) => item.uid === String(worldbookEditingUid));
            if (record) worldbookDraft = deepClone(record.raw);
        }
        renderPanel();
        notify(`已为 ${count} 个条目开启“不可递归 + 阻止进一步递归”，关闭工具箱时统一保存`, 'success');
    }
    
    function toggleWorldbookBatchMode() {
        worldbookBatchMode = !worldbookBatchMode;
        if (!worldbookBatchMode) worldbookSelected = new Set();
        renderPanel();
    }
    
    function setWorldbookSelection(mode) {
        const visible = currentWorldbookView().filter((record) => {
            const query = worldbookSearch.trim().toLowerCase();
            return !query || worldbookRecordSearchText(record).includes(query);
        });
        if (mode === 'clear') worldbookSelected = new Set();
        else visible.forEach((record) => worldbookSelected.add(record.uid));
        renderPanel();
    }
    
    function worldbookKeywordHits(text, keywords, caseSensitive = false) {
        return (Array.isArray(keywords) ? keywords : [])
            .map((keyword) => String(keyword || '').trim())
            .filter(Boolean)
            .filter((keyword) => text.includes(caseSensitive ? keyword : keyword.toLocaleLowerCase()));
    }
    
    function promptTemplateMessageRole(value, fallback = 'system') {
        const numeric = Number(value);
        if (numeric === 1) return 'user';
        if (numeric === 2) return 'assistant';
        if (numeric === 0) return 'system';
        const role = String(value || '').toLowerCase();
        if (role === 'user' || role === 'assistant' || role === 'system') return role;
        if (role === 'ai' || role === 'bot' || role === 'character') return 'assistant';
        return fallback;
    }
    
    function worldbookTemplateMessage(entry) {
        const position = worldbookPosition(entry?.raw);
        return {
            role: position === 4 ? promptTemplateMessageRole(entry?.raw?.role) : 'system',
            content: String(entry?.content || '').trim(),
            templateData: { world_info: entry?.raw },
        };
    }
    
    function resolveVariableMacros(value, context = getContext()) {
        const resolveScope = (global) => context.variables?.[global ? 'global' : 'local'];
        let result = String(value || '');
        result = result.replace(/{{\s*(set|add)(global)?var::([^:}]+)::([^}]*)}}/gi, (match, operation, global, name, macroValue) => {
            const scope = resolveScope(Boolean(global));
            const action = String(operation).toLowerCase();
            if (typeof scope?.[action] !== 'function') return match;
            scope[action](String(name).trim(), macroValue);
            return '';
        });
        result = result.replace(/{{\s*(get|inc|dec)(global)?var::([^}]+)}}/gi, (match, operation, global, name) => {
            const scope = resolveScope(Boolean(global));
            const action = String(operation).toLowerCase();
            if (typeof scope?.[action] !== 'function') return match;
            return String(scope[action](String(name).trim()) ?? '');
        });
        return result;
    }
    
    function substituteTemplateText(value) {
        const text = String(value || '');
        if (!text.includes('{{') && !text.includes('<')) return text;
        const context = getContext();
        try {
            if (typeof context.substituteParams === 'function') {
                const result = String(context.substituteParams(text) ?? text);
                if (!/{{\s*(?:set|get|add|inc|dec)(?:global)?var\b/i.test(result)) return result;
                const macros = context.macros;
                if (macros?.engine?.evaluate && macros?.envBuilder?.buildFromRawEnv) {
                    const evaluated = String(macros.engine.evaluate(result, macros.envBuilder.buildFromRawEnv({ content: result })) ?? result);
                    return resolveVariableMacros(evaluated, context);
                }
                return resolveVariableMacros(result, context);
            }
        } catch (error) {
            console.warn('[聊天工具箱] 酒馆宏解析失败', error);
        }
        return resolveVariableMacros(text, context);
    }
    
    async function renderPromptTemplateText(value, message, index, state) {
        let text = substituteTemplateText(value);
        if (!/<%[=_\-#]?/.test(text)) return text;
        state.api ||= host.EjsTemplate;
        if (!state.api?.evalTemplate || !state.api.prepareContext) throw new Error('条目中含有 EJS（<% … %>），但未检测到已启用的 Prompt Template 扩展。');
        try {
            state.env ||= await state.api.prepareContext({
                runType: 'custom',
                generateType: 'chat-toolbox-worldbook-simulator',
            }, getChat().length - 1);
            Object.assign(state.env, {
                message_id: index,
                is_last: false,
                is_user: message.role === 'user',
                is_system: message.role === 'system',
                name: undefined,
                world_info: undefined,
                ...(message.templateData || {}),
            });
            text = String(await state.api.evalTemplate(text, state.env, {
                filename: `chat-toolbox/worldbook-simulator/${index}`,
                cache: false,
            }) ?? '');
            return substituteTemplateText(text);
        } catch (error) {
            throw new Error(`第 ${index + 1} 个触发条目的 EJS 解析失败：${error?.message || error}`);
        }
    }
    
    async function simulateWorldbookTriggers() {
        if (!worldbookBook) return notify('请先选择一本世界书', 'warning');
        if (worldbookSimulation?.book === worldbookBook && !worldbookSimulation.last) {
            worldbookSimulation = null;
            renderPanel();
            return;
        }
        stageWorldbookDraft();
        const selected = bindings.switches()?.get(worldbookBook);
        const persona = bindings.preview(worldbookBook, worldbookEntries, selected);
        if (persona) {
            worldbookSimulation = { book: worldbookBook, persona };
            renderPanel();
            return;
        }
        const simulation = { book: worldbookBook };
        worldbookSimulation = simulation;
        const result = await scanWorldbook(currentWorldbookView(), selected, () => worldbookSimulation === simulation);
        if (!result || worldbookSimulation !== simulation) return;
        Object.assign(simulation, result);
        renderPanel();
        if (result.templateFailures) notify(`${result.templateFailures} 个条目的 EJS 解析失败，字数已按原文统计`, 'warning');
    }

    async function scanWorldbook(ordered, selected, isCurrent) {
        const chat = getChat();
        const start = Math.max(0, chat.length - 2);
        const floors = chat.slice(start).map((message, index) => ({
            id: messageId(message, start + index),
            text: `${messageName(message)}: ${messageText(message)}`,
        }));
        const scanText = floors.map((floor) => floor.text).join('\n');
        const foldedText = scanText.toLocaleLowerCase();
        const triggered = [];
        let scanned = 0;
        for (const record of ordered) {
            const raw = record.raw || {};
            if (selected ? !selected.has(record.uid) : raw.disable) continue;
            scanned += 1;
            if (raw.constant) {
                triggered.push({ uid: record.uid, label: worldbookRecordLabel(record), reason: '常驻条目', raw });
                continue;
            }
            const caseSensitive = Boolean(raw.caseSensitive ?? raw.case_sensitive);
            const source = caseSensitive ? scanText : foldedText;
            const primary = worldbookKeywordHits(source, raw.key, caseSensitive);
            if (!primary.length) continue;
            const secondaryKeys = Array.isArray(raw.keysecondary) ? raw.keysecondary.filter((item) => String(item || '').trim()) : [];
            const usesSecondary = secondaryKeys.length > 0 && raw.selective !== false;
            const secondary = usesSecondary ? worldbookKeywordHits(source, secondaryKeys, caseSensitive) : [];
            const logic = [0, 1, 2, 3].includes(Number(raw.selectiveLogic)) ? Number(raw.selectiveLogic) : 0;
            const secondaryPass = !usesSecondary
                || (logic === 0 && secondary.length > 0)
                || (logic === 1 && secondary.length < secondaryKeys.length)
                || (logic === 2 && secondary.length === 0)
                || (logic === 3 && secondary.length === secondaryKeys.length);
            if (!secondaryPass) continue;
            const logicLabel = ['AND ANY', 'NOT ALL', 'NOT ANY', 'AND ALL'][logic];
            const details = [`主关键词：${primary.join('、')}`];
            if (usesSecondary) {
                details.push(`次要逻辑：${logicLabel}`);
                details.push(secondary.length ? `命中次要：${secondary.join('、')}` : '命中次要：无');
            }
            triggered.push({ uid: record.uid, label: worldbookRecordLabel(record), reason: details.join('；'), raw });
        }
        const templateState = {};
        let templateFailures = 0;
        for (let index = 0; index < triggered.length; index += 1) {
            const item = triggered[index];
            const message = worldbookTemplateMessage({ raw: item.raw, content: String(item.raw?.content || '') });
            try {
                const rendered = await renderPromptTemplateText(message.content, message, index, templateState);
                item.characters = countNonWhitespaceCharacters(rendered);
                item.content = rendered;
            } catch (error) {
                item.characters = countNonWhitespaceCharacters(message.content);
                item.reason = `${item.reason}；EJS 解析失败，按原文统计`;
                item.content = '';
                item.contentError = '无法解析这条内容，因此不能确认实际发送正文。';
                templateFailures += 1;
                console.warn('[聊天工具箱] 世界书模拟 EJS 解析失败', error);
            }
            if (!isCurrent()) return;
            delete item.raw;
        }
        const totalCharacters = triggered.reduce((sum, item) => sum + item.characters, 0);
        return { floors: floors.map(floor => floor.id), scanned, triggered, totalCharacters, templateFailures };
    }

    function simulationContent(item) {
        return `<div class="ctb-worldbook-simulation-content${item.contentError ? ' is-error' : ''}">${escapeHTML(item.contentError || item.content)}</div>`;
    }

    function toggleWorldbookSimulationEntry(uid, button) {
        const item = worldbookSimulation?.triggered?.find((entry) => entry.uid === String(uid));
        if (!item) return;
        item.expanded = !item.expanded;
        const row = button?.closest('.ctb-worldbook-simulation-item');
        if (!row) return renderPanel();
        button.setAttribute('aria-expanded', String(item.expanded));
        row.classList.toggle('is-expanded', item.expanded);
        if (item.expanded) row.insertAdjacentHTML('beforeend', simulationContent(item));
        else row.querySelector('.ctb-worldbook-simulation-content')?.remove();
    }

    function renderWorldbookSimulation() {
        if (worldbookSimulation?.book !== worldbookBook) return '';
        if (worldbookSimulation.last) {
            const books = bindings.lastTriggers();
            if (!books?.size) return `<div class="ctb-worldbook-simulation">${books ? '上轮没有世界书条目触发。' : '暂无记录。请在当前聊天生成一轮后查看。'}</div>`;
            return `<div class="ctb-worldbook-simulation"><strong>上轮触发 · ${books.size} 本</strong>
                <div class="ctb-worldbook-simulation-list">${Array.from(books, ([name, labels]) =>
                    `<div class="ctb-last-book"><strong>${escapeHTML(name)} · ${labels.length} 条</strong><div>${labels.map(escapeHTML).join('、')}</div></div>`).join('')}</div></div>`;
        }
        if (worldbookSimulation.persona) {
            const { text, ready } = worldbookSimulation.persona;
            return `<div class="ctb-worldbook-simulation">
                <div class="ctb-worldbook-simulation-head"><strong>人设宏预览 · ${countNonWhitespaceCharacters(text)} 字</strong></div>
                ${ready ? '' : '<div class="ctb-hint">请先在「聊天绑定」中插入人设宏。</div>'}
                <div class="ctb-worldbook-simulation-content">${escapeHTML(text || '未选择有效正文，人设宏为空。')}</div>
            </div>`;
        }
        if (!worldbookSimulation.triggered) return '';
        const floorText = worldbookSimulation.floors.length
            ? worldbookSimulation.floors.map((floor) => `#${floor}`).join('、')
            : '无聊天内容';
        const items = worldbookSimulation.triggered.length
            ? worldbookSimulation.triggered.map((item) => {
                const uid = String(item.uid || '');
                const expanded = item.expanded;
                return `<div class="ctb-worldbook-simulation-item${expanded ? ' is-expanded' : ''}">
                    <button type="button" class="ctb-worldbook-simulation-toggle" data-action="toggle-worldbook-simulation-entry" data-worldbook-uid="${escapeHTML(uid)}" aria-expanded="${expanded ? 'true' : 'false'}">
                        <strong>${escapeHTML(item.label)} <em>${Number(item.characters) || 0} 字</em></strong>
                        <span>${escapeHTML(item.reason)}</span>
                        <i class="fa-solid fa-chevron-down" aria-hidden="true"></i>
                    </button>
                    ${expanded ? simulationContent(item) : ''}
                </div>`;
            }).join('')
            : '<div class="ctb-hint">最近 2 层没有触发当前世界书的关键词条目。</div>';
        return `<div class="ctb-worldbook-simulation"><div class="ctb-worldbook-simulation-head"><strong>触发结果：${worldbookSimulation.triggered.length} 条 · 总字数 ${Number(worldbookSimulation.totalCharacters) || 0}</strong><span>扫描 ${escapeHTML(floorText)} · 已开启 ${worldbookSimulation.scanned} 条</span></div><div class="ctb-worldbook-simulation-list" data-ctb-scroll-key="worldbook-simulation-list">${items}</div></div>`;
    }
    
    function renderWorldbookLogicOptions(value) {
        return ['AND ANY · 任一', 'NOT ALL · 不全有', 'NOT ANY · 一个都没有', 'AND ALL · 全部']
            .map((label, index) => `<option value="${index}"${Number(value ?? 0) === index ? ' selected' : ''}>${label}</option>`).join('');
    }

    function renderWorldbookInlineEditor(record) {
        const draft = worldbookDraft || record.raw || {};
        const positionItems = WORLDBOOK_POSITIONS.filter((item) => item.value !== 7);
        if (Number(draft.position) === 7) positionItems.push({ value: 7, label: '命名出口（保留现有设置）' });
        const positionOptions = positionItems.map((item) => `<option value="${item.value}"${Number(draft.position ?? 0) === item.value ? ' selected' : ''}>${item.label}</option>`).join('');
        const logicOptions = renderWorldbookLogicOptions(draft.selectiveLogic);
        return `<div class="ctb-worldbook-inline-editor">
            <div class="ctb-worldbook-inline-editor-head"><strong>编辑条目</strong><span data-worldbook-draft-status>${worldbookDraftDirty ? '当前条目有未暂存修改' : '已载入'}</span></div>
            <div class="ctb-worldbook-editor-grid">
                <label class="ctb-field"><span>名称</span><input class="ctb-input" id="ctb-worldbook-comment" placeholder="条目名称" value="${escapeHTML(draft.comment || '')}"></label>
                <label class="ctb-field"><span>关键词逻辑</span><select class="ctb-input" id="ctb-worldbook-selective-logic">${logicOptions}</select></label>
                <label class="ctb-field"><span>关键词</span><input class="ctb-input" id="ctb-worldbook-keys" placeholder="多个关键词用逗号分隔" value="${escapeHTML((Array.isArray(draft.key) ? draft.key : []).join(', '))}"></label>
                <label class="ctb-field"><span>次要关键词</span><input class="ctb-input" id="ctb-worldbook-keysecondary" placeholder="可选；多个关键词用逗号分隔" value="${escapeHTML((Array.isArray(draft.keysecondary) ? draft.keysecondary : []).join(', '))}"></label>
            </div>
            ${renderTextEditor('ctb-worldbook-content', draft.content || '', escapeHTML)}
            <div class="ctb-inline ctb-manager-fields">
                <label class="ctb-mini-field">优先级 <input class="ctb-input" id="ctb-worldbook-order" type="number" value="${escapeHTML(draft.order ?? 100)}"></label>
                <label class="ctb-mini-field">深度 <input class="ctb-input" id="ctb-worldbook-depth" type="number" min="0" value="${escapeHTML(draft.depth ?? 4)}"></label>
                <label class="ctb-mini-field">位置 <select class="ctb-input" id="ctb-worldbook-position">${positionOptions}</select></label>
            </div>
            <div class="ctb-inline ctb-manager-checks">
                <label class="ctb-check"><input id="ctb-worldbook-exclude-recursion" type="checkbox"${draft.excludeRecursion ? ' checked' : ''}> 不可递归</label>
                <label class="ctb-check"><input id="ctb-worldbook-prevent-recursion" type="checkbox"${draft.preventRecursion ? ' checked' : ''}> 阻止进一步递归</label>
                <button type="button" class="ctb-button ctb-recursion-quick" data-action="enable-worldbook-recursion-guards" title="同时勾选不可递归和阻止进一步递归">一键开启递归保护</button>
            </div>
            <div class="ctb-inline ctb-manager-actions">
                <button type="button" class="ctb-button" data-action="discard-worldbook-entry">放弃本条修改</button>
                <button type="button" class="ctb-button ctb-primary" data-action="apply-worldbook-entry">暂存条目</button>
            </div>
        </div>`;
    }

    function renderWorldbookCompareDraftFields() {
        const draft = worldbookCompareDraft?.raw;
        if (!draft) return '';
        const positionOptions = WORLDBOOK_POSITIONS.map((item) => `<option value="${item.value}"${Number(draft.position ?? 0) === item.value ? ' selected' : ''}>${item.label}</option>`).join('');
        const logicOptions = renderWorldbookLogicOptions(draft.selectiveLogic);
        return `<div class="ctb-worldbook-compare-editor">
            <div class="ctb-worldbook-compare-editor-grid">
                <label class="ctb-field"><span>名称</span><input class="ctb-input" id="ctb-worldbook-compare-comment" value="${escapeHTML(draft.comment || '')}"></label>
                <label class="ctb-field"><span>关键词逻辑</span><select class="ctb-input" id="ctb-worldbook-compare-selective-logic">${logicOptions}</select></label>
                <label class="ctb-field"><span>关键词</span><input class="ctb-input" id="ctb-worldbook-compare-keys" value="${escapeHTML((Array.isArray(draft.key) ? draft.key : []).join(', '))}"></label>
                <label class="ctb-field"><span>次要关键词</span><input class="ctb-input" id="ctb-worldbook-compare-keysecondary" value="${escapeHTML((Array.isArray(draft.keysecondary) ? draft.keysecondary : []).join(', '))}"></label>
            </div>
            ${renderTextEditor('ctb-worldbook-compare-content', draft.content || '', escapeHTML)}
            <div class="ctb-inline ctb-worldbook-compare-numbers">
                <label class="ctb-mini-field">优先级 <input class="ctb-input" id="ctb-worldbook-compare-order" type="number" value="${escapeHTML(draft.order ?? 100)}"></label>
                <label class="ctb-mini-field">深度 <input class="ctb-input" id="ctb-worldbook-compare-depth" type="number" min="0" value="${escapeHTML(draft.depth ?? 4)}"></label>
                <label class="ctb-mini-field">位置 <select class="ctb-input" id="ctb-worldbook-compare-position">${positionOptions}</select></label>
            </div>
            <div class="ctb-inline ctb-worldbook-compare-checks">
                <label class="ctb-check"><input id="ctb-worldbook-compare-enabled" type="checkbox"${draft.disable ? '' : ' checked'}> 启用</label>
                <label class="ctb-check"><input id="ctb-worldbook-compare-constant" type="checkbox"${draft.constant ? ' checked' : ''}> 常驻蓝灯</label>
                <label class="ctb-check"><input id="ctb-worldbook-compare-exclude-recursion" type="checkbox"${draft.excludeRecursion ? ' checked' : ''}> 不可递归</label>
                <label class="ctb-check"><input id="ctb-worldbook-compare-prevent-recursion" type="checkbox"${draft.preventRecursion ? ' checked' : ''}> 阻止进一步递归</label>
            </div>
            <div class="ctb-inline"><button type="button" class="ctb-button ctb-primary" data-action="save-worldbook-compare-edit">保存此侧</button><button type="button" class="ctb-button" data-action="cancel-worldbook-compare-edit">收起</button></div>
        </div>`;
    }

    function renderWorldbookAdvancedDifferences(raw, differences) {
        const chips = [];
        const add = (label, value) => {
            if (differences.includes(label)) chips.push(`<span class="is-different">${escapeHTML(label)}：${escapeHTML(value)}</span>`);
        };
        const onOffDefault = (value) => value === null || value === undefined ? '继承全局' : value ? '开启' : '关闭';
        const probabilityEnabled = Boolean(worldbookOriginalExtensionValue(raw, 'useProbability', 'useProbability', true));
        add('触发概率', probabilityEnabled ? `${Number(worldbookOriginalExtensionValue(raw, 'probability', 'probability', 100))}%` : '不启用概率');
        const role = Number(worldbookOriginalExtensionValue(raw, 'role', 'role', 0));
        add('消息角色', ['system', 'user', 'assistant'][role] || String(role));
        const scanDepth = worldbookOriginalExtensionValue(raw, 'scanDepth', 'scan_depth', null);
        add('扫描深度', scanDepth === null || scanDepth === undefined ? '继承全局' : String(scanDepth));
        add('匹配规则', `大小写 ${onOffDefault(worldbookOriginalExtensionValue(raw, 'caseSensitive', 'case_sensitive', null))} · 全词 ${onOffDefault(worldbookOriginalExtensionValue(raw, 'matchWholeWords', 'match_whole_words', null))} · 分组评分 ${onOffDefault(worldbookOriginalExtensionValue(raw, 'useGroupScoring', 'use_group_scoring', null))}`);
        add('分组设置', `分组 ${String(worldbookOriginalExtensionValue(raw, 'group', 'group', '')) || '无'} · 覆盖 ${worldbookOriginalExtensionValue(raw, 'groupOverride', 'group_override', false) ? '开' : '关'} · 权重 ${Number(worldbookOriginalExtensionValue(raw, 'groupWeight', 'group_weight', 100))}`);
        add('定时效果', `粘性 ${worldbookOriginalExtensionValue(raw, 'sticky', 'sticky', null) ?? 0} · 冷却 ${worldbookOriginalExtensionValue(raw, 'cooldown', 'cooldown', null) ?? 0} · 延迟 ${worldbookOriginalExtensionValue(raw, 'delay', 'delay', null) ?? 0}`);
        add('自动化 ID', String(worldbookOriginalExtensionValue(raw, 'automationId', 'automation_id', '')) || '无');
        add('向量化', worldbookOriginalExtensionValue(raw, 'vectorized', 'vectorized', false) ? '开启' : '关闭');
        add('命名出口', String(worldbookOriginalExtensionValue(raw, 'outletName', 'outlet_name', '')) || '无');
        if (differences.includes('匹配范围')) {
            const sourceLabels = [
                ['matchPersonaDescription', 'match_persona_description', '用户设定'],
                ['matchCharacterDescription', 'match_character_description', '角色描述'],
                ['matchCharacterPersonality', 'match_character_personality', '角色性格'],
                ['matchCharacterDepthPrompt', 'match_character_depth_prompt', '角色注释'],
                ['matchScenario', 'match_scenario', '场景'],
                ['matchCreatorNotes', 'match_creator_notes', '创作者注释'],
            ].filter(([key, extensionKey]) => Boolean(worldbookOriginalExtensionValue(raw, key, extensionKey, false))).map(([, , label]) => label);
            if (raw.characterFilter) sourceLabels.push('角色/标签过滤');
            chips.push(`<span class="is-different">匹配范围：${escapeHTML(sourceLabels.join('、') || '仅聊天内容')}</span>`);
        }
        const triggers = worldbookOriginalExtensionValue(raw, 'triggers', 'triggers', []);
        add('生成触发器', Array.isArray(triggers) && triggers.length ? triggers.map((item) => typeof item === 'string' ? item : JSON.stringify(item)).join('、') : '全部');
        add('预算设置', worldbookOriginalExtensionValue(raw, 'ignoreBudget', 'ignore_budget', false) ? '忽略预算' : '遵循预算');
        add('备注设置', raw.addMemo ? '使用条目名称作为备注' : '不使用备注');
        add('名称字段', String(raw.comment || raw.name || raw.title || '') || '空');
        differences.filter((label) => label.startsWith('扩展字段：')).forEach((label) => chips.push(`<span class="is-different">${escapeHTML(label)}</span>`));
        return chips.join('');
    }

    function renderWorldbookCompareSide(record, side, highlightedContent, differences) {
        const raw = record?.raw || {};
        const editing = worldbookCompareDraft?.side === side && String(worldbookCompareDraft?.uid) === String(record?.uid);
        const sideName = side === 'right' ? worldbookCompareTarget : worldbookBook;
        if (editing) return `<div class="ctb-preset-compare-side ctb-worldbook-compare-side is-editing"><small>${escapeHTML(sideName)} · 直接编辑</small>${renderWorldbookCompareDraftFields()}</div>`;
        const position = WORLDBOOK_POSITIONS.find((item) => item.value === worldbookPosition(raw))?.label || '角色定义后';
        const primary = Array.isArray(raw.key) && raw.key.length ? raw.key.join('、') : '无';
        const secondary = Array.isArray(raw.keysecondary) && raw.keysecondary.length ? raw.keysecondary.join('、') : '无';
        const status = raw.disable ? '关闭' : raw.constant ? '启用 · 常驻蓝灯' : '启用 · 关键词绿灯';
        const differenceClass = (name) => differences.includes(name) ? ' class="is-different"' : '';
        return `<div class="ctb-preset-compare-side ctb-worldbook-compare-side">
            <div class="ctb-preset-compare-side-head"><small>${escapeHTML(sideName)}</small><button type="button" class="ctb-button ctb-preset-compare-edit" data-action="edit-worldbook-compare-entry" data-worldbook-compare-side="${side}" data-worldbook-uid="${escapeHTML(record.uid)}">编辑并保存</button></div>
            <div class="ctb-worldbook-compare-meta"><span${differenceClass('状态')}>${escapeHTML(status)}</span><span${differenceClass('位置')}>${escapeHTML(position)}</span><span${differenceClass('深度')}>深度 ${worldbookDepth(raw)}</span><span${differenceClass('优先级')}>优先级 ${worldbookOrder(raw)}</span><span${differenceClass('关键词')}>主关键词：${escapeHTML(primary)}</span><span${differenceClass('关键词')}>次要关键词：${escapeHTML(secondary)}</span>${differences.includes('递归设置') ? `<span class="is-different">递归：不可递归 ${raw.excludeRecursion ? '开' : '关'} · 阻止进一步递归 ${raw.preventRecursion ? '开' : '关'} · 仅递归时检查 ${worldbookOriginalExtensionValue(raw, 'delayUntilRecursion', 'delay_until_recursion', false) ? '开' : '关'}</span>` : ''}${renderWorldbookAdvancedDifferences(raw, differences)}</div>
            <p>${highlightedContent || '（空内容）'}</p>
        </div>`;
    }

    function bookOptions(selected, exclude = '') {
        const { persona, family } = deps.getSettings().bindingBooks || {};
        const labels = new Map();
        for (const [name, label] of [[currentCharacterWorldBookName(), '角色'], [persona, '人设'], [family, '家人']]) {
            if (name && worldbookBooks.includes(name) && !labels.has(name)) labels.set(name, label);
        }
        const names = new Set([...labels.keys(), ...worldbookBooks]);
        names.delete(exclude);
        return Array.from(names, name => {
            const label = labels.has(name) ? `${labels.get(name)} · ${name}` : name;
            return `<option value="${escapeHTML(name)}"${name === selected ? ' selected' : ''}>${escapeHTML(label)}</option>`;
        }).join('');
    }

    function renderWorldbookCompare() {
        if (!worldbookCompareOpen) return '';
        const targetOptions = bookOptions(worldbookCompareTarget, worldbookBook);
        const rows = worldbookCompareLoading ? [] : worldbookCompareRows();
        const content = worldbookCompareLoading
            ? '<div class="ctb-world-empty"><span class="ctb-save-spinner"></span> 正在读取并比较世界书…</div>'
            : rows.length
                ? rows.slice(0, worldbookVisibleLimit).map((row) => {
                    const highlighted = renderTextDifference(row.left.raw?.content, row.right.raw?.content, escapeHTML);
                    return `<div class="ctb-preset-compare-row ctb-worldbook-compare-row">
                    <div class="ctb-preset-compare-title ctb-worldbook-compare-title">
                        <span>${escapeHTML(row.differences.join('、'))}</span>
                        <strong>${escapeHTML(row.name)}</strong>
                        <div class="ctb-worldbook-compare-overwrite">
                            <button type="button" class="ctb-button" data-action="overwrite-worldbook-compare-entry" data-worldbook-compare-direction="left-to-right" data-worldbook-left-uid="${escapeHTML(row.left.uid)}" data-worldbook-right-uid="${escapeHTML(row.right.uid)}">左侧覆盖右侧</button>
                            <button type="button" class="ctb-button" data-action="overwrite-worldbook-compare-entry" data-worldbook-compare-direction="right-to-left" data-worldbook-left-uid="${escapeHTML(row.left.uid)}" data-worldbook-right-uid="${escapeHTML(row.right.uid)}">右侧覆盖左侧</button>
                        </div>
                    </div>
                    ${renderWorldbookCompareSide(row.left, 'left', highlighted.left, row.differences)}${renderWorldbookCompareSide(row.right, 'right', highlighted.right, row.differences)}
                </div>`;
                }).join('')
                : '<div class="ctb-readonly-note">两本世界书没有名称相同但内容或设置不同的条目。</div>';
        return `<div class="ctb-worldbook-compare-panel">
            <div class="ctb-inline ctb-worldbook-compare-toolbar"><strong>双世界书对比</strong><span>左侧：${escapeHTML(worldbookBook)}</span><select class="ctb-input" id="ctb-worldbook-compare-target">${targetOptions || '<option value="">没有其他世界书</option>'}</select><button type="button" class="ctb-button" data-action="refresh-worldbook-compare"${worldbookCompareTarget && !worldbookCompareLoading ? '' : ' disabled'}>刷新对比</button></div>
            <div class="ctb-preset-compare-list ctb-worldbook-compare-list" data-ctb-scroll-key="worldbook-compare-list">${content}${rows.length > worldbookVisibleLimit ? `<button type="button" class="ctb-list-more" data-action="more-worldbook-entries">显示更多差异（共 ${rows.length} 条）</button>` : ''}</div>
        </div>`;
    }
    
    function renderWorldbookRows(records) {
        return records.map((record) => {
            const expanded = record.uid === String(worldbookEditingUid) && !!worldbookDraft;
            const raw = expanded ? worldbookDraft : (record.raw || {});
            const statusClass = raw.disable ? 'is-off' : raw.constant ? 'is-blue' : 'is-green';
            // 灯色与开关仍可独立编辑；关闭时界面统一置灰，但不丢失原灯色。
            const lightClass = raw.constant ? 'is-blue' : 'is-green';
            const selected = worldbookBatchMode && worldbookSelected.has(record.uid);
            const lightTitle = raw.disable
                ? (raw.constant ? '当前关闭（蓝灯设定），点击切换绿灯设定' : '当前关闭（绿灯设定），点击切换蓝灯设定')
                : raw.constant ? '当前蓝灯，点击切换绿灯' : '当前绿灯，点击切换蓝灯';
            const enabledTitle = raw.disable ? '条目已关闭，点击开启' : '条目已开启，点击关闭';
            return `<article class="ctb-worldbook-entry ${statusClass}${expanded ? ' is-expanded' : ''}${selected ? ' is-selected' : ''}" data-worldbook-row-uid="${escapeHTML(record.uid)}">
                <div class="ctb-worldbook-entry-head${worldbookBatchMode ? ' is-batch-mode' : ''}">
                    ${worldbookBatchMode ? `<input type="checkbox" data-worldbook-select-uid="${escapeHTML(record.uid)}"${selected ? ' checked' : ''} aria-label="选择条目 ${escapeHTML(worldbookRecordLabel(record))}">` : ''}
                    <div class="ctb-worldbook-status-controls" aria-label="条目状态">
                        <button type="button" class="ctb-worldbook-enabled-button${raw.disable ? ' is-off' : ' is-on'}" data-action="toggle-worldbook-enabled" data-worldbook-uid="${escapeHTML(record.uid)}" title="${escapeHTML(enabledTitle)}" aria-label="${escapeHTML(enabledTitle)}"><span class="ctb-worldbook-power-track" aria-hidden="true"></span></button>
                        <button type="button" class="ctb-worldbook-light-button ${lightClass}${raw.disable ? ' is-off' : ''}" data-action="cycle-worldbook-light" data-worldbook-uid="${escapeHTML(record.uid)}" title="${escapeHTML(lightTitle)}" aria-label="${escapeHTML(lightTitle)}"><span class="ctb-worldbook-light-dot" aria-hidden="true"></span></button>
                        <span class="ctb-worldbook-word-count" title="正文字符数">${worldbookWordCount(record)} 字</span>
                    </div>
                    <button type="button" class="ctb-worldbook-entry-toggle" data-action="toggle-worldbook-entry" data-worldbook-uid="${escapeHTML(record.uid)}" aria-expanded="${expanded ? 'true' : 'false'}">
                        <span class="ctb-worldbook-entry-main"><strong>${escapeHTML(worldbookRecordLabel(record))}</strong></span>
                        <span class="ctb-worldbook-chevron" aria-hidden="true"><svg viewBox="0 0 16 16" focusable="false"><path d="M3.5 6 8 10.5 12.5 6"></path></svg></span>
                    </button>
                </div>
                ${expanded ? renderWorldbookInlineEditor(record) : ''}
            </article>`;
        }).join('');
    }
    
    function renderWorldbookTab() {
        const bindingEditor = bindings.render();
        if (bindingEditor) return bindingEditor;
        const activeBooks = bindings.switches();
        const selected = activeBooks?.get(worldbookBook);
        const contextKey = currentWorldbookContextKey();
        if ((!worldbookLoadedOnce || worldbookLoadedContextKey !== contextKey)
            && !worldbookLoading
            && worldbookLoadScheduledContextKey !== contextKey) {
            const boundBook = currentCharacterWorldBookName();
            worldbookLoadScheduledContextKey = contextKey;
            host.setTimeout(() => {
                if (worldbookLoadScheduledContextKey !== contextKey) return;
                worldbookLoadScheduledContextKey = '';
                if (currentWorldbookContextKey() !== contextKey || worldbookLoading) return;
                loadWorldbookManager({ book: boundBook, contextKey });
            }, 0);
        }
        const query = worldbookSearch.trim().toLowerCase();
        const filtered = worldbookCompareOpen || worldbookLoading ? [] : currentWorldbookView().filter((record) => !query || worldbookRecordSearchText(record).includes(query));
        const visible = filtered.slice(0, worldbookVisibleLimit);
        const refreshButton = `<button type="button" class="ctb-button" data-action="refresh-worldbook"${worldbookLoading || worldbookSaving || worldbookCompareLoading ? ' disabled' : ''}>刷新</button>`;
        const compareButton = `<button type="button" class="ctb-button" data-action="toggle-worldbook-compare"${worldbookBook && worldbookBooks.length > 1 && !worldbookLoading ? '' : ' disabled'}>${worldbookCompareOpen ? '关闭对比' : '双书对比'}</button>`;
        const books = bookOptions(worldbookBook);
        const list = worldbookLoading
            ? '<div class="ctb-world-empty"><span class="ctb-save-spinner"></span> 正在读取世界书…</div>'
            : filtered.length
                ? `<div class="ctb-manager-list" data-ctb-scroll-key="worldbook-list">${renderWorldbookRows(visible)}${filtered.length > visible.length ? `<button type="button" class="ctb-list-more" data-action="more-worldbook-entries">再显示 ${Math.min(120, filtered.length - visible.length)} 条（共 ${filtered.length} 条）</button>` : ''}</div>`
                : '<div class="ctb-world-empty">没有符合条件的条目。</div>';
        const batchTools = worldbookBatchMode && !worldbookCompareOpen ? `<div class="ctb-worldbook-batch-panel">
                    <div class="ctb-worldbook-batch-head">
                        <span class="ctb-worldbook-selected-count" data-worldbook-selected-count>已选 ${worldbookSelected.size} 条</span>
                        <div class="ctb-worldbook-batch-actions">
                            <button type="button" class="ctb-button" data-action="select-all-worldbook-entries">全选</button>
                            <button type="button" class="ctb-button" data-action="clear-worldbook-selection"${worldbookSelected.size ? '' : ' disabled'}>清空</button>
                            <button type="button" class="ctb-button" data-action="copy-worldbook-entries" data-worldbook-needs-selection${worldbookSelected.size ? '' : ' disabled'}>复制</button>
                            <button type="button" class="ctb-button" data-action="new-worldbook-entry"${worldbookBook ? '' : ' disabled'}>新条目</button>
                            <button type="button" class="ctb-button ctb-danger" data-action="delete-worldbook-entries" data-worldbook-needs-selection${worldbookSelected.size ? '' : ' disabled'}>批量删除</button>
                            <button type="button" class="ctb-button ctb-primary-soft" data-action="enable-selected-worldbook-recursion-guards" data-worldbook-needs-selection${worldbookSelected.size ? '' : ' disabled'}>一键递归保护</button>
                        </div>
                    </div>
                    <div class="ctb-worldbook-copy-row">
                        <select class="ctb-input ctb-worldbook-copy-target" id="ctb-worldbook-copy-target" data-worldbook-needs-selection${worldbookSelected.size ? '' : ' disabled'}><option value="">复制到其他世界书…</option>${bookOptions(worldbookCopyTarget, worldbookBook)}</select>
                        <button type="button" class="ctb-button ctb-primary-soft" data-action="copy-worldbook-entries-to-book" data-worldbook-needs-selection${worldbookSelected.size && worldbookCopyTarget ? '' : ' disabled'}>复制到所选书</button>
                    </div>
                </div>` : '';
        return `<section class="ctb-section">
            <div class="ctb-wb-bar">
                <select class="ctb-input" id="ctb-worldbook-book" aria-label="当前世界书" ${worldbookLoading ? 'disabled' : ''}>${books || '<option value="">没有世界书</option>'}</select>
                ${worldbookCompareOpen ? compareButton : refreshButton}
                <button type="button" class="ctb-icon-button" data-action="toggle-extra" aria-label="更多操作" title="更多操作" aria-expanded="false" aria-controls="ctb-wb-tools">•••</button>
            </div>
            <div id="ctb-wb-tools" class="ctb-inline ctb-manager-toolbar" hidden>
                ${!worldbookCompareOpen && !worldbookBatchMode ? '<button type="button" class="ctb-button" data-action="toggle-worldbook-batch">批量编辑</button>' : ''}
                ${worldbookCompareOpen ? refreshButton : compareButton}
                <button type="button" class="ctb-button" data-action="create-worldbook">新建书</button>
                <button type="button" class="ctb-button" data-action="rename-worldbook"${worldbookBook ? '' : ' disabled'}>重命名</button>
                <button type="button" class="ctb-button ctb-danger" data-action="delete-worldbook"${worldbookBook ? '' : ' disabled'}>删除书</button>
                ${infoButton('worldbook-save')}
            </div>
            <div class="ctb-wb-bar">
                <div class="ctb-wb-search">
                    <input type="search" class="ctb-input" id="ctb-worldbook-search" placeholder="搜索名称、关键词或内容" aria-label="搜索条目" enterkeyhint="search" value="${escapeHTML(worldbookSearch)}">
                    <button type="button" data-action="filter-worldbook" aria-label="筛选" title="筛选"><svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2"><circle cx="8" cy="8" r="6"/><path d="M12.5 12.5 18 18"/></svg></button>
                </div>
                ${worldbookCompareOpen ? '' : `<button type="button" class="ctb-button ctb-primary-soft" data-action="simulate-worldbook-triggers" aria-pressed="${!!worldbookSimulation && !worldbookSimulation.last}"${worldbookBook && !worldbookLoading ? '' : ' disabled'}><i class="fa-solid fa-bolt" aria-hidden="true"></i> 模拟</button>
                <button type="button" class="ctb-button ctb-primary-soft" data-action="last-worldbook-triggers" aria-pressed="${!!worldbookSimulation?.last}">上轮触发</button>
                ${worldbookBatchMode ? '<button type="button" class="ctb-button ctb-primary" data-action="toggle-worldbook-batch">完成编辑</button>' : `<button type="button" class="ctb-button ctb-primary-soft" data-action="binding-open" aria-label="聊天绑定" title="当前聊天绑定 ${activeBooks?.size || 0} 本世界书">${activeBooks?.size ? '<span aria-hidden="true">●</span>' : '<i class="fa-solid fa-link" aria-hidden="true"></i>'} 聊天绑定</button>`}`}
            </div>
            ${selected && !worldbookCompareOpen && !worldbookLoading ? `<div class="ctb-binding-status">本聊天启用 ${worldbookEntries.filter(record => selected.has(record.uid)).length} 条 · 下方开关为全局设置</div>` : ''}
            ${worldbookCompareOpen ? renderWorldbookCompare() : `${renderWorldbookSimulation()}${batchTools}<div class="ctb-worldbook-entry-list">${list}</div>`}
            </section>
            <div class="ctb-inline ctb-manager-savebar" id="ctb-wb-save"${worldbookDraftDirty || worldbookPendingDocuments.size || compareDraftChanged() ? '' : ' hidden'}><span data-worldbook-save-status>有未保存的修改</span><button type="button" class="ctb-button ctb-save" data-action="save-worldbook"${worldbookSaving ? ' disabled' : ''}>${worldbookSaving ? '保存中…' : '现在保存'}</button></div>`;
    }

    function discardChanges() {
        worldbookPendingDocuments.clear();
        worldbookDraftDirty = false;
        worldbookDraft = null;
        worldbookEditingUid = '';
        worldbookDocument = null;
        worldbookEntries = [];
        worldbookSelected = new Set();
        worldbookLoadedOnce = false;
        worldbookSimulation = null;
        worldbookCompareOpen = false;
        worldbookCompareDraft = null;
        worldbookCompareDocument = null;
        worldbookCompareEntries = [];
    }

    async function beforePanelClose() {
        if (worldbookLoading || worldbookSaving || worldbookCompareLoading) {
            notify('世界书正在读取或保存，请完成后再关闭', 'info');
            return false;
        }
        if (worldbookDraftDirty || worldbookPendingDocuments.size || compareDraftChanged()) {
            const decision = await requestSaveBeforeClose('保存世界书并关闭', '世界书有未保存修改。你可以保存后关闭、直接放弃修改退出，或返回继续编辑。');
            if (decision === 'cancel' || decision === null) return false;
            if (decision === 'discard') return discardChanges;
            if (!(await savePendingWorldbooks())) return false;
        }
        return true;
    }

    function updateDraftField(target, change) {
        const match = /^ctb-worldbook-(compare-)?(.+)$/.exec(target.id);
        if (!match) return false;
        const [, compare, field] = match;
        const draft = compare ? worldbookCompareDraft?.raw : worldbookDraft;
        if (!draft) return false;
        const { value, checked } = target;
        if (change) {
            switch (field) {
                case 'position': draft.position = Number(value) || 0; break;
                case 'selective-logic': draft.selectiveLogic = Number(value) || 0; break;
                case 'exclude-recursion': draft.excludeRecursion = checked; break;
                case 'prevent-recursion': draft.preventRecursion = checked; break;
                case 'enabled': draft.disable = !checked; break;
                case 'constant': draft.constant = checked; break;
                default: return false;
            }
        } else {
            switch (field) {
                case 'comment': case 'content': draft[field] = value; break;
                case 'keys': case 'keysecondary':
                    draft[field === 'keys' ? 'key' : field] = value.split(/[,，\n]/).map(item => item.trim()).filter(Boolean);
                    break;
                case 'order': draft.order = Number(value) || 0; break;
                case 'depth': draft.depth = Math.max(0, Number(value) || 0); break;
                default: return false;
            }
        }
        if (!compare) markWorldbookDraftDirty();
        else if (!worldbookCompareDraft.touched) {
            worldbookCompareDraft.touched = true;
            syncSaveStatus();
        }
        return true;
    }

    function handleInput(target) {
        if (target.id !== 'ctb-worldbook-search') return updateDraftField(target, false);
        worldbookSearch = target.value;
        return true;
    }

    async function handleChange(target) {
        if (target.dataset?.bookSlot || target.dataset?.pickUid != null) return bindings.change(target);
        if (worldbookLoading || worldbookSaving || worldbookCompareLoading) return true;
        const id = target?.id;
        if (target?.dataset?.worldbookSelectUid !== undefined) {
            const uid = String(target.dataset.worldbookSelectUid);
            if (target.checked) worldbookSelected.add(uid);
            else worldbookSelected.delete(uid);
            syncWorldbookSelectionUI();
        } else if (id === 'ctb-worldbook-copy-target') {
            worldbookCopyTarget = String(target.value || '');
            syncWorldbookSelectionUI();
        } else if (id === 'ctb-worldbook-book') {
            await loadWorldbookManager({ book: target.value });
        } else if (id === 'ctb-worldbook-compare-target') {
            await loadWorldbookCompareTarget(target.value);
        } else return updateDraftField(target, true);
        return true;
    }

    async function handleAction(action, data = {}, button) {
        if (action.startsWith('binding-')) return bindings.act(action, data);
        if (worldbookLoading || worldbookSaving || worldbookCompareLoading) return true;
        switch (action) {
            case 'refresh-worldbook': await loadWorldbookManager({ force: true, book: worldbookBook }); return true;
            case 'create-worldbook': await createWorldbookBook(); return true;
            case 'rename-worldbook': await renameWorldbookBook(); return true;
            case 'delete-worldbook': await deleteWorldbookBook(); return true;
            case 'new-worldbook-entry': createWorldbookEntry(); return true;
            case 'toggle-worldbook-batch': toggleWorldbookBatchMode(); return true;
            case 'toggle-worldbook-compare': await toggleWorldbookCompare(); return true;
            case 'refresh-worldbook-compare': await loadWorldbookCompareTarget(worldbookCompareTarget); return true;
            case 'edit-worldbook-compare-entry': startWorldbookCompareEdit(data.worldbookCompareSide, data.worldbookUid); return true;
            case 'save-worldbook-compare-edit': await commitWorldbookCompareDraft(); return true;
            case 'cancel-worldbook-compare-edit': worldbookCompareDraft = null; renderPanel(); return true;
            case 'overwrite-worldbook-compare-entry': await overwriteWorldbookCompareEntry(data.worldbookCompareDirection, data.worldbookLeftUid, data.worldbookRightUid); return true;
            case 'last-worldbook-triggers':
                worldbookSimulation = worldbookSimulation?.last ? null : { book: worldbookBook, last: true };
                renderPanel();
                return true;
            case 'simulate-worldbook-triggers': await simulateWorldbookTriggers(); return true;
            case 'toggle-worldbook-simulation-entry': toggleWorldbookSimulationEntry(data.worldbookUid, button); return true;
            case 'filter-worldbook': worldbookVisibleLimit = 120; renderPanel(); return true;
            case 'more-worldbook-entries': worldbookVisibleLimit += 120; renderPanel(); return true;
            case 'toggle-worldbook-entry': toggleWorldbookEntry(data.worldbookUid); return true;
            case 'cycle-worldbook-light': toggleWorldbookFlag(data.worldbookUid, 'constant', button); return true;
            case 'toggle-worldbook-enabled': toggleWorldbookFlag(data.worldbookUid, 'disable', button); return true;
            case 'select-all-worldbook-entries': setWorldbookSelection('all'); return true;
            case 'clear-worldbook-selection': setWorldbookSelection('clear'); return true;
            case 'enable-worldbook-recursion-guards': enableCurrentWorldbookRecursionGuards(); return true;
            case 'enable-selected-worldbook-recursion-guards': enableSelectedWorldbookRecursionGuards(); return true;
            case 'apply-worldbook-entry': applyWorldbookDraft(); return true;
            case 'discard-worldbook-entry': discardWorldbookDraft(); return true;
            case 'save-worldbook': await savePendingWorldbooks(); return true;
            case 'copy-worldbook-entries': copySelectedWorldbookEntries(); return true;
            case 'copy-worldbook-entries-to-book': await copySelectedWorldbookEntriesToBook(); return true;
            case 'delete-worldbook-entries': await deleteSelectedWorldbookEntries(); return true;
            default: return false;
        }
    }

    return {
        onPanelClosed: bindings.reset,
        originalContent: () => {
            const { side = 'left', uid = worldbookEditingUid } = worldbookCompareDraft || {};
            return worldbookCompareRecord(side, uid)?.savedContent ?? '';
        },
        bindEvents: bindings.bindEvents,
        destroy: bindings.destroy,
        renderTab: renderWorldbookTab,
        handleInput,
        handleChange,
        handleAction,
        beforePanelClose,
        isWide: () => worldbookCompareOpen,
    };
}
