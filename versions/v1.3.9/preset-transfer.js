import { editorText, normalizeComparableText, renderTextDifference, renderTextEditor } from './compare-diff.js';

export function createPresetTransferModule(deps) {
    const { host, getContext, deepClone, notify, renderPanel, getRoot, escapeHTML, requestDialog, requestSaveBeforeClose } = deps;

    let presetTransferLoading = false;
    let presetTransferLoadRevision = 0;
    let presetTransferLoadedOnce = false;
    let presetTransferSource = '';
    let presetTransferTarget = '';
    let presetTransferModeValue = 'single';
    let presetTransferLoadModeValue = 'all';
    let presetTransferSourceEntries = [];
    let presetTransferTargetEntries = [];
    const presetTransferSelected = new Set();
    let presetTransferSearch = '';
    let presetTransferVisibleLimit = 120;
    let presetTransferError = '';
    let presetTransferAnchor = { kind: 'top', anchorId: '' };
    let presetTransferDraft = null;
    let presetCompareOpen = false;
    let presetTransferSaving = false;
    const presetTransferPendingDocuments = new Map();
    // 仅为暂存过正文的条目保留首次编辑前的字符串引用。
    const savedContents = new Map();
    // 来源预设必须等它的全部移动目标写入成功后才能落盘。
    const moveTargets = new Map();

    function getPresetTransferManager() {
        const context = getContext();
        const manager = context.getPresetManager?.('openai');
        if (!manager) throw new Error('没有找到 Chat Completion 预设管理器，请先切换到可用的聊天补全接口');
        return manager;
    }

    function presetTransferNames(manager) {
        if (typeof manager.getAllPresets === 'function') {
            const names = manager.getAllPresets();
            if (Array.isArray(names)) return [...new Set(names.map(String).filter(Boolean))];
        }
        const list = manager.getPresetList?.('openai') || {};
        if (Array.isArray(list.preset_names)) return list.preset_names.map(String).filter(Boolean);
        return Object.keys(list.preset_names || {});
    }

    async function loadPresetTransferDocument(manager, name) {
        let data;
        if (typeof manager.getCompletionPresetByName === 'function') data = await manager.getCompletionPresetByName(name);
        if (!data && typeof manager.getPresetList === 'function') {
            const list = manager.getPresetList('openai') || {};
            const names = list.preset_names || [];
            const index = Array.isArray(names) ? names.indexOf(name) : names[name];
            if (index !== undefined && index !== -1) data = list.presets?.[index];
        }
        if (!data) throw new Error(`无法读取预设“${name}”`);
        return deepClone(data);
    }

    /*
     * 预设条目模型
     *
     * SillyTavern 的 Chat Completion 预设有两个容易混淆的数组：
     *   prompts: 条目实体
     *   prompt_order: 多组发送顺序，其中 character_id=100001 才是主顺序。
     *
     * 插入和移动只操作主顺序；删除时清理其它组中已经失效的引用。
     */
    function presetTransferEntryMatchesLoadMode(entry) {
        return presetTransferLoadModeValue === 'all' || Boolean(entry?.inserted && entry?.enabled);
    }

    function presetEntryArrayInfo(document) {
        if (Array.isArray(document?.prompts)) return { key: 'prompts', entries: document.prompts };
        if (Array.isArray(document?.entries)) return { key: 'entries', entries: document.entries };
        throw new Error('所选预设没有可转移的提示词条目');
    }

    function presetRawIdentifier(raw, index = 0) {
        if (raw && typeof raw === 'object') {
            const value = raw.identifier ?? raw.id ?? raw.uid;
            if (value !== undefined && value !== null && String(value)) return String(value);
        }
        return `entry-${index}`;
    }

    function presetMainPromptOrder(document, create = false) {
        if (!Array.isArray(document?.prompt_order)) {
            if (!create) return null;
            document.prompt_order = [];
        }
        let group = document.prompt_order.find((item) => Number(item?.character_id) === 100001);
        if (!group && create) {
            group = { character_id: 100001, order: [] };
            document.prompt_order.unshift(group);
        }
        if (group && !Array.isArray(group.order)) group.order = [];
        return group || null;
    }

    function presetSetRawIdentifier(raw, id, key = 'prompts') {
        if (!raw || typeof raw !== 'object') return;
        if (key === 'prompts' || Object.prototype.hasOwnProperty.call(raw, 'identifier') || !('id' in raw && !('uid' in raw))) {
            raw.identifier = String(id);
            if (key !== 'prompts' && Object.prototype.hasOwnProperty.call(raw, 'id')) delete raw.id;
            return;
        }
        if (Object.prototype.hasOwnProperty.call(raw, 'id')) raw.id = String(id);
        else raw.uid = String(id);
    }

    function presetEntryDisplayContent(raw) {
        if (!raw || typeof raw !== 'object') return String(raw ?? '');
        const value = raw.content ?? raw.prompt ?? raw.text ?? '';
        return typeof value === 'string' ? value : JSON.stringify(value);
    }

    function presetEntryDisplayName(raw, index = 0) {
        if (!raw || typeof raw !== 'object') return `条目 ${index + 1}`;
        return String(raw.name || raw.comment || raw.title || raw.identifier || raw.id || `条目 ${index + 1}`);
    }

    function presetTransferRecords(document) {
        const { entries } = presetEntryArrayInfo(document);
        const byId = new Map();
        entries.forEach((raw, index) => {
            const value = raw && typeof raw === 'object' ? raw : { content: String(raw ?? '') };
            const id = presetRawIdentifier(value, index);
            // Duplicate identifiers address the first entry only.
            if (!byId.has(id)) byId.set(id, { raw: value, index });
        });
        const records = [];
        const seen = new Set();
        const main = presetMainPromptOrder(document, false);
        const append = (raw, index, id, orderItem, inserted) => {
            const safeId = String(id);
            const content = presetEntryDisplayContent(raw);
            records.push({
                id: safeId,
                raw,
                name: presetEntryDisplayName(raw, index),
                content,
                marker: Boolean(raw?.marker),
                enabled: orderItem ? orderItem.enabled !== false : raw?.enabled !== false,
                inserted: Boolean(inserted),
            });
        };
        if (main?.order?.length) {
            main.order.forEach((orderItem) => {
                const id = presetOrderIdentifier(orderItem);
                if (!id || seen.has(id)) return;
                const found = byId.get(id);
                if (!found) return;
                append(found.raw, found.index, id, orderItem, true);
                seen.add(id);
            });
        }
        // Entries not present in the main order remain editable, but are shown after
        // the effective order so they can be deliberately inserted at an anchor.
        entries.forEach((raw, index) => {
            const id = presetRawIdentifier(raw, index);
            if (seen.has(id)) return;
            append(raw, index, id, null, false);
            seen.add(id);
        });
        return records;
    }

    function uniquePresetIdentifier(raw, existing) {
        const original = presetRawIdentifier(raw, 0);
        let id = original || `ctb-prompt-${Date.now().toString(36)}`;
        if (!existing.has(id)) {
            existing.add(id);
            return id;
        }
        const base = id.replace(/-copy-\d+$/, '').replace(/-\d+$/, '') || 'ctb-prompt';
        let counter = 2;
        while (existing.has(`${base}-copy-${counter}`)) counter += 1;
        id = `${base}-copy-${counter}`;
        existing.add(id);
        return id;
    }

    function uniquePresetName(raw, existingNames) {
        const original = presetEntryDisplayName(raw, 0) || '未命名条目';
        if (!existingNames.has(original)) {
            existingNames.add(original);
            return original;
        }
        let counter = 2;
        let name = `${original}（副本）`;
        while (existingNames.has(name)) name = `${original}（副本 ${counter++}）`;
        existingNames.add(name);
        return name;
    }

    function presetOrderIdentifier(item) {
        return String(item?.identifier ?? item?.id ?? item?.uid ?? '');
    }

    function addPresetPromptOrders(document, items, anchor = { kind: 'top', anchorId: '' }) {
        const group = presetMainPromptOrder(document, true);
        if (!group) return;
        const ids = new Set(items.map((item) => String(item.identifier)));
        group.order = group.order.filter((item) => !ids.has(presetOrderIdentifier(item)));
        let index = anchor?.kind === 'after' && anchor.anchorId ? group.order.length : 0;
        if (anchor?.kind === 'after' && anchor.anchorId) {
            const anchorIndex = group.order.findIndex((entry) => presetOrderIdentifier(entry) === String(anchor.anchorId));
            if (anchorIndex >= 0) index = anchorIndex + 1;
        }
        group.order.splice(index, 0, ...items.map((item) => ({
            identifier: String(item.identifier),
            enabled: item.enabled !== false,
        })));
    }

    function removePresetPromptOrder(document, identifiers) {
        const set = new Set([...identifiers].map(String));
        if (!Array.isArray(document?.prompt_order)) return;
        for (const orderGroup of document.prompt_order) {
            if (Array.isArray(orderGroup?.order)) {
                orderGroup.order = orderGroup.order.filter((item) => !set.has(presetOrderIdentifier(item)));
            }
        }
    }

    function placementCandidates() {
        const single = presetTransferModeValue === 'single';
        const entries = single ? presetTransferSourceEntries : presetTransferTargetEntries;
        return entries.filter(entry => !entry.marker && presetTransferEntryMatchesLoadMode(entry)
            && !(single && presetTransferSelected.has(entry.id)));
    }

    function presetAnchorForOperation(candidates = placementCandidates()) {
        if (presetTransferAnchor.kind !== 'after') return presetTransferAnchor;
        const reference = candidates.find(entry => entry.id === presetTransferAnchor.anchorId) ?? candidates[0];
        return { kind: 'after', anchorId: reference?.id || '' };
    }

    function presetSelectedRecords() {
        return presetTransferSourceEntries.filter(entry => !entry.marker && presetTransferSelected.has(entry.id));
    }

    function verifyPresetOperation(document, ids) {
        const actual = new Set(presetEntryArrayInfo(document).entries.map(presetRawIdentifier));
        const ordered = new Set(presetMainPromptOrder(document)?.order.map(presetOrderIdentifier));
        for (const id of ids) {
            if (!actual.has(id) || !ordered.has(id)) throw new Error(`条目 ${id} 未正确加入预设或发送顺序`);
        }
    }

    async function savePresetTransferDocument(manager, name, document) {
        if (typeof manager.savePreset !== 'function') throw new Error('当前预设管理器不支持保存');
        const next = deepClone(document);
        const saved = await manager.savePreset(name, next, { skipUpdate: true });
        if (saved === false) throw new Error(`预设“${name}”未保存`);
        const list = manager.getPresetList?.('openai') || {};
        const names = list.preset_names || [];
        const index = Array.isArray(names) ? names.indexOf(name) : names[name];
        if (index !== undefined && index !== -1 && Array.isArray(list.presets)) {
            list.presets[index] = deepClone(next);
        }
        const verify = await loadPresetTransferDocument(manager, name);
        presetEntryArrayInfo(verify);
        return verify;
    }

    async function loadWorkingPresetDocument(manager, name) {
        if (presetTransferPendingDocuments.has(name)) return deepClone(presetTransferPendingDocuments.get(name));
        return loadPresetTransferDocument(manager, name);
    }

    function stagePresetDocument(name, document) {
        const presetName = String(name || '');
        if (!presetName || !document) return;
        // 调用方只传入已脱离酒馆原对象的工作副本。
        presetEntryArrayInfo(document);
        presetTransferPendingDocuments.set(presetName, document);
        if (presetName === presetTransferSource) {
            presetTransferSourceEntries = presetTransferRecords(document);
        }
        if (presetName === presetTransferTarget) {
            presetTransferTargetEntries = presetTransferRecords(document);
        }
    }

    function writeOrder(names) {
        const ordered = new Set();
        function visit(name) {
            if (ordered.has(name)) return;
            for (const target of moveTargets.get(name) || []) visit(target);
            ordered.add(name);
        }
        for (const name of names) visit(name);
        return ordered;
    }

    function clearPendingPreset(name) {
        presetTransferPendingDocuments.delete(name);
        savedContents.delete(name);
        moveTargets.delete(name);
        for (const targets of moveTargets.values()) targets.delete(name);
    }

    async function savePendingPresetDocuments() {
        if (presetTransferSaving) return false;
        if (!presetTransferPendingDocuments.size) return true;
        presetTransferSaving = true;
        presetTransferError = '';
        renderPanel();
        try {
            const manager = getPresetTransferManager();
            const batch = new Map(presetTransferPendingDocuments);
            for (const name of writeOrder(batch.keys())) {
                const document = batch.get(name);
                const verified = await savePresetTransferDocument(manager, name, document);
                if (presetTransferPendingDocuments.get(name) !== document) {
                    const originals = savedContents.get(name);
                    if (originals) for (const entry of presetTransferRecords(verified)) {
                        if (originals.has(entry.id)) originals.set(entry.id, entry.content);
                    }
                    continue;
                }
                clearPendingPreset(name);
                if (name === presetTransferSource) {
                    presetTransferSourceEntries = presetTransferRecords(verified);
                }
                if (name === presetTransferTarget) {
                    presetTransferTargetEntries = presetTransferRecords(verified);
                }
            }
            if (presetTransferPendingDocuments.size) {
                notify('本次修改已保存；期间新增的修改仍已暂存，请再次保存', 'info');
                return false;
            }
            notify('预设修改已全部保存', 'success');
            return true;
        } catch (error) {
            presetTransferError = error.message || String(error);
            notify(`保存预设修改失败：${error.message}`, 'error');
            return false;
        } finally {
            presetTransferSaving = false;
            renderPanel();
        }
    }

    async function refreshPresets() {
        if (presetTransferSaving || presetTransferLoading) return;
        const changed = [presetTransferSource, presetTransferTarget].filter(name => name &&
            (presetTransferPendingDocuments.has(name) || (presetTransferDraft?.presetName === name && draftChanged())));
        // 跨预设移动的新增和删除必须一起放弃，即使另一侧已切走。
        for (const name of changed) {
            for (const [source, targets] of moveTargets) {
                if (source !== name && !targets.has(name)) continue;
                if (!changed.includes(source)) changed.push(source);
                for (const target of targets) if (!changed.includes(target)) changed.push(target);
            }
        }
        if (changed.length && !await requestDialog({
            title: '刷新预设', message: `重新读取并放弃以下预设未保存的修改？\n${changed.join('、')}`,
            confirmLabel: '放弃并刷新', danger: true,
        })) return;
        return loadPresetTransfer({ discard: changed });
    }

    async function loadPresetTransfer({ force = false, discard = [] } = {}) {
        const refresh = discard.length > 0;
        if (presetTransferLoading && !force) return;
        const revision = ++presetTransferLoadRevision;
        presetTransferLoading = true;
        presetTransferError = '';
        if (!refresh) {
            presetTransferSourceEntries = [];
            presetTransferTargetEntries = [];
        }
        renderPanel();
        try {
            const manager = getPresetTransferManager();
            const names = presetTransferNames(manager);
            if (!names.length) throw new Error('没有读取到可用预设');
            if (refresh && [presetTransferSource, presetTransferTarget].some(name => name && !names.includes(name))) {
                throw new Error('预设列表已变化，保留未保存的修改');
            }
            presetTransferSource = names.includes(presetTransferSource) ? presetTransferSource : names[0];
            if (presetTransferModeValue === 'single') {
                presetTransferTarget = '';
            } else {
                presetTransferTarget = names.includes(presetTransferTarget) && presetTransferTarget !== presetTransferSource
                    ? presetTransferTarget
                    : (names.find((name) => name !== presetTransferSource) || '');
            }
            const load = refresh ? loadPresetTransferDocument : loadWorkingPresetDocument;
            const [source, target] = await Promise.all([
                load(manager, presetTransferSource),
                presetTransferTarget ? load(manager, presetTransferTarget) : null,
            ]);
            if (revision !== presetTransferLoadRevision) return;
            const sourceEntries = presetTransferRecords(source);
            const targetEntries = target ? presetTransferRecords(target) : [];
            for (const name of discard) clearPendingPreset(name);
            presetTransferSourceEntries = sourceEntries;
            presetTransferTargetEntries = targetEntries;
            resetPresetSelection();
            presetTransferDraft = null;
            presetTransferVisibleLimit = 120;
        } catch (error) {
            if (revision === presetTransferLoadRevision) presetTransferError = error.message || String(error);
        } finally {
            if (revision === presetTransferLoadRevision) {
                presetTransferLoading = false;
                presetTransferLoadedOnce = true;
                renderPanel();
            }
        }
    }

    async function choosePresetTransferSide(side, name) {
        if (!(await stageOpenPresetDraft())) return;
        const next = String(name || '');
        if (side === 'source') {
            const previousSource = presetTransferSource;
            presetTransferSource = next;
            if (presetTransferSource && presetTransferSource === presetTransferTarget) {
                presetTransferTarget = previousSource && previousSource !== presetTransferSource ? previousSource : '';
            }
        } else presetTransferTarget = next;
        if (presetTransferSource && presetTransferSource === presetTransferTarget) {
            presetTransferError = '来源和目标不能是同一个预设';
            return renderPanel();
        }
        return loadPresetTransfer({ force: true });
    }

    async function swapPresetTransferSides() {
        if (presetTransferModeValue !== 'dual' || !presetTransferTarget) return;
        if (!(await stageOpenPresetDraft())) return;
        const source = presetTransferSource;
        presetTransferSource = presetTransferTarget;
        presetTransferTarget = source;
        return loadPresetTransfer({ force: true });
    }

    async function setPresetTransferMode(mode) {
        if (!(await stageOpenPresetDraft())) return;
        const next = mode === 'dual' ? 'dual' : 'single';
        presetTransferModeValue = next;
        if (next === 'single') presetTransferTarget = '';
        await loadPresetTransfer({ force: true });
    }

    function clonePresetEntriesIntoDocument(targetDocument, targetInfo, selected, anchor, { renameCopies = false } = {}) {
        const records = presetTransferRecords(targetDocument);
        const existingIds = new Set(records.map((entry) => String(entry.id)));
        const existingNames = new Set(records.map((entry) => String(entry.name)));
        const clones = [];
        for (const entry of selected) {
            const raw = deepClone(entry.raw);
            const id = uniquePresetIdentifier(raw, existingIds);
            presetSetRawIdentifier(raw, id, targetInfo.key);
            if (renameCopies) raw.name = uniquePresetName(raw, existingNames);
            targetInfo.entries.push(raw);
            clones.push({ identifier: id, enabled: entry.enabled !== false });
        }
        addPresetPromptOrders(targetDocument, clones, anchor);
        return clones.map((item) => String(item.identifier));
    }

    function removePresetEntries(document, ids) {
        const { key, entries } = presetEntryArrayInfo(document);
        document[key] = entries.filter((raw, index) => !ids.has(presetRawIdentifier(raw, index)));
        if (entries.length - document[key].length !== ids.size) throw new Error('来源条目已变化，请刷新预设');
        removePresetPromptOrder(document, ids);
    }

    function resetPresetSelection() {
        presetTransferSelected.clear();
        presetTransferAnchor = { kind: 'top', anchorId: '' };
    }

    async function transferPresetEntries(mode) {
        if (presetTransferSaving || presetTransferLoading || !(await stageOpenPresetDraft())) return;
        const selected = presetSelectedRecords();
        if (!selected.length) return notify('请先勾选要处理的预设条目', 'warning');
        const single = presetTransferModeValue === 'single';
        const source = presetTransferSource;
        const target = single ? source : presetTransferTarget;
        if (!target || (!single && target === source)) return notify('请选择不同的目标预设', 'warning');
        const revision = presetTransferLoadRevision;
        const moving = mode === 'move';
        if (moving && !single && writeOrder([target]).has(source)) {
            return notify('请先保存已暂存的移动，再向原预设移回条目。', 'info');
        }
        const label = moving ? '移动' : '复制';
        const anchor = presetAnchorForOperation();
        if (anchor.kind === 'after' && !anchor.anchorId) return notify('没有可用的参照条目，请选择列表开头', 'warning');
        presetTransferLoading = true;
        try {
            const manager = getPresetTransferManager();
            const destination = await loadWorkingPresetDocument(manager, target);
            const original = moving && !single ? await loadWorkingPresetDocument(manager, source) : null;
            if (revision !== presetTransferLoadRevision) return;
            const ids = new Set(selected.map(entry => entry.id));
            if (moving && single) {
                const order = selected.map(entry => ({ identifier: entry.id, enabled: entry.enabled }));
                addPresetPromptOrders(destination, order, anchor);
                verifyPresetOperation(destination, ids);
            } else {
                const created = clonePresetEntriesIntoDocument(destination, presetEntryArrayInfo(destination), selected, anchor, { renameCopies: single });
                verifyPresetOperation(destination, created);
                if (original) removePresetEntries(original, ids);
            }
            stagePresetDocument(target, destination);
            if (original) {
                stagePresetDocument(source, original);
                if (!moveTargets.has(source)) moveTargets.set(source, new Set());
                moveTargets.get(source).add(target);
            }
            resetPresetSelection();
            notify(`已暂存${label} ${selected.length} 个条目`, 'success');
        } catch (error) {
            presetTransferError = error.message || String(error);
            notify(`预设条目${label}失败：${error.message}`, 'error');
        } finally {
            if (revision === presetTransferLoadRevision) {
                presetTransferLoading = false;
                renderPanel();
            }
        }
    }

    async function deletePresetEntries() {
        if (!(await stageOpenPresetDraft())) return;
        const selected = presetSelectedRecords();
        if (!selected.length) return;
        const confirmed = await requestDialog({
            title: '删除预设条目',
            message: `确定从预设“${presetTransferSource}”删除选中的 ${selected.length} 个条目吗？`,
            confirmLabel: '删除',
            danger: true,
        });
        if (!confirmed || presetTransferLoading || presetTransferSaving) return;
        const revision = presetTransferLoadRevision;
        presetTransferLoading = true;
        try {
            const document = await loadWorkingPresetDocument(getPresetTransferManager(), presetTransferSource);
            if (revision !== presetTransferLoadRevision) return;
            removePresetEntries(document, new Set(selected.map(entry => entry.id)));
            stagePresetDocument(presetTransferSource, document);
            resetPresetSelection();
            notify(`已暂存删除 ${selected.length} 个条目`, 'success');
        } catch (error) {
            presetTransferError = error.message || String(error);
            notify(`批量删除失败：${error.message}`, 'error');
        } finally {
            if (revision === presetTransferLoadRevision) {
                presetTransferLoading = false;
                renderPanel();
            }
        }
    }

    function startPresetEntryEdit(id, side = 'source', surface = 'list', row) {
        const normalizedSide = side === 'target' ? 'target' : 'source';
        const entries = normalizedSide === 'target' ? presetTransferTargetEntries : presetTransferSourceEntries;
        const presetName = normalizedSide === 'target' ? presetTransferTarget : presetTransferSource;
        const entry = entries.find((item) => String(item.id) === String(id));
        if (!entry || entry.marker) return notify('内置标记不能直接编辑', 'warning');
        presetTransferDraft = {
            id: String(entry.id),
            original: entry,
            raw: { ...entry.raw },
            enabled: entry.inserted && entry.enabled,
            side: normalizedSide,
            presetName,
            surface: surface === 'compare' ? 'compare' : 'list',
        };
        if (row) {
            row.insertAdjacentHTML('beforeend', `<div class="ctb-preset-entry-editor">${renderPresetDraftFields()}</div>`);
            setRowExpanded(row, true);
        } else renderPanel();
    }

    function setRowExpanded(row, expanded) {
        row.classList.toggle('is-expanded', expanded);
        row.querySelectorAll('[aria-expanded]').forEach(button => button.setAttribute('aria-expanded', String(expanded)));
        const name = row.querySelector('.ctb-preset-entry-title').textContent;
        row.querySelector('.ctb-preset-entry-chevron').setAttribute('aria-label', (expanded ? '收起 ' : '展开 ') + name);
        if (!expanded) row.querySelector('.ctb-preset-entry-editor')?.remove();
    }

    function presetFieldEqual(key, a, b) {
        return a === b || (key === 'content' && editorText(a) === editorText(b));
    }

    function draftChanged(draft = presetTransferDraft) {
        if (!draft) return false;
        const { original, raw, enabled } = draft;
        return enabled !== (original.inserted && original.enabled)
            || ['name', 'content', 'role'].some(key => !presetFieldEqual(key, raw[key], original.raw[key]));
    }

    async function stageOpenPresetDraft() {
        const draft = presetTransferDraft;
        if (!draftChanged(draft)) {
            presetTransferDraft = null;
            return true;
        }
        try {
            const { id, presetName, raw, original, enabled } = draft;
            const document = await loadWorkingPresetDocument(getPresetTransferManager(), presetName);
            if (draft !== presetTransferDraft) return false;
            const { entries } = presetEntryArrayInfo(document);
            const index = entries.findIndex((item, i) => presetRawIdentifier(item, i) === id);
            if (index < 0) throw new Error('原条目已不存在，请刷新预设');
            const next = { ...entries[index] };
            for (const field of ['name', 'content', 'role']) {
                if (presetFieldEqual(field, raw[field], original.raw[field])) continue;
                if (!presetFieldEqual(field, next[field], original.raw[field])) throw new Error('预设内容已在外部更改，请核对后再编辑');
                next[field] = raw[field];
            }
            entries[index] = next;
            if (enabled !== (original.inserted && original.enabled)) {
                const item = presetMainPromptOrder(document)?.order.find(item => presetOrderIdentifier(item) === id);
                if (item) item.enabled = enabled;
                else if (enabled) addPresetPromptOrders(document, [{ identifier: id, enabled }]);
            }
            if (!presetFieldEqual('content', raw.content, original.raw.content)) {
                if (!savedContents.has(presetName)) savedContents.set(presetName, new Map());
                const originals = savedContents.get(presetName);
                if (!originals.has(id)) originals.set(id, original.content);
            }
            stagePresetDocument(presetName, document);
            presetTransferDraft = null;
            presetTransferError = '';
            return true;
        } catch (error) {
            presetTransferError = error.message || String(error);
            notify(`暂存预设条目失败：${presetTransferError}`, 'error');
            renderPanel();
            return false;
        }
    }

    function saveStatusText(dirty) {
        if (dirty) return '当前条目尚未暂存';
        const count = presetTransferPendingDocuments.size;
        return count ? `已有 ${count} 个预设等待保存` : '当前预设已同步';
    }

    function updateDraftStatus() {
        const root = getRoot();
        const status = root?.querySelector('[data-preset-save-status]');
        if (!status) return;
        const dirty = draftChanged();
        status.parentElement.hidden = !dirty && !presetTransferPendingDocuments.size;
        const label = saveStatusText(dirty);
        if (status.textContent !== label) status.textContent = label;
        root.querySelector('[data-action="save-preset-changes"]').disabled = presetTransferSaving || presetTransferLoading || status.parentElement.hidden;
    }

    function updatePresetTransferSelectionUi() {
        const rootEl = getRoot();
        if (!rootEl) return;
        const count = presetTransferSelected.size;
        const actions = rootEl.querySelector('.ctb-preset-actions');
        if (actions) actions.hidden = !count;
        rootEl.querySelectorAll('[data-preset-selection-count]').forEach((node) => { node.textContent = String(count); });
        rootEl.querySelectorAll('[data-preset-bulk-action]').forEach((button) => {
            let disabled = count === 0;
            if (button.dataset.ctbNeedsTarget === 'true') disabled = disabled || !presetTransferTarget;
            button.disabled = disabled || presetTransferLoading || presetTransferSaving;
        });
        if (presetTransferModeValue === 'single' && presetTransferAnchor.kind === 'after') {
            const placement = rootEl.querySelector('.ctb-preset-placement');
            if (placement) placement.outerHTML = renderPresetPlacementControls();
        }
    }

    function presetCompareSummary(source, target, matches) {
        function byName(entries) {
            const map = new Map();
            const rank = e => e.inserted ? (e.enabled ? 2 : 1) : 0;
            for (const entry of entries) {
                const name = entry.name.trim();
                if (!entry.marker && name && (!map.has(name) || rank(entry) > rank(map.get(name)))) map.set(name, entry);
            }
            return map;
        }
        const left = byName(source);
        const right = byName(target);
        const rows = [];
        left.forEach((entry, name) => {
            // A comparison is meaningful only when both presets contain the
            // exact same entry name.  Unique source/target rows are omitted.
            const target = right.get(name);
            if (!target || !(presetTransferEntryMatchesLoadMode(entry) || presetTransferEntryMatchesLoadMode(target))) return;
            if (matches(entry) || matches(target)) {
                const differences = [];
                if (entry.content !== target.content && normalizeComparableText(entry.content) !== normalizeComparableText(target.content)) differences.push('正文');
                if (String(entry.raw?.role || 'system') !== String(target.raw?.role || 'system')) differences.push('角色');
                if (entry.enabled !== target.enabled || entry.inserted !== target.inserted) differences.push('启用状态');
                if (differences.length) rows.push({ differences, name, left: entry, right: target });
            }
        });
        return rows;
    }

    function renderPresetPlacementControls() {
        const needsReference = presetTransferAnchor.kind === 'after';
        const candidates = needsReference ? placementCandidates() : [];
        const { kind: requestedKind, anchorId: currentReference } = presetAnchorForOperation(candidates);
        const referenceOptions = needsReference && candidates.length
            ? candidates.map((entry) => `<option value="${escapeHTML(entry.id)}"${String(entry.id) === currentReference ? ' selected' : ''}>${escapeHTML(entry.name || '未命名条目')}</option>`).join('')
            : '<option value="">没有可用目标条目</option>';
        const placementScope = presetTransferModeValue === 'dual' ? '目标预设' : '当前预设';
        const placeButton = (kind, label) => `<button type="button" class="ctb-button ctb-placement-choice${requestedKind === kind ? ' is-active' : ''}" data-action="set-preset-anchor" data-preset-anchor-kind="${kind}">${label}</button>`;
        return `<div class="ctb-preset-placement" aria-label="条目放置位置"><div class="ctb-preset-placement-label"><strong>放到哪里</strong><span>复制或移动后写入${placementScope}</span></div><div class="ctb-preset-placement-main"><div class="ctb-placement-choices">${placeButton('top', '列表开头')}${placeButton('after', '所选条目后')}</div>${needsReference ? `<label class="ctb-placement-reference"><span>插入到哪条后面</span><select class="ctb-input" id="ctb-preset-transfer-anchor" aria-label="插入到哪条后面"${candidates.length ? '' : ' disabled'}>${referenceOptions}</select></label>` : ''}</div></div>`;
    }

    function renderPresetDraftFields(saveLabel = '暂存条目') {
        const draft = presetTransferDraft;
        if (!draft) return '';
        return `<label class="ctb-field"><span>名称</span><input class="ctb-input ctb-value" id="ctb-preset-draft-name" value="${escapeHTML(draft.raw?.name || draft.raw?.comment || '')}"></label>
            <label class="ctb-field"><span>角色</span><select class="ctb-input" id="ctb-preset-draft-role"><option value="system"${draft.raw?.role === 'system' ? ' selected' : ''}>system</option><option value="user"${draft.raw?.role === 'user' ? ' selected' : ''}>user</option><option value="assistant"${draft.raw?.role === 'assistant' ? ' selected' : ''}>assistant</option></select></label>
            ${renderTextEditor('ctb-preset-draft-content', presetEntryDisplayContent(draft.raw), escapeHTML)}
            <label class="ctb-check"><input type="checkbox" id="ctb-preset-draft-enabled"${draft.enabled !== false ? ' checked' : ''}>加入主发送顺序并启用</label>
            <div class="ctb-inline ctb-preset-draft-actions"><button type="button" class="ctb-button ctb-primary" data-action="save-preset-edit">${saveLabel}</button><button type="button" class="ctb-button" data-action="cancel-preset-edit">放弃本条修改</button></div>`;
    }

    function renderPresetTransferTab() {
        if (!presetTransferLoadedOnce && !presetTransferLoading) host.setTimeout(() => loadPresetTransfer(), 0);
        let names = [];
        try { names = presetTransferNames(getPresetTransferManager()); } catch (_) {}
        const mode = presetTransferModeValue;
        const loadMode = presetTransferLoadModeValue;
        const sourceOptions = names.map((name) => `<option value="${escapeHTML(name)}"${name === presetTransferSource ? ' selected' : ''}>${escapeHTML(name)}</option>`).join('');
        const targetOptions = names.filter((name) => name !== presetTransferSource).map((name) => `<option value="${escapeHTML(name)}"${name === presetTransferTarget ? ' selected' : ''}>${escapeHTML(name)}</option>`).join('');
        const query = presetTransferSearch.trim().toLowerCase();
        const comparing = mode === 'dual' && presetCompareOpen;
        const matches = entry => !query || `${entry.name}\n${entry.content}\n${entry.id}`.toLowerCase().includes(query);
        const filterEntries = entries => entries.filter(entry => presetTransferEntryMatchesLoadMode(entry) && matches(entry));
        const loadFilter = `<select class="ctb-input" id="ctb-preset-transfer-load" aria-label="预设条目加载范围"><option value="all"${loadMode === 'all' ? ' selected' : ''}>全部条目</option><option value="enabled"${loadMode === 'enabled' ? ' selected' : ''}>仅已启用</option></select>`;
        const renderRows = (rows, side, { selectable = false } = {}) => {
            if (!rows.length) return `<div class="ctb-world-empty">${loadMode === 'enabled' ? '没有已启用且符合条件的条目。' : '没有符合条件的条目。'}</div>`;
            const body = rows.slice(0, presetTransferVisibleLimit).map((entry) => {
                const id = String(entry.id);
                const checked = selectable && presetTransferSelected.has(id);
                const expanded = !entry.marker && presetTransferDraft?.surface !== 'compare' && presetTransferDraft?.side === side && String(presetTransferDraft?.id) === id;
                const checkbox = selectable ? `<input type="checkbox" data-preset-entry-id="${escapeHTML(id)}"${checked ? ' checked' : ''}${entry.marker ? ' disabled' : ''}>` : '';
                const toggleAttrs = entry.marker ? ' disabled' : ` data-action="toggle-preset-entry" data-preset-entry-id="${escapeHTML(id)}" data-preset-side="${side}" aria-expanded="${expanded ? 'true' : 'false'}"`;
                return `<article class="ctb-preset-entry${checked ? ' is-selected' : ''}${entry.marker ? ' is-locked' : ''}${expanded ? ' is-expanded' : ''}">
                    <div class="ctb-preset-entry-head${selectable ? ' is-selectable' : ''}">${checkbox}<button type="button" class="ctb-preset-entry-title"${toggleAttrs}>${escapeHTML(entry.name)}</button><span class="ctb-preset-entry-status${entry.inserted && entry.enabled ? ' is-enabled' : ''}">${entry.inserted ? (entry.enabled ? '启用' : '停用') : '未加入主顺序'}</span><button type="button" class="ctb-preset-entry-chevron"${toggleAttrs} aria-label="${expanded ? '收起' : '展开'} ${escapeHTML(entry.name)}"><svg viewBox="0 0 16 16" focusable="false"><path d="M3.5 6 8 10.5 12.5 6"></path></svg></button></div>
                    ${expanded ? `<div class="ctb-preset-entry-editor">${renderPresetDraftFields()}</div>` : ''}
                </article>`;
            }).join('');
            const more = rows.length > presetTransferVisibleLimit ? `<button type="button" class="ctb-list-more" data-action="more-preset-transfer-entries">再显示 ${Math.min(120, rows.length - presetTransferVisibleLimit)} 条（共 ${rows.length} 条）</button>` : '';
            return `${body}${more}`;
        };
        const draft = presetTransferDraft;
        const compareRows = comparing ? presetCompareSummary(presetTransferSourceEntries, presetTransferTargetEntries, matches) : [];
        const renderCompareSide = (entry, side, highlightedContent, row) => {
            const label = side === 'target' ? '目标' : '来源';
            const editing = !!draft && draft.surface === 'compare' && draft.side === side && String(draft.id) === String(entry?.id);
            if (editing) return `<div class="ctb-preset-compare-side is-editing"><small>${label} · 直接编辑</small><div class="ctb-preset-compare-editor">${renderPresetDraftFields('暂存此侧')}</div></div>`;
            const roleDifferent = row.differences.includes('角色');
            const enabledDifferent = row.differences.includes('启用状态');
            return `<div class="ctb-preset-compare-side"><div class="ctb-preset-compare-side-head"><small>${label}</small><button type="button" class="ctb-button ctb-preset-compare-edit" data-action="edit-preset-entry" data-preset-entry-id="${escapeHTML(entry.id)}" data-preset-side="${side}" data-preset-surface="compare">编辑并暂存</button></div><div class="ctb-preset-compare-meta"><span${roleDifferent ? ' class="is-different"' : ''}>角色：${escapeHTML(entry.raw?.role || 'system')}</span><span${enabledDifferent ? ' class="is-different"' : ''}>${entry.inserted ? (entry.enabled ? '启用' : '停用') : '未加入主顺序'}</span></div><p>${highlightedContent || '（空内容）'}</p></div>`;
        };
        const compare = comparing ? `<div class="ctb-preset-compare-list" data-ctb-scroll-key="preset-compare-list">${compareRows.length ? compareRows.slice(0, presetTransferVisibleLimit).map((row) => {
            const highlighted = renderTextDifference(row.left.content, row.right.content, escapeHTML);
            return `<div class="ctb-preset-compare-row"><div class="ctb-preset-compare-title"><span>${escapeHTML(row.differences.join('、'))}</span><strong>${escapeHTML(row.name)}</strong></div>${renderCompareSide(row.left, 'source', highlighted.left, row)}${renderCompareSide(row.right, 'target', highlighted.right, row)}</div>`;
        }).join('') : '<div class="ctb-readonly-note">两个预设没有名称相同但正文、角色或启用状态不同的条目。</div>'}${compareRows.length > presetTransferVisibleLimit ? '<button type="button" class="ctb-list-more" data-action="more-preset-transfer-entries">显示更多差异</button>' : ''}</div>` : '';
        const canTransfer = presetTransferSelected.size && !presetTransferLoading && !presetTransferSaving;
        const transferControls = mode === 'dual'
            ? `<button type="button" class="ctb-button ctb-primary" data-preset-bulk-action="copy" data-ctb-needs-target="true" data-action="copy-preset-entries"${canTransfer && presetTransferTarget ? '' : ' disabled'}>复制到目标</button><button type="button" class="ctb-button" data-preset-bulk-action="move" data-ctb-needs-target="true" data-action="move-preset-entries"${canTransfer && presetTransferTarget ? '' : ' disabled'}>移动到目标</button>`
            : `<button type="button" class="ctb-button ctb-primary" data-preset-bulk-action="copy" data-action="copy-preset-entries"${canTransfer ? '' : ' disabled'}>复制到所选位置</button><button type="button" class="ctb-button" data-preset-bulk-action="move" data-action="move-preset-entries"${canTransfer ? '' : ' disabled'}>移动到所选位置</button>`;
        const renderColumn = (side, label, options, entries) => {
            const rows = comparing ? [] : filterEntries(entries);
            const count = loadMode === 'enabled' ? `${rows.length} / ${entries.length} 条` : `${rows.length} 条`;
            const header = `<div class="ctb-section-title">${label}${comparing ? '' : ` <span>${count}</span>`}</div>
                <select class="ctb-input" id="ctb-preset-transfer-${side}">${options || '<option value="">没有可用预设</option>'}</select>`;
            if (comparing) return `<div>${header}</div>`;
            const list = presetTransferLoading ? '<div class="ctb-world-empty">读取中…</div>' : renderRows(rows, side, { selectable: side === 'source' });
            return `<div>${header}<div class="ctb-preset-entry-list" data-ctb-scroll-key="preset-${side}-list">${list}</div></div>`;
        };
        const columns = `<section class="ctb-section ctb-preset-transfer-grid${mode === 'single' ? ' is-single' : ''}">
            ${renderColumn('source', mode === 'single' ? '当前预设' : '来源预设', sourceOptions, presetTransferSourceEntries)}
            ${mode === 'dual' ? renderColumn('target', '目标预设', targetOptions, presetTransferTargetEntries) : ''}
        </section>`;
        const presetActions = comparing ? '' : `<section class="ctb-section ctb-preset-actions"${presetTransferSelected.size ? '' : ' hidden'}><div class="ctb-inline ctb-manager-toolbar"><span>已选 <span data-preset-selection-count>${presetTransferSelected.size}</span> 条</span>${transferControls}<button type="button" class="ctb-button ctb-danger" data-preset-bulk-action="delete" data-action="delete-preset-entries"${canTransfer ? '' : ' disabled'}>批量删除</button></div>${renderPresetPlacementControls()}</section>`;
        const dirty = draftChanged();
        const hasPending = presetTransferPendingDocuments.size > 0 || dirty;
        const saveStatus = saveStatusText(dirty);
        const saveBar = `<div class="ctb-inline ctb-manager-savebar"${hasPending ? '' : ' hidden'}><span data-preset-save-status>${saveStatus}</span><button type="button" class="ctb-button ctb-save" data-action="save-preset-changes"${hasPending && !presetTransferSaving && !presetTransferLoading ? '' : ' disabled'}>${presetTransferSaving ? '保存中…' : '现在保存'}</button></div>`;
        return `<section class="ctb-section">
            <div class="ctb-inline ctb-preset-modes">
                <button type="button" class="ctb-button${mode === 'single' ? ' ctb-primary' : ''}" data-action="set-preset-transfer-mode" data-mode="single">单预设编辑</button>
                <button type="button" class="ctb-button${mode === 'dual' ? ' ctb-primary' : ''}" data-action="set-preset-transfer-mode" data-mode="dual">双预设对比/转移</button>
                <button type="button" class="ctb-button" data-action="refresh-preset-transfer"${presetTransferSaving || presetTransferLoading ? ' disabled' : ''}>刷新</button>
            </div>
            <div class="ctb-inline ctb-preset-filter">
                <input class="ctb-input" id="ctb-preset-transfer-search" placeholder="搜索条目" enterkeyhint="search" value="${escapeHTML(presetTransferSearch)}">
                <button type="button" class="ctb-button" data-action="filter-preset-transfer">筛选</button>
                ${loadFilter}
            </div>
            ${mode === 'dual' ? `<div class="ctb-inline ctb-preset-pair">
                <button type="button" class="ctb-button" data-action="swap-preset-sides">交换左右</button>
                <button type="button" class="ctb-button ctb-primary-soft" data-action="toggle-preset-compare">${comparing ? `关闭差异（${compareRows.length}）` : '比较差异'}</button>
            </div>` : ''}
            ${presetTransferError ? `<div class="ctb-readonly-note ctb-world-error">${escapeHTML(presetTransferError)}</div>` : ''}
        </section>
            ${columns}${compare}${presetActions}${saveBar}`;
    }

    function discardPresetChanges() {
        presetTransferLoadRevision += 1;
        presetTransferLoading = false;
        presetTransferPendingDocuments.clear();
        savedContents.clear();
        moveTargets.clear();
        presetTransferDraft = null;
        presetTransferSourceEntries = [];
        presetTransferTargetEntries = [];
        resetPresetSelection();
        presetTransferLoadedOnce = false;
    }

    async function beforePanelClose() {
        if (presetTransferSaving || presetTransferLoading) {
            notify('预设正在处理，请完成后再关闭', 'info');
            return false;
        }
        if (!(await stageOpenPresetDraft())) return false;
        if (!presetTransferPendingDocuments.size) return true;
        const decision = await requestSaveBeforeClose('保存预设并关闭', `有 ${presetTransferPendingDocuments.size} 个预设包含未保存修改。你可以统一保存后关闭、放弃修改退出，或返回继续编辑。`);
        if (decision === 'cancel' || decision === null) return false;
        if (decision === 'discard') return discardPresetChanges;
        return savePendingPresetDocuments();
    }

    function handleInput(target) {
        const id = target?.id;
        if (id === 'ctb-preset-draft-name' && presetTransferDraft) presetTransferDraft.raw.name = target.value;
        else if (id === 'ctb-preset-transfer-search') {
            presetTransferSearch = target.value;
            return true;
        }
        else if (id === 'ctb-preset-draft-content' && presetTransferDraft) presetTransferDraft.raw.content = target.value;
        else return false;
        updateDraftStatus();
        return true;
    }

    async function handleChange(target) {
        const id = target?.id;
        if (target?.dataset?.presetEntryId !== undefined) {
            const idValue = String(target.dataset.presetEntryId);
            if (target.checked) presetTransferSelected.add(idValue);
            else presetTransferSelected.delete(idValue);
            target.closest?.('.ctb-preset-entry')?.classList.toggle('is-selected', target.checked);
            updatePresetTransferSelectionUi();
        } else if (id === 'ctb-preset-transfer-source') {
            await choosePresetTransferSide('source', target.value);
        } else if (id === 'ctb-preset-transfer-target') {
            await choosePresetTransferSide('target', target.value);
        } else if (id === 'ctb-preset-transfer-anchor') {
            presetTransferAnchor.anchorId = String(target.value || '');
        } else if (id === 'ctb-preset-transfer-load') {
            if (!(await stageOpenPresetDraft())) return true;
            presetTransferLoadModeValue = target.value === 'enabled' ? 'enabled' : 'all';
            resetPresetSelection();
            presetTransferVisibleLimit = 120;
            renderPanel();
        } else if (id === 'ctb-preset-draft-role' && presetTransferDraft) {
            presetTransferDraft.raw.role = target.value;
            updateDraftStatus();
        } else if (id === 'ctb-preset-draft-enabled' && presetTransferDraft) {
            presetTransferDraft.enabled = target.checked;
            updateDraftStatus();
        } else return false;
        return true;
    }

    async function handleAction(action, data = {}, button) {
        switch (action) {
            case 'refresh-preset-transfer': await refreshPresets(); return true;
            case 'filter-preset-transfer': presetTransferVisibleLimit = 120; renderPanel(); return true;
            case 'more-preset-transfer-entries': presetTransferVisibleLimit += 120; renderPanel(); return true;
            case 'set-preset-transfer-mode': await setPresetTransferMode(data.mode); return true;
            case 'swap-preset-sides': await swapPresetTransferSides(); return true;
            case 'toggle-preset-compare': if (!(await stageOpenPresetDraft())) return true; presetCompareOpen = !presetCompareOpen; renderPanel(); return true;
            case 'set-preset-anchor':
                presetTransferAnchor.kind = data.presetAnchorKind === 'after' ? 'after' : 'top';
                if (button) button.closest('.ctb-preset-placement').outerHTML = renderPresetPlacementControls();
                else renderPanel();
                return true;
            case 'toggle-preset-entry': {
                const id = String(data.presetEntryId || '');
                const side = data.presetSide === 'target' ? 'target' : 'source';
                const previous = presetTransferDraft;
                const same = previous?.surface === 'list' && previous.side === side && previous.id === id;
                const row = draftChanged() ? null : button?.closest('.ctb-preset-entry');
                if (!await stageOpenPresetDraft()) return true;
                const expanded = row && getRoot().querySelector('.ctb-preset-entry.is-expanded');
                if (expanded) setRowExpanded(expanded, false);
                if (!same) startPresetEntryEdit(id, side, 'list', row);
                else if (!row) renderPanel();
                return true;
            }
            case 'edit-preset-entry': if (await stageOpenPresetDraft()) startPresetEntryEdit(data.presetEntryId, data.presetSide, data.presetSurface); return true;
            case 'save-preset-edit':
                if (await stageOpenPresetDraft()) renderPanel();
                return true;
            case 'cancel-preset-edit': presetTransferDraft = null; renderPanel(); return true;
            case 'save-preset-changes':
                if (presetTransferSaving || presetTransferLoading) return true;
                if (await stageOpenPresetDraft()) await savePendingPresetDocuments();
                return true;
            case 'copy-preset-entries': await transferPresetEntries('copy'); return true;
            case 'move-preset-entries': await transferPresetEntries('move'); return true;
            case 'delete-preset-entries': await deletePresetEntries(); return true;
            default: return false;
        }
    }

    return {
        originalContent: () => {
            const draft = presetTransferDraft;
            return draft ? savedContents.get(draft.presetName)?.get(draft.id) ?? draft.original.content : '';
        },
        renderTab: renderPresetTransferTab,
        handleInput,
        handleChange,
        handleAction,
        beforePanelClose,
    };
}
