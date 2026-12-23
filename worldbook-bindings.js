const key = 'chat_toolbox_worldbook_bindings';
const macroName = 'ctb_persona';
const marker = `{{${macroName}}}`;
const slots = { persona: '人设', family: '家人' };

export function worldInfoModule() {
    return import(new URL('scripts/world-info.js', document.baseURI).href);
}

export function createWorldbookBindings(deps, getEntries, changed, sortRecords, scanWorldbook) {
    const { getContext, getSettings, saveSettings, saveChat, renderPanel, notify, escapeHTML } = deps;
    let editor;
    let disconnect;
    let prepared;
    let pendingRound;
    let lastRound;
    const familySources = new WeakMap();
    let composing = false;
    let revision = 0;

    function currentBinding(slot) {
        const binding = getContext().chatMetadata?.[key]?.[slot];
        // 不同书可能有相同的 UID，换书后不能沿用旧书的选择。
        return binding?.book && binding.book === getSettings().bindingBooks?.[slot] ? binding : null;
    }

    let worldInfo;
    async function globalBooks() {
        worldInfo ??= await worldInfoModule();
        return worldInfo.selected_world_info;
    }

    function activeBinding(slot) {
        const saved = currentBinding(slot);
        return saved && worldInfo?.selected_world_info.includes(saved.book) ? saved : null;
    }

    function personaBody(records, selected) {
        return sortRecords(records.filter(record => selected.has(record.uid)))
            .map(record => String(record.raw.content ?? '').trim())
            .filter(Boolean).join('\n');
    }

    function formatPersona(body) {
        if (!body || composing) return '';
        composing = true;
        try {
            const context = getContext();
            const content = body.includes('{{') ? context.substituteParams(body, { replaceCharacterCard: false }) : body;
            return content.trim() ? `## ${context.name1}\n\n${content}` : '';
        } finally {
            composing = false;
        }
    }

    function sameBinding(a, b) {
        return a === b || (a?.book && a.book === b?.book && a.uids.length === b.uids.length
            && a.uids.every((uid, i) => uid === b.uids[i]));
    }

    function readPersona() {
        if (!prepared || !sameBinding(prepared.binding, activeBinding('persona')) || prepared.chat !== currentChat()) return '';
        return formatPersona(prepared.body);
    }

    // 酒馆会在扫描世界书之前读取 {{persona}}，宏本身只能同步返回。
    async function preparePersona(updated) {
        const ticket = ++revision;
        const binding = currentBinding('persona');
        prepared = null;
        if (!binding && !currentBinding('family')) return;
        const chat = currentChat();
        try {
            if (!worldInfo) await globalBooks();
            if (!binding?.uids?.length || ticket !== revision || !worldInfo.selected_world_info.includes(binding.book)) return;
            const data = updated ?? await getContext().loadWorldInfo(binding.book);
            if (ticket !== revision || !sameBinding(binding, currentBinding('persona')) || chat !== currentChat()) return;
            if (!data?.entries) throw new Error('无法读取人设世界书');
            const selected = new Set(binding.uids.map(String));
            const records = Object.entries(data.entries).map(([id, raw]) => ({ uid: String(raw.uid ?? id), raw }));
            prepared = { chat, binding, body: personaBody(records, selected) };
        } catch (error) {
            if (ticket === revision) notify('读取绑定人设失败：' + error.message, 'error');
        }
    }

    function preview(book, records, selected) {
        if (activeBinding('persona')?.book !== book) return null;
        return { text: formatPersona(personaBody(records, selected)), ready: hasMarker() };
    }

    function switches() {
        const byBook = new Map();
        for (const slot of Object.keys(slots)) {
            const value = activeBinding(slot);
            if (value?.book && Array.isArray(value.uids)) byBook.set(value.book, new Set(value.uids.map(String)));
        }
        return byBook;
    }

    function apply({ globalLore }) {
        const persona = activeBinding('persona');
        const family = activeBinding('family');
        if ((!persona && !family) || !globalLore) return;
        const enabled = family && new Set(family.uids.map(String));
        for (const entry of globalLore) {
            if (persona && entry.world === persona.book) entry.disable = true;
            else if (family && entry.world === family.book) entry.disable = !enabled.has(String(entry.uid));
        }
    }

    function familyBlock(contents) {
        const body = contents.map(text => String(text ?? '').trim()).filter(Boolean).join('\n');
        if (!body) return '';
        const tag = getContext().name1 + '的熟人';
        return `<${tag}>\n${body}\n</${tag}>`;
    }

    // 酒馆每轮递归都会发出扫描事件；只改最后一轮用于组装提示词的 Map。
    async function combineFamily({ state, activated }) {
        const family = activeBinding('family');
        const entries = activated?.entries;
        if (!family || !entries?.size) return;
        if (state.next) {
            const { world_info_max_recursion_steps: limit } = await worldInfoModule();
            if (!limit || state.loopCount < limit || family !== activeBinding('family')) return;
        }
        const selected = new Set(family.uids.map(String));
        const matches = [];
        for (const [id, raw] of entries) {
            if (raw.world !== family.book) continue;
            entries.delete(id);
            const uid = String(raw.uid);
            if (selected.has(uid)) matches.push({ id, uid, raw });
        }
        if (!matches.length) return;
        const ordered = sortRecords(matches);
        const content = familyBlock(ordered.map(item => item.raw.content));
        if (!content) return;
        const first = ordered[0];
        const combined = { ...first.raw, position: 1, order: 300, content };
        if (pendingRound) familySources.set(combined, ordered.map(deps.entryLabel));
        entries.set(first.id, combined);
    }

    // 扫描也会用于预览。只在真实生成组装完成时替换记录，且不保留正文。
    function startRound(type, _, dryRun) {
        if (!dryRun) {
            pendingRound = type === 'quiet' || type === 'impersonate' ? null : { chat: currentChat(), books: new Map() };
        }
        return preparePersona();
    }

    function activated(entries) {
        if (!pendingRound || pendingRound.chat !== currentChat()) return;
        for (const raw of entries) {
            const names = familySources.get(raw);
            const book = raw.world;
            if (!pendingRound.books.has(book)) pendingRound.books.set(book, []);
            const list = pendingRound.books.get(book);
            if (names) list.push(...names);
            else list.push(deps.entryLabel({ raw, uid: raw.uid }));
        }
    }

    function finishRound(_, dryRun) {
        if (dryRun || !pendingRound) return;
        if (pendingRound.chat === currentChat()) lastRound = pendingRound;
        pendingRound = null;
    }

    function chatRestored() {
        lastRound = pendingRound = null;
        editor = null;
        changed();
        return preparePersona();
    }

    function bindEvents() {
        const context = getContext();
        const { eventSource, eventTypes, macros } = context;
        if (!eventSource?.on || !eventTypes?.WORLDINFO_ENTRIES_LOADED) return;
        const modern = macros?.register && (context.powerUserSettings?.experimental_macro_engine || !context.registerMacro);
        const description = '当前聊天绑定的人设条目';
        if (modern) macros.register(macroName, { handler: readPersona, description });
        else if (context.registerMacro) context.registerMacro(macroName, readPersona, description);
        else return;
        const events = [
            [eventTypes.WORLDINFO_ENTRIES_LOADED, apply],
            [eventTypes.WORLDINFO_SCAN_DONE, combineFamily],
            [eventTypes.GENERATION_AFTER_COMMANDS, startRound],
            [eventTypes.WORLD_INFO_ACTIVATED, activated],
            [eventTypes.GENERATE_AFTER_DATA, finishRound],
            [eventTypes.GENERATION_STOPPED, () => { pendingRound = null; }],
            [eventTypes.WORLDINFO_UPDATED, (name, data) => name === currentBinding('persona')?.book && preparePersona(data)],
            [eventTypes.CHAT_CHANGED, chatRestored],
        ].filter(([type]) => type);
        for (const [type, handler] of events) eventSource.on(type, handler);
        preparePersona();
        disconnect = () => {
            ++revision;
            prepared = null;
            for (const [type, handler] of events) eventSource.off(type, handler);
            if (modern) macros.registry.unregisterMacro(macroName);
            else context.unregisterMacro(macroName);
        };
    }

    function hasMarker() {
        return getContext().powerUserSettings?.persona_description?.toLowerCase().includes(marker);
    }

    function insertMarker() {
        const field = document.getElementById('persona_description');
        if (!field) return notify('请在酒馆的 Persona Description 中手动填入 ' + marker, 'info');
        if (!hasMarker() && !field.value.toLowerCase().includes(marker)) {
            const original = field.value || getContext().powerUserSettings?.persona_description || '';
            field.value = original.trim() ? original + '\n\n' + marker : marker;
            field.dispatchEvent(new Event('input', { bubbles: true }));
        }
        renderPanel();
    }

    function currentChat() {
        const context = getContext();
        return context.getCurrentChatId?.() ?? context.chatId;
    }

    function bindingRow(slot, books) {
        const book = getSettings().bindingBooks?.[slot] || '';
        const binding = currentBinding(slot);
        return { slot, title: slots[slot], book, available: books.includes(book), active: !!binding, selected: new Set(binding?.uids || []) };
    }

    async function open() {
        if (!disconnect) return notify('酒馆未提供世界书加载事件，无法使用聊天绑定', 'warning');
        const chat = currentChat();
        if (!chat || !getContext().chatMetadata) return notify('请先打开一份聊天记录', 'warning');
        const books = await globalBooks();
        if (chat !== currentChat()) return;
        const rows = Object.keys(slots).map(slot => bindingRow(slot, books));
        editor = { chat, rows, books: [...new Set(books)] };
        if (!rows.some(row => row.book)) editor.setup = {};
        renderPanel();
    }

    function saveBooks() {
        const settings = getSettings();
        const previous = settings.bindingBooks;
        const names = editor.setup;
        if (!names.persona && !names.family) return notify('请至少选择一本世界书', 'info');
        if (names.persona && names.persona === names.family) return notify('人设和家人请选择不同的世界书', 'warning');
        settings.bindingBooks = names;
        if (!saveSettings()) {
            settings.bindingBooks = previous;
            return;
        }
        editor.rows = editor.rows.map(row => row.book === (names[row.slot] || '') ? row : bindingRow(row.slot, editor.books));
        editor.setup = null;
        changed();
        return preparePersona();
    }

    function renderBookSetup() {
        const { rows, books, setup } = editor;
        return `<section class="ctb-bindings">
            <div class="ctb-inline"><button type="button" class="ctb-button" data-action="binding-back">返回</button><strong>全局用书</strong></div>
            ${rows.map(({ slot, title }) => `<label class="ctb-inline ctb-bind-book"><strong>${title}</strong>
                <select class="ctb-input" aria-label="${title}世界书" data-book-slot="${slot}">
                    <option value="">选择世界书</option>
                ${setup[slot] && !books.includes(setup[slot]) ? `<option disabled selected value="${escapeHTML(setup[slot])}">${escapeHTML(setup[slot])}（未启用）</option>` : ''}
                ${books.map(book => `<option value="${escapeHTML(book)}"${setup[slot] === book ? ' selected' : ''}>${escapeHTML(book)}</option>`).join('')}
                </select></label>`).join('')}
            <div class="ctb-inline"><button type="button" class="ctb-button ctb-save" data-action="binding-books-save">保存用书</button></div>
        </section>`;
    }

    async function readSwitches() {
        const draft = editor;
        const rows = draft.rows.filter(row => row.available);
        if (!rows.length) return notify('请先选择世界书', 'info');
        if (new Set(rows.map(row => row.book)).size !== rows.length) return notify('人设和家人请选择不同的世界书', 'warning');
        draft.busy = true;
        renderPanel();
        try {
            const lists = await Promise.all(rows.map(row => getEntries(row.book)));
            if (draft !== editor || draft.chat !== currentChat()) return;
            rows.forEach((row, i) => {
                row.active = true;
                row.entries = lists[i];
                row.selected = new Set(row.entries.filter(entry => entry.enabled).map(entry => entry.uid));
            });
        } finally {
            draft.busy = false;
            renderPanel();
        }
    }

    async function pick(row) {
        const draft = editor;
        draft.busy = true;
        try {
            row.entries ??= await getEntries(row.book);
            if (editor !== draft) return;
            if (!row.active) row.selected = new Set(row.entries.filter(entry => entry.enabled).map(entry => entry.uid));
            row.active = true;
            draft.pick = row;
        } finally {
            draft.busy = false;
            renderPanel();
        }
    }

    function renderPicker(row) {
        return `<div class="ctb-inline ctb-binding-actions">
            <strong>${row.title}</strong><span data-bind-count>已选 ${row.selected.size} 条</span>
            <button class="ctb-button" type="button" data-action="binding-none">全关</button>
            <button class="ctb-button ctb-primary" type="button" data-action="binding-done">完成</button>
        </div>
        <div class="ctb-binding-list" data-ctb-scroll-key="binding-${row.slot}">
            ${row.entries.map(entry => `<label><input type="checkbox" data-pick-uid="${escapeHTML(entry.uid)}"${row.selected.has(entry.uid) ? ' checked' : ''}><span>${escapeHTML(entry.label)}</span></label>`).join('') || '没有条目'}
        </div>`;
    }

    async function save(unbind = false) {
        const draft = editor;
        if (deps.isHostGenerationBusy()) return notify('请等本轮生成结束后再保存绑定', 'info');
        const metadata = getContext().chatMetadata;
        const previous = metadata[key];
        const bindings = {};
        for (const row of draft.rows) {
            if (unbind || !row.active) continue;
            if (!row.available) {
                // 停用不是解绑，保存另一栏时保留当前聊天的原选择。
                if (previous?.[row.slot]?.book === row.book) bindings[row.slot] = previous[row.slot];
                continue;
            }
            bindings[row.slot] = { book: row.book, uids: [...row.selected] };
        }
        if (bindings.persona && bindings.persona.book === bindings.family?.book) return notify('人设和家人请选择不同的世界书', 'warning');
        draft.busy = true;
        renderPanel();
        if (Object.keys(bindings).length) metadata[key] = bindings;
        else delete metadata[key];
        if (!await saveChat()) {
            if (previous) metadata[key] = previous;
            else delete metadata[key];
            draft.busy = false;
            renderPanel();
            return notify('聊天保存失败，请重试', 'error');
        }
        await preparePersona();
        if (editor !== draft) return;
        editor = null;
        changed();
        if (bindings.persona?.uids.length && draft.books.includes(bindings.persona.book) && !hasMarker()) {
            return notify('绑定已保存。请在「聊天绑定」点“插入人设宏”，否则人设不会发送。', 'warning');
        }
        notify(metadata[key] ? '已保存本聊天的绑定' : '已恢复全局开关', 'success');
    }

    async function toggleAssembly() {
        const draft = editor;
        if (draft.assembly) {
            draft.assembly = null;
            return renderPanel();
        }
        const active = draft.rows.filter(row => row.active && row.available);
        if (active.length === 2 && active[0].book === active[1].book) return notify('人设和家人请选择不同的世界书', 'warning');
        const isCurrent = () => editor === draft && draft.chat === currentChat();
        draft.busy = true;
        renderPanel();
        try {
            const assembly = [];
            for (const row of active) {
                const persona = row.slot === 'persona';
                const title = persona ? '人设 · 用户描述' : '家人 · 角色定义后 300 · 最近 2 层模拟';
                let text = '';
                let note = '';
                if (row.selected.size) {
                    const records = await getEntries(row.book);
                    if (!isCurrent()) return;
                    if (persona) {
                        text = formatPersona(personaBody(records, row.selected));
                        if (!hasMarker()) note = '请先插入人设宏';
                    } else {
                        const result = await scanWorldbook(records, row.selected, isCurrent);
                        if (!isCurrent() || !result) return;
                        text = familyBlock(result.triggered.map(item => item.content));
                        if (result.templateFailures) note = '部分 EJS 无法预览';
                    }
                }
                assembly.push({ slot: row.slot, title, text, note });
            }
            draft.assembly = assembly;
        } finally {
            draft.busy = false;
            if (isCurrent()) renderPanel();
        }
    }

    function renderAssembly({ slot, title, text, note }) {
        return `<div class="ctb-worldbook-simulation" data-assembly="${slot}">
            <div class="ctb-worldbook-simulation-head"><strong>${title}</strong><span>${deps.countNonWhitespaceCharacters(text)} 字</span></div>
            ${note ? `<span class="ctb-hint">${note}</span>` : ''}
            <div class="ctb-worldbook-simulation-content">${escapeHTML(text || (slot === 'persona' ? '人设宏为空' : '未命中，不发送'))}</div>
        </div>`;
    }

    function render() {
        if (editor && editor.chat !== currentChat()) editor = null;
        if (!editor) return '';
        if (editor.setup) return renderBookSetup();
        if (editor.pick) return renderPicker(editor.pick);
        const { rows, busy, chat, assembly } = editor;
        return `<section class="ctb-bindings">
          <div class="ctb-inline ctb-binding-head">
            <button class="ctb-button" type="button" data-action="binding-back">返回</button>
            <strong>聊天绑定</strong><span>${escapeHTML(chat)}</span>
            <button class="ctb-button" type="button" data-action="binding-books" aria-label="更换用书" title="更换用书">更换用书</button>
            <button class="ctb-button ctb-primary-soft" type="button" data-action="binding-assembly" aria-expanded="${Boolean(assembly)}" ${busy || !rows.some(row => row.active && row.available) ? 'disabled' : ''}>${assembly ? '收起预览' : '组装预览'}</button>
          </div>
          ${rows.filter(row => row.book).map(row => `<div class="ctb-binding${row.available ? '' : ' is-unavailable'}" data-slot="${row.slot}">
            <div class="ctb-inline">
            <label class="ctb-check"><input type="checkbox" aria-label="绑定${row.title}" data-book-slot="${row.slot}" ${row.active ? 'checked' : ''} ${!row.available || busy ? 'disabled' : ''}>${row.title}</label>
            <span class="ctb-binding-name" title="${escapeHTML(row.book)}">${escapeHTML(row.book)}</span>
            <button type="button" class="ctb-button" aria-label="选择${row.title}条目" data-action="binding-pick" data-slot="${row.slot}" ${!row.available || busy ? 'disabled' : ''}><span>${!row.available ? '未启用' : row.active ? '已选 ' + row.selected.size + ' 条' : '选择条目'}</span>${row.available ? ' ›' : ''}</button></div>
          </div>`).join('')}
          ${rows[0].available && !hasMarker() ? `<div class="ctb-inline ctb-binding-setup">
              <span>在当前用户的 Persona Description 末尾添加 <code>${marker}</code></span>
              <button type="button" class="ctb-button" data-action="binding-insert">插入人设宏</button>
          </div>` : ''}
          ${assembly ? assembly.map(renderAssembly).join('') : ''}
          <div class="ctb-inline ctb-bind-footer"><button type="button" class="ctb-button" data-action="binding-read" ${busy || !rows.some(row => row.available) ? 'disabled' : ''}>读取当前开关</button>${getContext().chatMetadata[key] ? '<button type="button" class="ctb-button" data-action="binding-remove">解除绑定</button>' : ''}<button type="button" class="ctb-button ctb-save" data-action="binding-save" ${busy ? 'disabled' : ''}>${busy ? '处理中…' : '保存绑定'}</button></div>
        </section>`;
    }

    function change(target) {
        if (editor?.pick && target.dataset.pickUid != null) {
            const set = editor.pick.selected;
            if (target.checked) set.add(target.dataset.pickUid);
            else set.delete(target.dataset.pickUid);
            deps.getRoot().querySelector('[data-bind-count]').textContent = '已选 ' + set.size + ' 条';
            return;
        }
        const row = editor?.rows.find(row => row.slot === target.dataset?.bookSlot);
        if (!row || editor.busy) return;
        editor.assembly = null;
        if (editor.setup) editor.setup[row.slot] = target.value;
        else {
            row.active = target.checked;
            renderPanel();
        }
    }

    async function act(action, data) {
        try {
            if (action === 'binding-open') return await open();
            if (!editor || editor.busy || editor.chat !== currentChat()) return;
            if (action === 'binding-assembly') return await toggleAssembly();
            editor.assembly = null;
            if (action === 'binding-insert') return insertMarker();
            if (action === 'binding-pick') return await pick(editor.rows.find(row => row.slot === data.slot));
            if (action === 'binding-none') { editor.pick.selected.clear(); renderPanel(); }
            if (action === 'binding-done') { editor.pick = null; renderPanel(); }
            if (action === 'binding-remove') {
                const draft = editor;
                const ok = await deps.requestDialog({ title: '解除聊天绑定', message: '本聊天的人设和家人将恢复使用全局开关。', confirmLabel: '确认解除' });
                if (ok && draft === editor && draft.chat === currentChat()) await save(true);
                return;
            }
            if (action === 'binding-read') return await readSwitches();
            if (action === 'binding-save') return await save();
            if (action === 'binding-books') {
                editor.setup = Object.fromEntries(editor.rows.map(row => [row.slot, row.book]));
                return renderPanel();
            }
            if (action === 'binding-books-save') return await saveBooks();
            if (action === 'binding-back') {
                if (editor.setup && editor.rows.some(row => row.book)) editor.setup = null;
                else editor = null;
                renderPanel();
            }
        } catch (error) {
            notify('聊天绑定：' + error.message, 'error');
        }
    }

    return { chatRestored, tipKey: () => editor?.setup ? 'bookSetup' : editor ? 'binding' : null, render, change, act, switches, preview, lastTriggers: () => lastRound?.chat === currentChat() ? lastRound?.books : null, bindEvents, reset: () => { editor = null; }, destroy: () => disconnect?.() };
}
