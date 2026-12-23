function lcsMatches(left, right) {
    const prefix = [];
    const suffix = [];
    let start = 0;
    let leftEnd = left.length;
    let rightEnd = right.length;
    while (start < leftEnd && start < rightEnd && left[start] === right[start]) {
        prefix.push([start, start]);
        start += 1;
    }
    while (leftEnd > start && rightEnd > start && left[leftEnd - 1] === right[rightEnd - 1]) {
        suffix.push([--leftEnd, --rightEnd]);
    }
    suffix.reverse();
    left = left.slice(start, leftEnd);
    right = right.slice(start, rightEnd);
    const rows = left.length + 1;
    const columns = right.length + 1;
    if (!left.length || !right.length || rows * columns > 180000) return prefix.concat(suffix);
    const table = new Uint16Array(rows * columns);
    for (let i = left.length - 1; i >= 0; i -= 1) {
        const row = i * columns;
        for (let j = right.length - 1; j >= 0; j -= 1) {
            const cell = row + j;
            table[cell] = left[i] === right[j]
                ? table[cell + columns + 1] + 1
                : Math.max(table[cell + columns], table[cell + 1]);
        }
    }
    const matches = prefix;
    let i = 0;
    let j = 0;
    while (i < left.length && j < right.length) {
        if (left[i] === right[j]) {
            matches.push([i + start, j + start]);
            i += 1;
            j += 1;
        } else if (table[(i + 1) * columns + j] >= table[i * columns + j + 1]) {
            i += 1;
        } else {
            j += 1;
        }
    }
    return matches.concat(suffix);
}

