const key = 'chat_toolbox_worldbook_bindings';
const slots = { persona: '人设', family: '家人' };

export function createWorldbookBindings(deps, getEntries, changed) {
    const { getContext, getSettings, saveSettings, saveChat, renderPanel, notify, escapeHTML } = deps;
    let editor;
    let disconnect;

    function switches() {
        const bindings = getContext().chatMetadata?.[key];
        if (!bindings) return null;
        const byBook = new Map();
        for (const value of Object.values(bindings)) {
            if (value?.book && Array.isArray(value.uids)) byBook.set(value.book, new Set(value.uids));
        }
        return byBook;
    }

    function apply({ globalLore }) {
        const books = switches();
        if (!books || !globalLore) return;
        for (const entry of globalLore) {
            const selected = books.get(entry.world);
            if (selected) entry.disable = !selected.has(String(entry.uid));
        }
    }

    function bindEvents() {
        const { eventSource, eventTypes } = getContext();
        if (!eventSource?.on || !eventTypes?.WORLDINFO_ENTRIES_LOADED) return;
        const reset = () => {
            editor = null;
            changed();
        };
        eventSource.on(eventTypes.WORLDINFO_ENTRIES_LOADED, apply);
        eventSource.on(eventTypes.CHAT_CHANGED, reset);
        disconnect = () => {
            eventSource.off(eventTypes.WORLDINFO_ENTRIES_LOADED, apply);
            eventSource.off(eventTypes.CHAT_CHANGED, reset);
        };
    }

    function currentChat() {
        const context = getContext();
        return context.getCurrentChatId?.() ?? context.chatId;
    }

    async function open() {
        if (!disconnect) return notify('酒馆未提供世界书加载事件，无法使用聊天绑定', 'warning');
        const chat = currentChat();
        if (!chat || !getContext().chatMetadata) return notify('请先打开一份聊天记录', 'warning');
        const { selected_world_info: books } = await import(new URL('scripts/world-info.js', document.baseURI).href);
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
        if (editor !== draft) return;
        if (!unbind && draft.rows.some(row => row.book !== (getSettings().bindingBooks?.[row.slot] || ''))) {
            getSettings().bindingBooks = Object.fromEntries(draft.rows.map(row => [row.slot, row.book]));
            saveSettings();
        }
        editor = null;
        changed();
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

    return { render, change, act, switches, bindEvents, reset: () => { editor = null; }, destroy: () => disconnect?.() };
}
