import { messageTagName, pairedTags, searchRanges, readingText, removeTagBlocks } from './message-tags.js';

export function messageTextField(message) {
    return message?.mes == null && typeof message?.message === 'string' ? 'message' : 'mes';
}

// 只接受非负整数及其十进制字符串，空值不能被当作第 0 条。
export function activeSwipeIndex(message) {
    const value = message.swipe_id;
    const index = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
    return Number.isSafeInteger(index) && index >= 0 ? index : -1;
}

export function createSearchExportModule(deps) {
    const {
        host, doc, prefix, maxResults, getSettings, saveSettings, getContext, getChat,
        messageId, messageName, messageText, setMessageText, isUserMessage,
        currentChatName, chatKey, collapseExtraBlankLines,
        escapeHTML, escapeXml, escapeRegex, escapeCss, saveChat,
        verifySavedEntries, refreshVisibleMessage, emitMessageEdited,
        emitMessageUpdated, download, notify, renderPanel, closePanel,
        getRoot, requestDialog, currentUserIdentity, refreshVisibleIdentity,
    } = deps;
    const PREFIX = prefix;
    const MAX_RESULTS = maxResults;

    let results = [];
    let currentResultIndex = -1;
    let lastSearchKey = '';
    let lastUndo = null;
    const dirtyChanges = new Map();
    const resultBatchSize = 100;
    let resultLimit = resultBatchSize;
    let searchSaveState = { saving: false, phase: '', startedAt: 0 };
    let searchSaveTimer = null;
    let userIdentityLoading = false;
    const defaultKeep = 2;
    const ui = {
        query: '', replacement: '', scope: 'mes', searchTag: '', tagEnabled: false, regex: false, floor: '',
        cleanupPreset: '', cleanupTags: [], cleanupInput: '', cleanupOptions: null,
        cleanupKeep: defaultKeep, cleanupSwipes: false,
        bookmarkEditing: false, bookmarkName: '', exportFilename: '',
        exportStart: '', exportEnd: '', exportTags: '', exportIncludeUser: false,
        exportShowName: true, exportShowFloor: false, exportClean: true,
        exportTagPickerOpen: false, exportTagOptions: [],
    };

    function chatRow(raw, rawIndex) {
        return {
            raw,
            rawIndex,
            id: messageId(raw, rawIndex),
            name: messageName(raw),
            text: messageText(raw),
            isUser: isUserMessage(raw),
        };
    }

    function* iterateRows(skipLast = 0) {
        const chat = getChat();
        const end = chat.length - skipLast;
        for (let rawIndex = 0; rawIndex < end; rawIndex += 1) {
            yield chatRow(chat[rawIndex], rawIndex);
        }
    }

    function maxFloor() {
        const chat = getChat();
        let max = 0;
        for (let rawIndex = 0; rawIndex < chat.length; rawIndex += 1) {
            max = Math.max(max, Number(messageId(chat[rawIndex], rawIndex)) || rawIndex);
        }
        return max;
    }

    function fieldValue(row, field) {
        const staged = dirtyChanges.get(dirtyKey(row.rawIndex, field));
        if (staged?.message === row.raw && replyMatches(staged, row.raw)) return staged.after;
        return field === 'mes' ? row.text : row.raw.swipes[field];
    }

    // mes 和当前 swipe 是同一份正文；数字字段只表示未选中的回复。
    function* textFields(row, includeSwipes = true) {
        yield 'mes';
        if (!includeSwipes) return;
        const { swipes } = row.raw;
        const selected = activeSwipeIndex(row.raw);
        if (Array.isArray(swipes)) {
            for (let i = 0; i < swipes.length; i++) {
                if (i !== selected && typeof swipes[i] === 'string') yield i;
            }
        }
    }

    function jsonInput(value) {
        const escapes = { n: '\n', r: '\r', t: '\t', '\\': '\\', '"': '"' };
        return value.replace(/\\([nrt\\"])/g, (_, key) => escapes[key]);
    }

    function* searchFields(row) {
        const json = ui.scope === 'json';
        for (const field of textFields(row, json)) yield { field, value: fieldValue(row, field) };
        if (!json) return;
        // 只读部分不能与正文拼接后再替换。
        const metadata = { ...row.raw };
        delete metadata[messageTextField(row.raw)];
        delete metadata.swipes;
        yield { field: null, value: JSON.stringify(metadata) };
    }

    function compileRegex(input) {
        const raw = String(input ?? '').trim();
        if (!raw) throw new Error('请输入要查找的内容');
        const slashForm = raw.match(/^\/([\s\S]*)\/([a-z]*)$/i);
        let source = raw;
        let flags = 'gi';
        if (slashForm) {
            source = slashForm[1];
            flags = slashForm[2] || 'g';
        }
        if (!flags.includes('g')) flags += 'g';
        try { return new RegExp(source, flags); }
        catch (error) { throw new Error(`正则语法错误：${error.message}`); }
    }

    function storeCleanupPresets(presets, selected) {
        const settings = getSettings();
        const previous = settings.cleanupPresets;
        settings.cleanupPresets = presets;
        if (!saveSettings()) {
            settings.cleanupPresets = previous;
            return;
        }
        ui.cleanupPreset = selected;
        renderPanel();
        notify(selected ? '已保存清理方案' : '已删除清理方案', 'success');
    }

    async function saveCleanupPreset() {
        if (!validCleanupRange() || !prepareCleanupTags()) return;
        const selected = ui.cleanupPreset;
        const result = await requestDialog({
            kind: 'prompt', title: '保存清理方案', value: selected, confirmLabel: '保存',
            label: selected ? '名称不变则更新，换名另存' : '名称',
        });
        if (result == null) return;
        const name = result.trim();
        if (!name) return notify('请填写名称', 'warning');
        const presets = getSettings().cleanupPresets.slice();
        const index = presets.findIndex(item => item.name === name);
        if (index >= 0 && name !== selected) return notify('该名称已存在，请换个名称或先选中它再更新', 'warning');
        presets[index < 0 ? presets.length : index] = { name, tags: ui.cleanupTags, keep: ui.cleanupKeep, swipes: ui.cleanupSwipes };
        storeCleanupPresets(presets, name);
    }

    async function deleteCleanupPreset() {
        const name = ui.cleanupPreset;
        if (!name || !await requestDialog({
            title: '删除清理方案', message: `确定删除“${name}”吗？聊天内容不受影响。`,
            confirmLabel: '删除', danger: true,
        })) return;
        storeCleanupPresets(getSettings().cleanupPresets.filter(item => item.name !== name), '');
    }

    function previewFor(text, start, length) {
        const source = String(text ?? '');
        const left = Math.max(0, start - 22);
        const right = Math.min(source.length, start + Math.max(length, 1) + 58);
        const compact = value => ui.scope === 'json' ? value.replace(/\r/g, '\\r').replace(/\n/g, '\\n').replace(/\t/g, '\\t') : value.replace(/\s+/g, ' ');
        return {
            before: compact(`${left ? '…' : ''}${source.slice(left, start)}`),
            match: compact(source.slice(start, start + length)),
            after: compact(`${source.slice(start + length, right)}${right < source.length ? '…' : ''}`),
        };
    }

    function searchTagName() {
        if (ui.scope !== 'mes' || !ui.tagEnabled) return '';
        const value = ui.searchTag.trim();
        if (!value) throw new Error('已勾选限定标签，请填写标签名或取消勾选');
        const tag = messageTagName(value);
        if (!tag) throw new Error('请填写一个标签名，例如 content');
        return tag.toLowerCase();
    }

    function rewriteRanges(text, tag, transform) {
        if (!tag) return transform(text);
        let result = '', cursor = 0;
        for (const [start, end] of searchRanges(text, tag)) {
            result += text.slice(cursor, start) + transform(text.slice(start, end));
            cursor = end;
        }
        return result + text.slice(cursor);
    }

    function searchPattern() {
        if (ui.regex) return compileRegex(ui.query);
        const query = ui.scope === 'json' ? jsonInput(ui.query) : ui.query;
        return new RegExp(escapeRegex(query), 'gi');
    }

    function searchKey() {
        return JSON.stringify([chatKey(), ui.scope, ui.query, ui.regex, ui.scope === 'mes' && ui.tagEnabled ? ui.searchTag.trim() : null]);
    }

    function resetResults() {
        lastSearchKey = '';
        resultLimit = resultBatchSize;
        results = [];
        currentResultIndex = -1;
    }

    function executeSearch({ preserveIndex = false, silent = false, replaced = null } = {}) {
        if (ui.scope === 'cleanup') {
            ui.cleanupOptions = null;
            return renderPanel();
        }
        const query = String(ui.query || '');
        const previousIndex = currentResultIndex;
        if (!preserveIndex && !replaced) resultLimit = resultBatchSize;
        if (!query.trim()) {
            resetResults();
            renderPanel();
            if (!silent) notify('请输入要查找的内容', 'warning');
            return;
        }

        try {
            const found = [];
            const regex = searchPattern();
            const metaPattern = ui.scope === 'json' && !ui.regex ? new RegExp(escapeRegex(ui.query), 'gi') : regex;
            const tag = searchTagName();
            rows: for (const row of iterateRows()) {
                let occurrence = 0;
                for (const { field, value } of searchFields(row)) {
                    if (!value) continue;
                    for (const [lo, hi] of searchRanges(value, tag)) {
                        const segment = value.slice(lo, hi);
                        for (const match of segment.matchAll(field === null ? metaPattern : regex)) {
                            found.push({
                                rawIndex: row.rawIndex, id: row.id, name: row.name, field,
                                message: row.raw, swipeId: activeSwipeIndex(row.raw),
                                scanned: value, lo, hi, start: lo + match.index, match: match[0],
                                occurrence: ++occurrence,
                            });
                            if (found.length >= MAX_RESULTS) break rows;
                        }
                    }
                }
            }
            lastSearchKey = searchKey();
            results = found;
            currentResultIndex = Math.min(preserveIndex ? Math.max(previousIndex, 0) : 0, found.length - 1);
            if (replaced && found.length) currentResultIndex = nextReplacementIndex(replaced);
            resultLimit = Math.max(resultLimit, currentResultIndex + 1);
            renderPanel();
            if (found.length) revealResult();
        } catch (error) {
            resetResults();
            renderPanel();
            if (!silent) notify(error.message, 'error');
        }
    }

    function selectedResult() {
        return results[currentResultIndex] || null;
    }

    function extendResults(list) {
        const start = resultLimit;
        resultLimit = Math.min(results.length, Math.max(start + resultBatchSize, currentResultIndex + 1));
        list.insertAdjacentHTML('beforeend', renderResultRows(start));
    }

    function handleScroll(event) {
        const list = event.target;
        if (list.id === 'ctb-results' && resultLimit < results.length
            && list.scrollHeight - list.scrollTop - list.clientHeight < 200) extendResults(list);
    }

    function revealResult() {
        const root = getRoot();
        const list = root?.querySelector('#ctb-results');
        if (!list) return;
        if (currentResultIndex >= resultLimit) extendResults(list);
        const row = list.querySelector(`[data-result-index="${currentResultIndex}"]`);
        root.querySelector('.ctb-result-counter').textContent = `${currentResultIndex + 1} / ${results.length}`;
        list.querySelector('.is-active')?.classList.remove('is-active');
        row.classList.add('is-active');
        row.scrollIntoView({ block: 'nearest' });
    }

    function selectResult(index) {
        if (!results.length) return;
        currentResultIndex = (index + results.length) % results.length;
        revealResult();
    }

    async function jumpToResult(index) {
        const result = results[index];
        if (!result || searchSaveState.saving) return;
        if (dirtyChanges.size && !await requestDialog({
            title: '跳转到聊天',
            message: '跳转会关闭工具箱，丢弃未保存的替换。确定继续吗？',
            confirmLabel: '丢弃并跳转', danger: true,
        })) return;
        if (lastSearchKey !== searchKey()) return notify('查找范围已变化，请重新查找', 'warning');
        await closePanel();
        if (getRoot()?.hidden) jumpToFloor(result);
    }

    function jumpToFloor(resultOrFloor) {
        const result = typeof resultOrFloor === 'object' ? resultOrFloor : null;
        const floor = result ? result.id : resultOrFloor;
        if (floor === '' || floor === undefined || floor === null) return;
        try { host.TavernHelper?.triggerSlash?.(`/chat-jump ${floor}`); } catch (_) {}
        const selector = `.mes[mesid="${escapeCss(floor)}"]`;
        const node = doc.querySelector(selector) || (result ? doc.querySelectorAll('.mes')[result.rawIndex] : null);
        if (node) {
            node.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
            node.classList.add('ctb-jump-highlight');
            host.setTimeout(() => node.classList.remove('ctb-jump-highlight'), 1300);
        }
    }


    async function refreshChangedRows(entries) {
        const key = chatKey();
        const rawIndexes = [...new Set(entries.map(entry => entry.rawIndex))];
        const textIndexes = new Set(entries.filter(entry => entry.field === 'mes').map(entry => entry.rawIndex));
        const identityIndexes = new Set(entries.filter(entry => entry.field === 'name' || entry.field === 'force_avatar').map(entry => entry.rawIndex));
        const total = rawIndexes.length;
        for (let start = 0; start < total; start += 20) {
            if (key !== chatKey()) return;
            const chunk = rawIndexes.slice(start, start + 20);
            for (const rawIndex of chunk) {
                if (textIndexes.has(rawIndex)) {
                    refreshVisibleMessage(rawIndex);
                    emitMessageEdited(rawIndex);
                }
                if (identityIndexes.has(rawIndex)) await refreshVisibleIdentity(rawIndex);
                emitMessageUpdated(rawIndex);
            }
            searchSaveState.phase = `聊天文件已保存，正在更新页面 ${Math.min(start + chunk.length, total)} / ${total}…`;
            updateSearchSaveStatus();
            if (start + chunk.length < total) {
                await new Promise((resolve) => (host.requestAnimationFrame || ((callback) => host.setTimeout(callback, 0)))(resolve));
            }
        }
    }

    function dirtyKey(rawIndex, field) {
        return `${rawIndex}:${field}`;
    }

    function messageCount(entries) {
        const rows = new Set();
        for (const entry of entries) rows.add(entry.rawIndex);
        return rows.size;
    }

    function actualFieldValue(message, field) {
        if (typeof field === 'number') return message.swipes?.[field];
        return field === 'force_avatar' ? message.force_avatar : field === 'name' ? String(message.name ?? '') : messageText(message);
    }

    function guardReply(entry, message) {
        const id = activeSwipeIndex(message);
        entry.message = message;
        entry.reply = { id, count: message.swipes?.length, slot: entry.field === 'mes' ? id : entry.field };
        validateReply(entry);
    }

    function replyMatches(entry, message) {
        if (!entry.reply) return true;
        const { swipes } = message;
        const { id, count } = entry.reply;
        const text = message[messageTextField(message)];
        if (typeof text !== 'string' || id !== activeSwipeIndex(message) || count !== swipes?.length) return false;
        return swipes == null || (Array.isArray(swipes) && (!count || (id >= 0 && swipes[id] === text)));
    }

    function matchesSavedField(message, entry) {
        return replyMatches(entry, message) && actualFieldValue(message, entry.field) === entry.after;
    }

    function validateReply(entry) {
        if (!replyMatches(entry, entry.message)) {
            throw new Error(`楼层 #${messageId(entry.message, entry.rawIndex)} 的正文或回复版本已变化，请重新检查`);
        }
    }

    function stageEntries(entries, label) {
        const key = chatKey();
        const chat = getChat();
        for (const staged of dirtyChanges.values()) {
            if (staged.chatKey !== key || chat[staged.rawIndex] !== staged.message || !replyMatches(staged, staged.message)) {
                notify('聊天、楼层或回复版本已变化，请核对暂存后再操作', 'warning');
                return false;
            }
        }
        for (const entry of entries) {
            const { rawIndex, field, after } = entry;
            const message = chat[rawIndex];
            const id = dirtyKey(rawIndex, field);
            const existing = dirtyChanges.get(id);
            const before = existing ? existing.before : actualFieldValue(message, field);
            if (before === after) dirtyChanges.delete(id);
            else dirtyChanges.set(id, { ...existing, ...entry, before, chatKey: key, message });
            entry.message = message;
        }
        lastUndo = label ? { entries, label, staged: true, chatKey: key } : null;
        return true;
    }

    function rememberUndo(entries, label) {
        lastUndo = { entries, label, chatKey: entries[0].chatKey ?? chatKey() };
    }

    function writeChatField(entry, value) {
        const { message, field, reply } = entry;
        if (reply?.count && reply.slot !== activeSwipeIndex(message)) {
            message.swipes[reply.slot] = value;
        } else if (field === 'mes' || reply) {
            // 撤销时也只更新原本就是正文镜像的显示文本，保留独立翻译。
            entry.syncDisplay ??= message.extra?.display_text === messageText(message);
            setMessageText(message, value, entry.syncDisplay);
        } else if (value === undefined) delete message[field];
        else message[field] = value;
    }

    function revertChatWrites(entries, from, to) {
        for (const entry of entries) {
            const { message, field, reply } = entry;
            if (reply?.count) {
                if (message.swipes?.[reply.slot] !== entry[from]) continue;
                if (activeSwipeIndex(message) === reply.slot && messageText(message) !== entry[from]) continue;
            } else if (actualFieldValue(message, field) !== entry[from]) continue;
            writeChatField(entry, entry[to]);
        }
    }

    async function undoLast() {
        if (searchSaveState.saving) return notify('聊天正在保存，请完成后再撤销', 'info');
        if (!lastUndo?.entries?.length) {
            notify('本次页面会话没有可撤销的操作', 'info');
            return;
        }
        const backup = lastUndo;
        if (backup.chatKey !== chatKey()) return notify('请回到原聊天再撤销这次修改', 'warning');
        const chat = getChat();
        if (backup.entries.some(entry => entry.message && chat[entry.rawIndex] !== entry.message)) return notify('消息顺序已变化，不能撤销到其他楼层', 'warning');
        if (backup.staged) {
            if (!stageEntries(backup.entries.map(entry => ({ ...entry, after: entry.before })))) return;
            executeSearch({ preserveIndex: true, silent: true });
            notify(`已撤销暂存操作：${backup.label}`, 'success');
            return;
        }
        if (backup.entries.some(entry => !matchesSavedField(chat[entry.rawIndex], entry))) {
            return notify('楼层在保存后已被修改，不能撤销覆盖新内容', 'warning');
        }
        searchSaveState.saving = true;
        try {
            for (const entry of backup.entries) writeChatField(entry, entry.before);
            if (!(await saveChat())) throw new Error('撤销保存失败，请重试');
            lastUndo = null;
            if (backup.chatKey === chatKey()) await refreshChangedRows(backup.entries);
            notify(`已撤销并保存：${backup.label}`, 'success');
        } catch (error) {
            if (lastUndo === backup) revertChatWrites(backup.entries, 'before', 'after');
            notify(error.message, 'error');
        } finally {
            searchSaveState.saving = false;
            executeSearch({ preserveIndex: true, silent: true });
        }
    }

    function replacementValue() {
        const value = ui.scope === 'json' ? jsonInput(ui.replacement) : ui.replacement;
        return ui.regex ? value : () => value;
    }

    function resultReplacement(result, value) {
        if (lastSearchKey !== searchKey() || value !== result.scanned) throw new Error('查找范围或正文已变化，请重新查找');
        const pattern = searchPattern();
        const once = new RegExp(pattern.source, pattern.flags.replace(/[gy]/g, '') + 'y');
        once.lastIndex = result.start - result.lo;
        const segment = value.slice(result.lo, result.hi);
        return value.slice(0, result.lo) + segment.replace(once, replacementValue()) + value.slice(result.hi);
    }

    function nextReplacementIndex(previous) {
        const index = field => field === 'mes' ? -1 : field ?? Infinity;
        const next = results.findIndex(item => item.rawIndex > previous.rawIndex || (item.rawIndex === previous.rawIndex &&
            (index(item.field) > index(previous.field) || (item.field === previous.field && item.start >= previous.start))));
        if (next < 0) return 0;
        const hit = results[next];
        const same = hit.rawIndex === previous.rawIndex && hit.field === previous.field && hit.start === previous.start && hit.match === previous.match;
        return same ? (next + 1) % results.length : next;
    }

    function replaceCurrent() {
        const result = selectedResult();
        if (!result) return notify('请先查找并选择一个结果', 'warning');
        if (result.field === null) return notify('此字段只读，仅可替换正文和回复版本', 'info');
        const message = getChat()[result.rawIndex];
        if (message !== result.message || activeSwipeIndex(message) !== result.swipeId) return notify('楼层或回复版本已变化，请重新查找', 'warning');
        try {
            const before = fieldValue(chatRow(message, result.rawIndex), result.field);
            const next = resultReplacement(result, before);
            if (next === before) return notify('替换后内容没有变化', 'info');
            const entry = { rawIndex: result.rawIndex, field: result.field, before, after: next };
            if (ui.scope === 'json') guardReply(entry, message);
            if (!stageEntries([entry], `替换楼层 #${result.id}`)) return;
            executeSearch({ replaced: result, silent: true });
            notify(`已暂存并定位到下一处；聊天界面尚未改动，当前 ${messageCount(dirtyChanges.values())} 条待保存`, 'success');
        } catch (error) {
            notify(error.message, 'error');
        }
    }

    function validateChanges(changes) {
        const chat = getChat();
        for (const entry of changes) {
            const { message, rawIndex, field, before } = entry;
            validateReply(entry);
            if (chat[rawIndex] !== message || fieldValue(chatRow(message, rawIndex), field) !== before) {
                throw new Error(`楼层 #${messageId(message, rawIndex)} 已变化，请重新查找`);
            }
        }
    }

    async function replaceJsonText() {
        const key = searchKey();
        const changes = [];
        let count = 0;
        try {
            const pattern = searchPattern();
            const replacement = replacementValue();
            const source = getChat();
            for (const hit of results) {
                if (hit.field === null) continue;
                const message = source[hit.rawIndex];
                if (message !== hit.message || activeSwipeIndex(message) !== hit.swipeId ||
                    fieldValue(chatRow(message, hit.rawIndex), hit.field) !== hit.scanned) {
                    throw new Error(`楼层 #${hit.id} 已变化，请重新查找`);
                }
            }
            for (const row of iterateRows()) {
                for (const field of textFields(row)) {
                    const before = fieldValue(row, field);
                    if (!before) continue;
                    const after = before.replace(pattern, replacement);
                    if (before === after) continue;
                    const entry = { rawIndex: row.rawIndex, field, before, after };
                    guardReply(entry, row.raw);
                    changes.push(entry);
                    for (const _ of before.matchAll(pattern)) count++;
                }
            }
            if (!changes.length) return notify('正文和回复版本没有可替换的内容，其他字段只读', 'info');
            const confirmed = await requestDialog({
                title: '确认整体替换',
                message: `将替换 ${messageCount(changes)} 层、${count} 处匹配，包含备用回复。其他字段不变。\n点击“保存修改”才写入聊天。`,
            });
            if (!confirmed || key !== searchKey()) return;
            validateChanges(changes);
        } catch (error) {
            return notify(error.message, 'error');
        }
        if (!stageEntries(changes, `替换正文和回复版本 ${count} 处`)) return;
        executeSearch({ silent: true });
        notify(`已暂存 ${messageCount(changes)} 层修改`, 'success');
    }

    async function replaceAll() {
        if (!ui.query.trim()) return notify('请输入查找内容', 'warning');
        if (!results.length) return notify('没有可替换的匹配结果', 'info');
        if (lastSearchKey !== searchKey()) return notify('查找条件已变化，请重新查找', 'warning');
        if (ui.scope === 'json') return replaceJsonText();
        const confirmed = await requestDialog({
            title: '确认整体替换',
            message: `确定替换${searchTagName() ? ' <' + searchTagName() + '> 标签内' : '当前范围内'}的全部匹配吗？修改先暂存，点击“保存修改”才写入聊天。`,
        });
        if (!confirmed || lastSearchKey !== searchKey()) return;
        return replaceAllNow();
    }

    function replaceAllNow() {
        try {
            const re = searchPattern();
            const replacement = replacementValue();
            stageTextChanges(segment => segment.replace(re, replacement), '整体替换');
        } catch (error) {
            notify(error.message, 'error');
        }
    }

    function stageTextChanges(transform, label) {
        let tag;
        try { tag = searchTagName(); } catch (error) { return notify(error.message, 'warning'); }
        const changed = [];
        for (const row of iterateRows()) {
            const before = fieldValue(row, 'mes');
            const after = rewriteRanges(before, tag, transform);
            if (after !== before) changed.push({ rawIndex: row.rawIndex, field: 'mes', before, after });
        }
        if (!changed.length) return notify('没有需要修改的内容', 'info');
        if (!stageEntries(changed, `${label} ${changed.length} 条消息`)) return;
        if (ui.query.trim()) executeSearch({ preserveIndex: true, silent: true });
        else renderPanel();
        notify(`已暂存 ${changed.length} 条消息，点击“保存修改”写入聊天`, 'success');
    }

    async function saveSearchChanges() {
        if (!dirtyChanges.size) return notify('当前没有需要保存的修改', 'info');
        if (searchSaveState.saving) return;
        const entries = [...dirtyChanges.values()];
        const key = chatKey();
        const chat = getChat();
        for (const entry of entries) {
            if (entry.chatKey !== key) return notify('当前聊天已经切换。为避免写错文件，本次暂存没有保存', 'error');
            if (!chat[entry.rawIndex] || chat[entry.rawIndex] !== entry.message) return notify(`楼层索引 ${entry.rawIndex} 已变化，请重新暂存修改`, 'error');
            if (!replyMatches(entry, entry.message) || actualFieldValue(entry.message, entry.field) !== entry.before) {
                return notify(`楼层 #${messageId(entry.message, entry.rawIndex)} 在暂存后发生了变化。为避免覆盖新内容，本次没有保存，请重新查找`, 'error');
            }
        }
        searchSaveState = { saving: true, phase: '正在把暂存稿写入聊天内存…', startedAt: Date.now() };
        renderPanel();
        startSearchSaveClock();
        const metadata = getContext().chatMetadata;
        const previousTainted = metadata?.tainted;
        try {
            for (const entry of entries) writeChatField(entry, entry.after);
            if (metadata && typeof metadata === 'object') metadata.tainted = true;
            searchSaveState.phase = '正在一次保存整个聊天文件…';
            updateSearchSaveStatus();
            const saved = await saveChat();
            if (!saved) throw new Error('酒馆没有返回可用的保存结果');
            searchSaveState.phase = '正在快速核验保存结果（最多 1.5 秒）…';
            updateSearchSaveStatus();
            const verified = key === chatKey() ? await verifySavedEntries(entries, { timeoutMs: 1500 }) : null;
            if (verified === false) throw new Error('聊天文件回读结果与暂存稿不一致，可能是酒馆保存超时');
            const count = messageCount(entries);
            dirtyChanges.clear();
            rememberUndo(entries, `保存 ${count} 条修改`);
            if (key === chatKey()) await refreshChangedRows(entries);
            searchSaveState.phase = '保存完成';
            notify(`已一次写入并保存 ${count} 条修改`, 'success');
        } catch (error) {
            if (!dirtyChanges.size) return notify(`聊天已保存，页面刷新失败：${error.message}`, 'warning');
            revertChatWrites(entries, 'after', 'before');
            if (metadata && typeof metadata === 'object') metadata.tainted = previousTainted;
            notify(`保存失败，已恢复聊天内存；暂存稿仍保留：${error.message}`, 'error');
        } finally {
            stopSearchSaveClock();
            searchSaveState = { saving: false, phase: '', startedAt: 0 };
            executeSearch({ preserveIndex: true, silent: true });
        }
    }

    function updateSearchSaveStatus() {
        const node = getRoot()?.querySelector('#ctb-save-status');
        if (!node || !searchSaveState.saving) return;
        const seconds = Math.max(0, Math.floor((Date.now() - searchSaveState.startedAt) / 1000));
        node.textContent = `${searchSaveState.phase} 已等待 ${seconds} 秒，请勿刷新页面。`;
    }

    function startSearchSaveClock() {
        stopSearchSaveClock();
        updateSearchSaveStatus();
        searchSaveTimer = host.setInterval(updateSearchSaveStatus, 500);
    }

    function stopSearchSaveClock() {
        if (searchSaveTimer) host.clearInterval(searchSaveTimer);
        searchSaveTimer = null;
    }

    function currentBookmarks() {
        const key = chatKey();
        const values = getSettings().bookmarks[key];
        return Array.isArray(values) ? values : [];
    }

    function saveBookmark() {
        const id = Number(ui.floor);
        if (!Number.isFinite(id) || id < 0) return notify('请输入有效楼层号', 'warning');
        const list = currentBookmarks();
        const label = String(ui.bookmarkName || `楼层 ${id}`).trim() || `楼层 ${id}`;
        const existing = list.find((bookmark) => Number(bookmark.id) === id);
        if (existing) existing.label = label;
        else list.push({ id, label });
        getSettings().bookmarks[chatKey()] = list;
        ui.bookmarkEditing = false;
        renderPanel();
    }

    function removeBookmark(index) {
        const list = currentBookmarks();
        list.splice(index, 1);
        getSettings().bookmarks[chatKey()] = list;
        renderPanel();
    }

    function parseTags(value) {
        return [...new Set(String(value || '')
            .split(/[,，\n]/)
            .map((tag) => tag.trim().replace(/^<\/?|\/?>(?=$)/g, ''))
            .filter(messageTagName))];
    }

    function extractTags(text, tags) {
        if (!tags.size) return text;
        const parts = [];
        let previousEnd = -1;
        for (const { start, end } of pairedTags(text, tags)) {
            if (start < previousEnd) continue;
            parts.push(text.slice(start, end));
            previousEnd = end;
        }
        return parts.join('\n\n');
    }

    function validCleanupRange() {
        if (Number.isSafeInteger(ui.cleanupKeep) && ui.cleanupKeep >= 0) return true;
        notify('保留层数请填写 0 或正整数', 'warning');
        return false;
    }

    function* cleanupFields() {
        for (const row of iterateRows(ui.cleanupKeep)) {
            for (const field of textFields(row, ui.cleanupSwipes)) {
                yield { row, field, text: fieldValue(row, field) };
            }
        }
    }

    function collectPairedTagOptions(cleanup = false) {
        const ignored = new Set(['a', 'b', 'blockquote', 'body', 'code', 'details', 'div', 'em', 'head', 'html', 'i', 'li', 'ol', 'p', 'pre', 'script', 'small', 'span', 'strong', 'style', 'summary', 'table', 'tbody', 'td', 'th', 'thead', 'tr', 'ul']);
        const map = new Map();
        for (const { text } of cleanup ? cleanupFields() : iterateRows()) {
            for (const { name } of pairedTags(text)) {
                const key = name.toLowerCase();
                if (!cleanup && ignored.has(key)) continue;
                const item = map.get(key) || { name, count: 0 };
                item.count++;
                map.set(key, item);
            }
        }
        return Array.from(map.values()).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
    }

    function prepareCleanupTags() {
        const names = ui.cleanupInput.split(/[\s,，、|]+/).filter(Boolean).map(messageTagName);
        if (names.some(name => !name)) {
            notify('只填标签名，用逗号或空格分开，例如 think, options', 'warning');
            return false;
        }
        if (names.length) {
            const selected = new Map();
            for (const name of [...ui.cleanupTags, ...names]) selected.set(name.toLowerCase(), name);
            ui.cleanupTags = [...selected.values()];
            ui.cleanupInput = '';
        }
        if (ui.cleanupTags.length) return true;
        notify('请先添加或勾选要清理的标签', 'warning');
        return false;
    }

    function renderChosenTags() {
        return ui.cleanupTags.map(tag => `<button type="button" class="ctb-clean-tag" data-action="remove-clean-tag" data-tag="${escapeHTML(tag)}" aria-label="移除 ${escapeHTML(tag)}"><span>${escapeHTML(tag)}</span><b aria-hidden="true">×</b></button>`).join('');
    }

    function syncCleanupTags() {
        const row = getRoot().querySelector('.ctb-cleanup');
        row.querySelector('.ctb-chosen-tags').innerHTML = renderChosenTags();
        row.querySelector('input').value = ui.cleanupInput;
        if (ui.cleanupOptions) {
            const selected = tagSet(ui.cleanupTags);
            getRoot().querySelectorAll('[data-cleanup-tag]').forEach(input => {
                input.checked = selected.has(input.dataset.cleanupTag.toLowerCase());
            });
        }
    }

    async function previewCleanup() {
        if (!validCleanupRange() || !prepareCleanupTags()) return;
        const key = chatKey();
        const length = getChat().length;
        const names = tagSet(ui.cleanupTags);
        const changes = [];
        let count = 0;
        try {
            for (const { row, field, text: before } of cleanupFields()) {
                const result = removeTagBlocks(before, names);
                if (!result.count) continue;
                const entry = { rawIndex: row.rawIndex, field, before, after: result.text };
                guardReply(entry, row.raw);
                changes.push(entry);
                count += result.count;
            }
            if (!count) {
                renderPanel();
                return notify('清理范围内未找到选中的成对标签', 'info');
            }
            const scope = ui.cleanupSwipes ? '含备用回复' : '仅当前回复';
            const ok = await requestDialog({
                title: '预览清理',
                message: `本次将清理 ${messageCount(changes)} 层、${count} 处（${scope}）。\n移除标签及其内容：${ui.cleanupTags.join('、')}\n点击「保存修改」才会写入聊天。`,
                confirmLabel: '暂存清理', danger: true,
            });
            if (!ok) return;
            if (key !== chatKey() || length !== getChat().length) throw new Error('聊天内容已变化，请重新预览');
            validateChanges(changes);
        } catch (error) {
            renderPanel();
            return notify(error.message, 'warning');
        }
        if (!stageEntries(changes, '清理标签 ' + count + ' 处')) return;
        ui.cleanupOptions = null;
        renderPanel();
    }

    function scanExportTags() {
        ui.exportTagOptions = collectPairedTagOptions();
        ui.exportTagPickerOpen = true;
    }

    function updateSelectedTags(value, name, selected) {
        const current = parseTags(value);
        const key = String(name).toLocaleLowerCase();
        const next = current.filter((tag) => tag.toLocaleLowerCase() !== key);
        if (selected) next.push(name);
        return next.join(', ');
    }

    function setExportTagSelected(name, selected) {
        ui.exportTags = updateSelectedTags(ui.exportTags, name, selected);
        const input = getRoot()?.querySelector('#ctb-export-tags');
        if (input) input.value = ui.exportTags;
    }

    function tagSet(tags) {
        return new Set(tags.map(name => name.toLowerCase()));
    }

    function renderTagOptions(options, tags, kind) {
        const selected = tagSet(tags);
        return `<div class="ctb-export-tag-options">${options.length ? options.map(({ name, count }) =>
            `<label class="ctb-export-tag-option"><input type="checkbox" data-${kind}-tag="${escapeHTML(name)}"${selected.has(name.toLowerCase()) ? ' checked' : ''}><span>${escapeHTML(name)}</span><small>${count} 处</small></label>`
        ).join('') : '<div class="ctb-hint">未发现成对标签</div>'}</div>`;
    }

    function renderExportTagSelector() {
        const picker = ui.exportTagPickerOpen ? `<div class="ctb-export-tag-picker">
            <div class="ctb-export-tag-picker-head"><span>当前聊天中的成对标签</span><button type="button" class="ctb-button" data-action="close-export-tags">完成</button></div>
            ${renderTagOptions(ui.exportTagOptions, parseTags(ui.exportTags), 'export')}
        </div>` : '';
        return `<div class="ctb-export-tag-input"><input class="ctb-input" id="ctb-export-tags" placeholder="例如 content, options" value="${escapeHTML(ui.exportTags)}"><button type="button" class="ctb-text-action" data-action="scan-export-tags" title="扫描当前聊天中的标签">扫描标签</button></div>${picker}`;
    }

    let entityDecoder;
    function cleanText(text) {
        let output = readingText(text);
        if (output.includes('&')) {
            entityDecoder ??= doc.createElement('textarea');
            entityDecoder.innerHTML = output;
            output = entityDecoder.value;
            entityDecoder.textContent = '';
        }
        return output.replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
    }

    function exportRows() {
        const start = ui.exportStart === '' ? 0 : Number(ui.exportStart);
        const end = ui.exportEnd === '' ? Infinity : Number(ui.exportEnd);
        const tags = tagSet(parseTags(ui.exportTags));
        const rows = [];
        for (const row of iterateRows()) {
            const id = Number(row.id);
            if (!Number.isFinite(id) || id < start || id > end || (!ui.exportIncludeUser && row.isUser)) continue;
            const extracted = extractTags(row.text, tags);
            const text = ui.exportClean ? cleanText(extracted) : extracted.trim();
            if (text) rows.push({ ...row, text });
        }
        return rows;
    }


    function exportFilename(extension) {
        const base = String(ui.exportFilename || currentChatName()).replace(/\.(txt|epub)$/i, '').trim() || '聊天导出';
        return `${base}.${extension}`;
    }

    function rowExportText(row) {
        const prefixes = [];
        if (ui.exportShowFloor) prefixes.push(`#${row.id}`);
        if (ui.exportShowName) prefixes.push(`【${row.name}】`);
        return `${prefixes.length ? `${prefixes.join(' ')}\n` : ''}${row.text}`;
    }

    function exportTXT() {
        const rows = exportRows();
        if (!rows.length) return notify('当前条件下没有可导出的内容', 'warning');
        download(rows.map(rowExportText).join('\n\n--------------------\n\n'), exportFilename('txt'));
        notify(`已导出 TXT（${rows.length} 条消息）`, 'success');
    }

    function loadScript(src, id) {
        if (doc.getElementById(id)) return Promise.resolve();
        return new Promise((resolve, reject) => {
            const script = doc.createElement('script');
            script.id = id;
            script.src = src;
            script.onload = resolve;
            script.onerror = reject;
            doc.head.appendChild(script);
        });
    }

    async function exportEPUB() {
        const rows = exportRows();
        if (!rows.length) return notify('当前条件下没有可导出的内容', 'warning');
        if (!host.JSZip) {
            notify('正在加载 EPUB 打包组件…', 'info');
            try { await loadScript('https://unpkg.com/jszip@3.10.1/dist/jszip.min.js', `${PREFIX}-jszip`); }
            catch (_) { return notify('EPUB 打包组件加载失败，请检查网络后重试', 'error'); }
        }
        if (!host.JSZip) return notify('没有找到 EPUB 打包组件', 'error');
        const title = String(ui.exportFilename || currentChatName()).replace(/\.(txt|epub)$/i, '') || '聊天导出';
        const author = getContext().name1 || 'SillyTavern User';
        const chapters = rows.map((row, index) => ({
            title: `第 ${index + 1} 节`,
            content: rowExportText(row).split(/\n{2,}/).filter(Boolean).map((paragraph) => `<p>${escapeXml(paragraph).replace(/\n/g, '<br/>')}</p>`).join('\n'),
        }));
        try {
            const zip = new host.JSZip();
            const uuid = `urn:uuid:${Date.now()}-${Math.random().toString(36).slice(2)}`;
            zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });
            zip.folder('META-INF').file('container.xml', '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>');
            const oebps = zip.folder('OEBPS');
            oebps.file('cover.xhtml', `<?xml version="1.0" encoding="utf-8"?><!DOCTYPE html><html xmlns="http://www.w3.org/1999/xhtml"><head><title>${escapeXml(title)}</title><style>body{text-align:center;margin-top:30%;font-family:sans-serif}h1{font-size:2.2em}</style></head><body><h1>${escapeXml(title)}</h1><p>${escapeXml(author)}</p></body></html>`);
            let manifest = '<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/><item id="cover" href="cover.xhtml" media-type="application/xhtml+xml"/>';
            let spine = '<itemref idref="cover"/>';
            let nav = '<navPoint id="cover" playOrder="1"><navLabel><text>封面</text></navLabel><content src="cover.xhtml"/></navPoint>';
            chapters.forEach((chapter, index) => {
                const id = `chapter-${index + 1}`;
                const filename = `chapter-${index + 1}.xhtml`;
                const chapterTitle = escapeXml(chapter.title);
                oebps.file(filename, `<?xml version="1.0" encoding="utf-8"?><!DOCTYPE html><html xmlns="http://www.w3.org/1999/xhtml"><head><title>${chapterTitle}</title><style>body{font-family:serif;padding:5%;line-height:1.7}h2{text-align:center;border-bottom:1px solid #aaa;padding-bottom:.5em}p{text-indent:2em;margin:.7em 0}</style></head><body><h2>${chapterTitle}</h2>${chapter.content}</body></html>`);
                manifest += `<item id="${id}" href="${filename}" media-type="application/xhtml+xml"/>`;
                spine += `<itemref idref="${id}"/>`;
                nav += `<navPoint id="nav-${id}" playOrder="${index + 2}"><navLabel><text>${chapterTitle}</text></navLabel><content src="${filename}"/></navPoint>`;
            });
            oebps.file('content.opf', `<?xml version="1.0" encoding="UTF-8"?><package xmlns="http://www.idpf.org/2007/opf" unique-identifier="BookID" version="2.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${escapeXml(title)}</dc:title><dc:creator>${escapeXml(author)}</dc:creator><dc:language>zh-CN</dc:language><dc:identifier id="BookID">${escapeXml(uuid)}</dc:identifier></metadata><manifest>${manifest}</manifest><spine toc="ncx">${spine}</spine></package>`);
            oebps.file('toc.ncx', `<?xml version="1.0" encoding="UTF-8"?><ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1"><head><meta name="dtb:uid" content="${escapeXml(uuid)}"/></head><docTitle><text>${escapeXml(title)}</text></docTitle><navMap>${nav}</navMap></ncx>`);
            const blob = await zip.generateAsync({ type: 'blob' });
            download(blob, exportFilename('epub'), 'application/epub+zip');
            notify(`已导出 EPUB（${rows.length} 节）`, 'success');
        } catch (error) {
            console.error('[聊天工具箱] EPUB 导出失败', error);
            notify(`EPUB 导出失败：${error.message}`, 'error');
        }
    }


    async function stageCurrentUser() {
        if (userIdentityLoading || searchSaveState.saving) return;
        userIdentityLoading = true;
        const key = chatKey();
        const chat = getChat();
        try {
            const identity = await currentUserIdentity();
            if (!identity?.name || !identity?.avatar) throw new Error('请先在酒馆选择用户名称和头像');
            if (key !== chatKey() || chat !== getChat()) throw new Error('聊天已切换，请在目标聊天中重新操作');
            if ([...dirtyChanges.values()].some(entry => entry.chatKey !== key || chat[entry.rawIndex] !== entry.message)) throw new Error('暂存所属聊天或楼层已变化，请关闭工具箱后重新操作');
            const changed = [];
            for (const [rawIndex, message] of chat.entries()) {
                if (!isUserMessage(message) || message.is_system || message.role === 'system') continue;
                for (const [field, after] of [['name', identity.name], ['force_avatar', identity.avatar]]) {
                    const before = dirtyChanges.get(dirtyKey(rawIndex, field))?.after ?? actualFieldValue(message, field);
                    if (before !== after) changed.push({ rawIndex, field, before, after, message });
                }
            }
            if (!changed.length) return notify('当前聊天的用户名称和头像已一致', 'info');
            const count = messageCount(changed);
            const confirmed = await requestDialog({
                title: '更新为当前用户',
                message: `将当前聊天的 ${count} 条用户消息更新为“${identity.name}”及其当前头像。正文和角色回复不变。确认后先暂存，点击“保存修改”才写入聊天。`,
                confirmLabel: '暂存更新',
            });
            if (!confirmed) return;
            const current = await currentUserIdentity();
            if (key !== chatKey() || chat !== getChat() || current.name !== identity.name || current.avatar !== identity.avatar
                || changed.some(entry => chat[entry.rawIndex] !== entry.message)) throw new Error('聊天或当前用户已变化，请重新确认');
            if (searchSaveState.saving) throw new Error('聊天正在保存，请完成后再操作');
            if (!stageEntries(changed, `更新 ${count} 条用户消息的名称与头像`)) return;
            ui.scope = 'mes';
            resetResults();
            renderPanel();
            notify(`已暂存 ${count} 条用户消息，点击“保存修改”写入；关闭工具箱会丢弃`, 'success');
        } catch (error) {
            notify(error.message || String(error), 'error');
        } finally {
            userIdentityLoading = false;
        }
    }

    function renderResultRows(start) {
        return results.slice(start, resultLimit).map((result, offset) => {
            const index = start + offset;
            const preview = previewFor(result.scanned.slice(result.lo, result.hi), result.start - result.lo, result.match.length);
            const fieldLabel = result.field === null ? '只读' : result.field === 'mes' ? '正文' : `备用回复 ${result.field + 1}`;
            return `<button type="button" class="ctb-result-row${index === currentResultIndex ? ' is-active' : ''}" data-action="jump-result" data-result-index="${index}">
                    <span class="ctb-result-meta"><span>${escapeHTML(result.name)}${ui.scope === 'json' ? ' · ' + fieldLabel : ''}</span><span>#${escapeHTML(result.id)}${result.occurrence > 1 ? ` · 第 ${result.occurrence} 处` : ''}</span></span>
                    <span class="ctb-result-text"><span class="ctb-result-before">${escapeHTML(preview.before)}</span><mark>${escapeHTML(preview.match || '∅')}</mark><span class="ctb-result-after">${escapeHTML(preview.after)}</span></span>
                </button>`;
        }).join('');
    }

    function renderCleanup(disabled) {
        const selected = ui.cleanupPreset;
        const options = getSettings().cleanupPresets.map(({ name }) =>
            `<option${name === selected ? ' selected' : ''} value="${escapeHTML(name)}">${escapeHTML(name)}</option>`).join('');
        return `<div class="ctb-param-row ctb-preset-row">
            <select class="ctb-input" id="ctb-cleanup-preset" aria-label="清理方案"${disabled}><option value="">清理方案…</option>${options}</select>
            <button type="button" class="ctb-text-action" data-action="save-cleanup-preset"${disabled}>保存方案</button>
            ${selected ? `<button type="button" class="ctb-text-action ctb-remove-rule" data-action="delete-cleanup-preset"${disabled}>删除</button>` : ''}
        </div>
        <div class="ctb-param-row ctb-clean-scope">
            <label>保留最近 <input id="ctb-clean-keep" class="ctb-input ctb-value" type="number" inputmode="numeric" min="0" step="1" aria-label="保留最近楼层数" value="${ui.cleanupKeep}"${disabled}> 层</label>
            <label class="ctb-check"><input id="ctb-clean-swipes" type="checkbox"${ui.cleanupSwipes ? ' checked' : ''}${disabled}> 包含备用回复</label>
        </div>
        <div class="ctb-cleanup">
            <div class="ctb-chosen-tags">${renderChosenTags()}</div>
            <div class="ctb-inline ctb-clean-add">
                <input id="ctb-clean-input" class="ctb-input ctb-value" aria-label="标签名" placeholder="输入标签名…" autocomplete="off" autocapitalize="off" spellcheck="false" value="${escapeHTML(ui.cleanupInput)}">
                <button type="button" class="ctb-text-action" data-action="add-clean-tags"${disabled}>＋ 添加</button>
            </div>
        </div>${ui.cleanupOptions ? renderTagOptions(ui.cleanupOptions, ui.cleanupTags, 'cleanup') : ''}`;
    }

    function renderSearchTab() {
        const bookmarkRows = currentBookmarks();
        const pendingCount = messageCount(dirtyChanges.values());
        const list = results.length ? `
            <div class="ctb-results" id="ctb-results" data-ctb-scroll-key="search-results">
                <div class="ctb-results-title">${results.length >= MAX_RESULTS ? '仅显示前' : '找到'} ${results.length} 条结果（点击跳转）</div>
                ${renderResultRows(0)}
            </div>` : lastSearchKey && lastSearchKey === searchKey() ? '<div class="ctb-results ctb-results-empty">没有找到匹配内容。</div>' : '';
        const body = ui.scope === 'mes';
        const cleanup = ui.scope === 'cleanup';
        const disabled = searchSaveState.saving ? ' disabled' : '';
        return `
            <section class="ctb-section">
                <div class="ctb-section-title">楼层跳转 & 书签 <span>当前最高 #${maxFloor()}</span></div>
                <div class="ctb-inline">
                    <input class="ctb-input ctb-value" id="ctb-floor" type="number" min="0" placeholder="输入楼层号" aria-label="跳转楼层号" value="${escapeHTML(ui.floor)}">
                    <button type="button" class="ctb-text-action" data-action="jump-floor">跳转</button>
                    <button type="button" class="ctb-text-action" data-action="open-bookmark">添加书签</button>
                </div>
                ${ui.bookmarkEditing ? `<div class="ctb-inline ctb-bookmark-editor"><input class="ctb-input" id="ctb-bookmark-name" placeholder="书签名称" value="${escapeHTML(ui.bookmarkName)}"><button type="button" class="ctb-button ctb-primary" data-action="save-bookmark">保存</button><button type="button" class="ctb-button" data-action="cancel-bookmark">取消</button></div>` : ''}
                ${bookmarkRows.length ? `<div class="ctb-bookmarks">${bookmarkRows.map((bookmark, index) => `<span class="ctb-bookmark"><button type="button" data-action="jump-bookmark" data-floor="${escapeHTML(bookmark.id)}">${escapeHTML(bookmark.label)} <small>#${escapeHTML(bookmark.id)}</small></button><button type="button" data-action="remove-bookmark" data-bookmark-index="${index}" title="删除书签">×</button></span>`).join('')}</div>` : ''}
            </section>
            <div class="ctb-divider"></div>
            <section class="ctb-section">
                <div class="ctb-section-title" data-page-tip>查找与替换</div>
                <div class="ctb-scope-row">
                    <button type="button" class="ctb-scope${ui.scope === 'mes' ? ' is-active' : ''}" data-action="set-scope" data-scope="mes" aria-pressed="${ui.scope === 'mes'}">正文</button>
                    <button type="button" class="ctb-scope${ui.scope === 'json' ? ' is-active' : ''}" data-action="set-scope" data-scope="json" aria-pressed="${ui.scope === 'json'}">消息 JSON</button>
                    <button type="button" class="ctb-scope${cleanup ? ' is-active' : ''}" data-action="set-scope" data-scope="cleanup" aria-pressed="${cleanup}">清理标签</button>
                    ${cleanup ? `<button type="button" class="ctb-text-action ctb-clean-blanks" data-action="scan-clean-tags" aria-expanded="${!!ui.cleanupOptions}"${disabled}>${ui.cleanupOptions ? '完成' : '扫描标签'}</button>` : ''}
                    ${body ? `<button type="button" class="ctb-text-action ctb-clean-blanks" data-action="remove-extra-blank-lines"${disabled} title="把正文中的三个及以上连续换行压缩成两个换行；修改只暂存，需另行保存">合并空行</button>
                    <button type="button" class="ctb-text-action" data-action="sync-current-user"${disabled}>更新用户</button>` : ''}
                </div>
                ${cleanup ? renderCleanup(disabled) : `<div class="ctb-inline ctb-search-row">
                    <input class="ctb-input" id="ctb-query" placeholder="输入要查找的内容…" value="${escapeHTML(ui.query)}">
                    <label class="ctb-check"><input id="ctb-regex" type="checkbox"${ui.regex ? ' checked' : ''}> 正则</label>
                    ${body ? `<label class="ctb-check"><input id="ctb-search-tag-enabled" type="checkbox"${ui.tagEnabled ? ' checked' : ''}> 限定标签</label>` : ''}
                    <button type="button" class="ctb-button ctb-primary" data-action="find"><i class="fa-solid fa-magnifying-glass"></i> 查找</button>
                </div>`}
                ${body && ui.tagEnabled ? `<label class="ctb-search-tag"><span>标签名</span><input class="ctb-input" id="ctb-search-tag" placeholder="例如 content" value="${escapeXml(ui.searchTag)}"></label>` : ''}
                ${results.length ? `<div class="ctb-inline ctb-nav-row">
                    <button type="button" class="ctb-icon-button" data-action="previous-result" title="上一条" aria-label="上一条"><i class="fa-solid fa-arrow-up"></i></button>
                    <button type="button" class="ctb-icon-button" data-action="next-result" title="下一条" aria-label="下一条"><i class="fa-solid fa-arrow-down"></i></button>
                    <span class="ctb-result-counter">${currentResultIndex + 1} / ${results.length}</span>
                </div>` : ''}
                <div class="ctb-inline ctb-replace-row">
                    ${cleanup ? `<button type="button" class="ctb-button ctb-primary" data-action="preview-cleanup"${disabled}>预览清理</button>` : `<input class="ctb-input" id="ctb-replacement" placeholder="替换为（可以留空）" value="${escapeHTML(ui.replacement)}"${disabled}>
                    <button type="button" class="ctb-button" data-action="replace-current"${disabled}>替换当前</button>
                    <button type="button" class="ctb-button ctb-danger" data-action="replace-all"${disabled}>整体替换</button>`}
                    ${!cleanup || pendingCount ? `<button type="button" class="ctb-button ctb-save" data-action="save-search-changes"${pendingCount ? disabled : ' disabled'}>${searchSaveState.saving ? '正在保存…' : `保存修改${pendingCount ? ` (${pendingCount})` : ''}`}</button>` : ''}
                </div>
                ${searchSaveState.saving ? '<div class="ctb-save-progress"><span class="ctb-save-spinner"></span><span id="ctb-save-status">正在保存，请勿刷新页面。</span></div>'
                    : pendingCount && !cleanup ? `<div class="ctb-staged-note">已暂存 ${pendingCount} 条消息，关闭工具箱会丢弃未保存的修改。</div>` : ''}
                ${lastUndo ? `<div class="ctb-undo-row"><span>可撤销：${escapeHTML(lastUndo.label)}</span><button type="button" class="ctb-button" data-action="undo">撤销上次</button></div>` : ''}
            </section>
            ${list}`;
    }

    function renderExportTab() {
        const tagSelector = renderExportTagSelector();
        return `
            <section class="ctb-section">
                <label class="ctb-param-row"><strong>文件名</strong>
                    <input class="ctb-input ctb-value" id="ctb-export-filename" placeholder="默认使用当前聊天名" value="${escapeHTML(ui.exportFilename)}">
                </label>
                <div class="ctb-param-row">
                    <strong>范围</strong>
                    <input class="ctb-input ctb-value" id="ctb-export-start" type="number" min="0" placeholder="起始楼层" aria-label="起始楼层" value="${escapeHTML(ui.exportStart)}"><span>—</span>
                    <input class="ctb-input ctb-value" id="ctb-export-end" type="number" min="0" placeholder="结束楼层" aria-label="结束楼层" value="${escapeHTML(ui.exportEnd)}">
                </div>
            </section>
            <section class="ctb-section">
                <div class="ctb-section-title" data-page-tip>正文标签提取</div>
                ${tagSelector}
                <div class="ctb-option-grid">
                    <label class="ctb-check"><input id="ctb-export-clean" type="checkbox"${ui.exportClean ? ' checked' : ''}> 阅读模式（去标签）</label>
                    <label class="ctb-check"><input id="ctb-export-user" type="checkbox"${ui.exportIncludeUser ? ' checked' : ''}> 包含用户发言</label>
                    <label class="ctb-check"><input id="ctb-export-name" type="checkbox"${ui.exportShowName ? ' checked' : ''}> 显示发送者</label>
                    <label class="ctb-check"><input id="ctb-export-floor" type="checkbox"${ui.exportShowFloor ? ' checked' : ''}> 显示楼层号</label>
                </div>
            </section>
            <div class="ctb-export-actions"><button type="button" class="ctb-button ctb-export-txt" data-action="export-txt"><i class="fa-solid fa-file-lines"></i> 导出 TXT</button><button type="button" class="ctb-button ctb-export-epub" data-action="export-epub"><i class="fa-solid fa-book-open"></i> 导出 EPUB</button></div>`;
    }

    function handleInput(target) {
        const id = target?.id;
        if (id === 'ctb-query') ui.query = target.value;
        else if (id === 'ctb-clean-input') ui.cleanupInput = target.value;
        else if (id === 'ctb-clean-keep') {
            ui.cleanupKeep = target.value === '' ? '' : Number(target.value);
            if (ui.cleanupOptions) {
                ui.cleanupOptions = null;
                getRoot().querySelector('.ctb-cleanup + .ctb-export-tag-options')?.remove();
                const scan = getRoot().querySelector('[data-action="scan-clean-tags"]');
                scan.textContent = '扫描标签';
                scan.setAttribute('aria-expanded', 'false');
            }
        }
        else if (id === 'ctb-search-tag') ui.searchTag = target.value;
        else if (id === 'ctb-replacement') ui.replacement = target.value;
        else if (id === 'ctb-floor') ui.floor = target.value;
        else if (id === 'ctb-bookmark-name') ui.bookmarkName = target.value;
        else if (id === 'ctb-export-filename') ui.exportFilename = target.value;
        else if (id === 'ctb-export-start') ui.exportStart = target.value;
        else if (id === 'ctb-export-end') ui.exportEnd = target.value;
        else if (id === 'ctb-export-tags') ui.exportTags = target.value;
        else return false;
        return true;
    }

    function handleChange(target) {
        const id = target?.id;
        if (id === 'ctb-cleanup-preset') {
            const preset = getSettings().cleanupPresets.find(item => item.name === target.value);
            ui.cleanupPreset = preset?.name || '';
            ui.cleanupTags = preset?.tags || [];
            ui.cleanupKeep = Number.isSafeInteger(preset?.keep) && preset.keep >= 0 ? preset.keep : defaultKeep;
            ui.cleanupSwipes = preset?.swipes === true;
            ui.cleanupOptions = null;
            ui.cleanupInput = '';
            renderPanel();
        } else if (id === 'ctb-clean-swipes') {
            ui.cleanupSwipes = target.checked;
            ui.cleanupOptions = null;
            renderPanel();
        } else if (target?.dataset?.cleanupTag !== undefined) {
            const name = target.dataset.cleanupTag;
            ui.cleanupTags = target.checked ? [...ui.cleanupTags, name] : ui.cleanupTags.filter(t => t.toLowerCase() !== name.toLowerCase());
            getRoot().querySelector('.ctb-chosen-tags').innerHTML = renderChosenTags();
        } else if (id === 'ctb-regex' || id === 'ctb-search-tag-enabled') {
            if (id === 'ctb-regex') ui.regex = target.checked;
            else ui.tagEnabled = target.checked;
            resetResults();
            renderPanel();
        }
        else if (id === 'ctb-export-clean') ui.exportClean = target.checked;
        else if (id === 'ctb-export-user') ui.exportIncludeUser = target.checked;
        else if (id === 'ctb-export-name') ui.exportShowName = target.checked;
        else if (id === 'ctb-export-floor') ui.exportShowFloor = target.checked;
        else if (target?.dataset?.exportTag !== undefined) setExportTagSelected(target.dataset.exportTag, target.checked);
        else return false;
        return true;
    }

    async function handleAction(action, data = {}) {
        if (searchSaveState.saving) return true;
        switch (action) {
            case 'save-cleanup-preset': await saveCleanupPreset(); return true;
            case 'delete-cleanup-preset': await deleteCleanupPreset(); return true;
            case 'add-clean-tags': if (prepareCleanupTags()) syncCleanupTags(); return true;
            case 'remove-clean-tag':
                ui.cleanupTags = ui.cleanupTags.filter(tag => tag !== data.tag);
                syncCleanupTags();
                return true;
            case 'scan-clean-tags':
                if (!ui.cleanupOptions && !validCleanupRange()) return true;
                ui.cleanupOptions = ui.cleanupOptions ? null : collectPairedTagOptions(true);
                renderPanel();
                return true;
            case 'preview-cleanup': await previewCleanup(); return true;
            case 'sync-current-user': await stageCurrentUser(); return true;
            case 'jump-floor': jumpToFloor(ui.floor); return true;
            case 'open-bookmark': ui.bookmarkEditing = true; ui.bookmarkName = ui.bookmarkName || (ui.floor !== '' ? `楼层 ${ui.floor}` : ''); renderPanel(); return true;
            case 'cancel-bookmark': ui.bookmarkEditing = false; renderPanel(); return true;
            case 'save-bookmark': saveBookmark(); return true;
            case 'jump-bookmark': jumpToFloor(data.floor); return true;
            case 'remove-bookmark': removeBookmark(Number(data.bookmarkIndex)); return true;
            case 'set-scope':
                if (ui.scope !== data.scope) {
                    ui.scope = data.scope;
                    ui.cleanupOptions = null;
                    resetResults();
                    renderPanel();
                }
                return true;
            case 'remove-extra-blank-lines': if (ui.scope === 'mes') stageTextChanges(collapseExtraBlankLines, '去除多余空行'); return true;
            case 'find': executeSearch(); return true;
            case 'previous-result': selectResult(currentResultIndex - 1); return true;
            case 'next-result': selectResult(currentResultIndex + 1); return true;
            case 'jump-result': await jumpToResult(Number(data.resultIndex)); return true;
            case 'replace-current': replaceCurrent(); return true;
            case 'replace-all': await replaceAll(); return true;
            case 'save-search-changes': await saveSearchChanges(); return true;
            case 'undo': await undoLast(); return true;
            case 'export-txt': exportTXT(); return true;
            case 'export-epub': await exportEPUB(); return true;
            case 'scan-export-tags': scanExportTags(); renderPanel(); return true;
            case 'close-export-tags': ui.exportTagPickerOpen = false; renderPanel(); return true;
            default: return false;
        }
    }

    function handleKeydown(event) {
        if (event.key === 'Enter' && event.target?.id === 'ctb-clean-input') {
            event.preventDefault();
            if (prepareCleanupTags()) syncCleanupTags();
            return true;
        }
        if (event.key !== 'Enter' || !['ctb-query', 'ctb-search-tag'].includes(event.target?.id)) return false;
        event.preventDefault();
        executeSearch();
        return true;
    }

    function onPanelClosed() {
        dirtyChanges.clear();
        ui.cleanupOptions = null;
        resetResults();
        if (lastUndo?.staged) lastUndo = null;
    }

    return {
        tipKey: tab => tab === 'search' && ui.scope !== 'mes' ? ui.scope : tab,
        renderTab: tab => tab === 'export' ? renderExportTab() : renderSearchTab(),
        handleInput,
        handleChange,
        handleAction,
        handleKeydown,
        handleScroll,
        rememberUndo,
        matchesSavedField,
        isSaving: () => searchSaveState.saving,
        onPanelClosed,
        destroy: stopSearchSaveClock,
    };
}
