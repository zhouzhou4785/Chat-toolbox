const key = 'chat_toolbox_worldbook_bindings';
const macroName = 'ctb_persona';
const marker = `{{${macroName}}}`;
const slots = { persona: '人设', family: '家人' };

export function createWorldbookBindings(deps, getEntries, changed, sortRecords) {
    const { getContext, getSettings, saveSettings, saveChat, renderPanel, notify, escapeHTML } = deps;
    let editor;
    let disconnect;
    let prepared;
    let composing = false;
    let revision = 0;

    function currentPersona() {
        return getContext().chatMetadata?.[key]?.persona;
    }

    async function globalBooks() {
        const worldInfo = await import(new URL('scripts/world-info.js', document.baseURI).href);
        return worldInfo.selected_world_info;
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

    function readPersona() {
        if (!prepared || prepared.binding !== currentPersona() || prepared.chat !== currentChat()) return '';
        return formatPersona(prepared.body);
    }

    // 酒馆会在扫描世界书之前读取 {{persona}}，宏本身只能同步返回。
    async function preparePersona() {
        const ticket = ++revision;
        const binding = currentPersona();
        prepared = null;
        if (!binding?.book || !binding.uids?.length) return;
        const chat = currentChat();
        try {
            if (!(await globalBooks()).includes(binding.book) || ticket !== revision) return;
            const data = await getContext().loadWorldInfo(binding.book);
            if (ticket !== revision || binding !== currentPersona() || chat !== currentChat()) return;
            if (!data?.entries) throw new Error('无法读取人设世界书');
            const selected = new Set(binding.uids.map(String));
            const records = Object.entries(data.entries).map(([id, raw]) => ({ uid: String(raw.uid ?? id), raw }));
            prepared = { chat, binding, body: personaBody(records, selected) };
        } catch (error) {
            if (ticket === revision) notify('读取绑定人设失败：' + error.message, 'error');
        }
    }

    function preview(book, records, selected) {
        if (currentPersona()?.book !== book) return null;
        return { text: formatPersona(personaBody(records, selected)), ready: hasMarker() };
    }

    function switches() {
        const bindings = getContext().chatMetadata?.[key];
        if (!bindings) return null;
        const byBook = new Map();
        for (const value of Object.values(bindings)) {
            if (value?.book && Array.isArray(value.uids)) byBook.set(value.book, new Set(value.uids.map(String)));
        }
        return byBook;
    }

    function apply({ globalLore }) {
        const bindings = getContext().chatMetadata?.[key];
        if (!bindings || !globalLore) return;
        const { persona, family } = bindings;
        const enabled = family && new Set(family.uids.map(String));
        for (const entry of globalLore) {
            if (persona && entry.world === persona.book) entry.disable = true;
            else if (family && entry.world === family.book) entry.disable = !enabled.has(String(entry.uid));
        }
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
            [eventTypes.GENERATION_AFTER_COMMANDS, preparePersona],
            [eventTypes.WORLDINFO_UPDATED, name => name === currentPersona()?.book && preparePersona()],
            [eventTypes.CHAT_CHANGED, () => {
                editor = null;
                changed();
                return preparePersona();
            }],
        ];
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

    async function open() {
        if (!disconnect) return notify('酒馆未提供世界书加载事件，无法使用聊天绑定', 'warning');
        const chat = currentChat();
        if (!chat || !getContext().chatMetadata) return notify('请先打开一份聊天记录', 'warning');
        const books = await globalBooks();
        if (chat !== currentChat()) return;
        const saved = getContext().chatMetadata[key];
        const defaults = getSettings().bindingBooks;
        const rows = Object.entries(slots).map(([slot, title]) => {
            const binding = saved?.[slot];
            return { slot, title, book: binding?.book || defaults?.[slot] || '',
                active: Boolean(binding), selected: new Set(binding?.uids || []) };
        });
        editor = { chat, rows, books: [...new Set(books)] };
        renderPanel();
    }

    async function readSwitches() {
        const draft = editor;
        const rows = draft.rows.filter(row => row.book);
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
        if (getContext().isGenerating()) return notify('请等本轮生成结束后再保存绑定', 'info');
        const metadata = getContext().chatMetadata;
        const previous = metadata[key];
        const bindings = {};
        for (const row of draft.rows) {
            if (unbind || !row.active) continue;
            if (!row.book) return notify('请选择' + row.title + '世界书', 'warning');
            if (!draft.books.includes(row.book)) return notify('请先在酒馆全局启用“' + row.book + '”', 'warning');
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
        if (!unbind && draft.rows.some(row => row.book !== (getSettings().bindingBooks?.[row.slot] || ''))) {
            getSettings().bindingBooks = Object.fromEntries(draft.rows.map(row => [row.slot, row.book]));
            saveSettings();
        }
        editor = null;
        changed();
        if (bindings.persona?.uids.length && !hasMarker()) {
            return notify('绑定已保存。请在「聊天绑定」点“插入人设宏”，否则人设不会发送。', 'warning');
        }
        notify(metadata[key] ? '已保存本聊天的绑定' : '已恢复全局开关', 'success');
    }

    function render() {
        if (editor && editor.chat !== currentChat()) editor = null;
        if (!editor) return '';
        if (editor.pick) return renderPicker(editor.pick);
        const { books, rows, busy, chat } = editor;
        return `<section class="ctb-bindings">
          <div class="ctb-inline"><button class="ctb-button" type="button" data-action="binding-back">返回</button><strong>聊天绑定</strong>${deps.infoButton('worldbook-binding')}<span>${escapeHTML(chat)}</span></div>
          ${rows.map(row => `<div class="ctb-binding" data-slot="${row.slot}">
            <div class="ctb-inline">
            <label class="ctb-check"><input type="checkbox" aria-label="绑定${row.title}" data-book-slot="${row.slot}" ${row.active ? 'checked' : ''} ${!row.book || busy ? 'disabled' : ''}>${row.title}</label>
            <select class="ctb-input" aria-label="${row.title}世界书" data-book-slot="${row.slot}" ${busy ? 'disabled' : ''}>
              <option value="">选择世界书</option>${books.map(book => `<option value="${escapeHTML(book)}"${row.book === book ? ' selected' : ''}>${escapeHTML(book)}</option>`).join('')}
            </select>
            <button type="button" class="ctb-button" aria-label="选择${row.title}条目" data-action="binding-pick" data-slot="${row.slot}" ${!row.book || busy ? 'disabled' : ''}><span>${row.active ? '已选 ' + row.selected.size + ' 条' : '选择条目'}</span> ›</button></div>
          </div>`).join('')}
          ${rows[0].book && !hasMarker() ? `<div class="ctb-inline ctb-binding-setup">
              <span>在当前用户的 Persona Description 末尾添加 <code>${marker}</code></span>
              <button type="button" class="ctb-button" data-action="binding-insert">插入人设宏</button>
          </div>` : ''}
          <div class="ctb-inline ctb-bind-footer"><button type="button" class="ctb-button" data-action="binding-read" ${busy ? 'disabled' : ''}>读取当前开关</button>${getContext().chatMetadata[key] ? '<button type="button" class="ctb-button" data-action="binding-remove">解除绑定</button>' : ''}<button type="button" class="ctb-button ctb-save" data-action="binding-save" ${busy ? 'disabled' : ''}>${busy ? '处理中…' : '保存绑定'}</button></div>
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
        if (target.type === 'checkbox') {
            row.active = target.checked;
            return renderPanel();
        }
        row.book = target.value;
        row.active = false;
        row.selected.clear();
        row.entries = null;
        renderPanel();
    }

    async function act(action, data) {
        try {
            if (action === 'binding-open') return await open();
            if (!editor || editor.busy || editor.chat !== currentChat()) return;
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
            if (action === 'binding-back') { editor = null; renderPanel(); }
        } catch (error) {
            notify('聊天绑定：' + error.message, 'error');
        }
    }

    return { render, change, act, switches, preview, bindEvents, reset: () => { editor = null; }, destroy: () => disconnect?.() };
}