function structuredPromptLine(value) {
    const text = String(value || '');
    return /<%|{{|<\/?[a-z][^>]*>|^\s*[\[{]|=>|^\s*(?:const|let|var|function|class)\b/i.test(text);
}

function sentenceUnits(value) {
    const text = String(value || '');
    const parts = text.match(/.*?(?:[。！？!?；;]+|$)/g)?.filter(Boolean) || [];
    return parts.length > 1 ? parts : [text];
}

function marked(value, different, escapeHTML) {
    const text = escapeHTML(String(value ?? ''));
    return different ? `<mark class="ctb-compare-difference">${text || '&nbsp;'}</mark>` : text;
}

export function editorText(value) {
    return String(value ?? '').replace(/\r\n?/g, '\n');
}

export function normalizeComparableText(value) {
    return editorText(value)
        .split('\n')
        .map((line) => line.replace(/[ \t]+$/g, ''))
        .join('\n')
        .replace(/^\n+|\n+$/g, '');
}

function renderSentencePair(leftLine, rightLine, escapeHTML) {
    if (leftLine === rightLine) return { left: escapeHTML(leftLine), right: escapeHTML(rightLine) };
    if (structuredPromptLine(leftLine) || structuredPromptLine(rightLine)) {
        return { left: marked(leftLine, true, escapeHTML), right: marked(rightLine, true, escapeHTML) };
    }
    const left = sentenceUnits(leftLine);
    const right = sentenceUnits(rightLine);
    if (left.length === 1 && right.length === 1) {
        return { left: marked(leftLine, true, escapeHTML), right: marked(rightLine, true, escapeHTML) };
    }
    const matches = lcsMatches(left, right);
    const leftSame = new Set(matches.map(([index]) => index));
    const rightSame = new Set(matches.map(([, index]) => index));
    return {
        left: left.map((value, index) => marked(value, !leftSame.has(index), escapeHTML)).join(''),
        right: right.map((value, index) => marked(value, !rightSame.has(index), escapeHTML)).join(''),
    };
}

/**
 * Render a two-sided prompt comparison. Lines are aligned first; changed prose
 * lines are then compared by sentence. Structured template/code lines stay
 * intact and are highlighted as a whole.
 */
export function renderTextDifference(leftValue, rightValue, escapeHTML, align = true) {
    // 输入框的高亮层必须保留实际换行，不能为了左右对齐补行。
    const lines = value => (align ? normalizeComparableText(value) : editorText(value)).split('\n');
    const left = lines(leftValue);
    const right = lines(rightValue);
    const matches = lcsMatches(left, right);
    const leftHtml = [];
    const rightHtml = [];
    let leftIndex = 0;
    let rightIndex = 0;
    const appendChangedBlock = (leftEnd, rightEnd) => {
        const count = Math.max(leftEnd - leftIndex, rightEnd - rightIndex);
        for (let offset = 0; offset < count; offset += 1) {
            const hasLeft = leftIndex + offset < leftEnd;
            const hasRight = rightIndex + offset < rightEnd;
            if (hasLeft && hasRight) {
                const pair = renderSentencePair(left[leftIndex + offset], right[rightIndex + offset], escapeHTML);
                leftHtml.push(pair.left);
                rightHtml.push(pair.right);
            } else {
                if (hasLeft || align) leftHtml.push(hasLeft ? marked(left[leftIndex + offset], true, escapeHTML) : '');
                if (hasRight || align) rightHtml.push(hasRight ? marked(right[rightIndex + offset], true, escapeHTML) : '');
            }
        }
        leftIndex = leftEnd;
        rightIndex = rightEnd;
    };
    for (const [nextLeft, nextRight] of matches) {
        appendChangedBlock(nextLeft, nextRight);
        leftHtml.push(escapeHTML(left[nextLeft]));
        rightHtml.push(escapeHTML(right[nextRight]));
        leftIndex = nextLeft + 1;
        rightIndex = nextRight + 1;
    }
    appendChangedBlock(left.length, right.length);
    return { left: leftHtml.join('\n'), right: rightHtml.join('\n') };
}

export function renderTextEditor(id, value, escapeHTML) {
    const zoom = id === 'ctb-zoom-content';
    return `<div class="ctb-edit">
        <div class="ctb-inline ctb-edit-head">
            <label for="${id}">${zoom ? '放大编辑' : '条目内容'}</label>
            <label class="ctb-check"><input type="checkbox" data-edit-toggle>对照</label>
            <button type="button" class="ctb-button" data-edit-restore hidden>恢复原文</button>
            ${zoom ? '' : `<button type="button" class="ctb-expand-edit" data-expand-edit aria-label="放大编辑" title="放大编辑">
                <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 8V3h5m4 0h5v5m0 4v5h-5m-4 0H3v-5"/></svg>
            </button>`}
        </div>
        <div class="ctb-edit-columns">
            <details open hidden><summary>原文 <small></small></summary><div class="ctb-edit-old"></div></details>
            <div class="ctb-edit-new">
                <div class="ctb-edit-caption" hidden>修改后 <small></small></div>
                <div class="ctb-edit-stack">
                    <div class="ctb-edit-mark" aria-hidden="true"></div>
                    <textarea class="ctb-input" id="${id}">\n${escapeHTML(value)}</textarea>
                </div>
            </div>
        </div>
    </div>`;
}

function expandEditor(button, escapeHTML, count) {
    const box = button.closest('.ctb-edit');
    const source = box.querySelector('textarea');
    const dialog = document.createElement('dialog');
    dialog.className = 'ctb-zoom';
    dialog.setAttribute('aria-label', '放大编辑');
    dialog.innerHTML = renderTextEditor('ctb-zoom-content', source.value, escapeHTML) + `
        <div class="ctb-inline ctb-zoom-actions">
            <span></span>
            <button type="button" class="ctb-button" data-zoom-cancel>取消</button>
            <button type="button" class="ctb-button ctb-primary" data-zoom-ok>确定</button>
        </div>`;
    const area = dialog.querySelector('textarea');
    const counter = dialog.querySelector('.ctb-zoom-actions span');
    const updateCount = () => { counter.textContent = count(area.value) + ' 字'; };
    const viewport = window.visualViewport;
    const fit = () => {
        dialog.style.setProperty('--ctb-vh', viewport.height + 'px');
        dialog.style.setProperty('--ctb-top', viewport.offsetTop + 'px');
    };
    dialog.querySelector('[data-zoom-cancel]').onclick = () => dialog.close();
    dialog.querySelector('[data-zoom-ok]').onclick = () => {
        if (source.isConnected && source.value !== area.value) {
            const top = source.scrollTop;
            source.value = area.value;
            source.setSelectionRange(area.selectionStart, area.selectionEnd);
            source.scrollTop = top;
            source.dispatchEvent(new Event('input', { bubbles: true }));
        }
        dialog.close();
    };
    dialog.onclose = () => {
        viewport?.removeEventListener('resize', fit);
        viewport?.removeEventListener('scroll', fit);
        dialog.remove();
    };
    area.addEventListener('input', updateCount);
    updateCount();
    button.closest('.ctb-card').appendChild(dialog);
    if (viewport) {
        fit();
        viewport.addEventListener('resize', fit);
        viewport.addEventListener('scroll', fit);
    }
    area.autofocus = true;
    dialog.showModal();
    if (box.querySelector('[data-edit-toggle]').checked) {
        dialog.querySelector('[data-edit-toggle]').click();
        dialog.querySelector('details').open = box.querySelector('details').open;
    }
    area.focus({ preventScroll: true });
    area.setSelectionRange(source.selectionStart, source.selectionEnd);
    area.scrollTop = source.scrollTop;
}

export function bindTextComparison(root, getOriginal, escapeHTML, count) {
    root.addEventListener('click', event => {
        const button = event.target.closest('[data-expand-edit]');
        if (button) expandEditor(button, escapeHTML, count);
    });
    root.addEventListener('change', event => {
        const toggle = event.target;
        if (!toggle.matches('[data-edit-toggle]')) return;
        const box = toggle.closest('.ctb-edit');
        const area = box.querySelector('textarea');
        const old = box.querySelector('.ctb-edit-old');
        const mirror = box.querySelector('.ctb-edit-mark');
        const restore = box.querySelector('[data-edit-restore]');
        for (const node of [old.parentElement, restore, box.querySelector('.ctb-edit-caption')]) node.hidden = !toggle.checked;
        box.classList.toggle('is-comparing', toggle.checked);
        if (!toggle.checked) {
            area.removeEventListener('compositionend', area.oninput);
            area.oninput = area.onscroll = restore.onclick = null;
            old.replaceChildren();
            mirror.replaceChildren();
            return;
        }
        const original = editorText(getOriginal());
        let timer;
        const sync = () => { mirror.scrollTop = area.scrollTop; };
        function paint() {
            clearTimeout(timer);
            if (!area.isConnected || !toggle.checked || area.onscroll !== sync) return;
            const value = area.value;
            const top = old.scrollTop;
            const diff = renderTextDifference(original, value, escapeHTML, false);
            old.innerHTML = diff.left;
            old.scrollTop = top;
            mirror.innerHTML = diff.right + '\n';
            mirror.style.visibility = 'visible';
            box.querySelector('.ctb-edit-caption small').textContent = count(value) + ' 字';
            restore.disabled = value === original;
            sync();
        }
        box.querySelector('summary small').textContent = count(original) + ' 字';
        restore.onclick = () => {
            area.value = original;
            area.dispatchEvent(new Event('input', { bubbles: true }));
            paint();
        };
        area.onscroll = sync;
        area.oninput = event => {
            clearTimeout(timer);
            mirror.style.visibility = 'hidden';
            if (!event.isComposing) timer = setTimeout(paint, 250);
        };
        area.addEventListener('compositionend', area.oninput);
        paint();
        box.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    });
}
