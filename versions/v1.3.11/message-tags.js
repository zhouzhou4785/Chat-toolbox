// 只解析酒馆消息中的成对标签，所有下标均指向未改写的原文。
const token = /<!--[\s\S]*?(?:-->|$)|<(\/?)([A-Za-z_\u4e00-\u9fff][\w:.\-\u4e00-\u9fff]*)(?=[\s/>])(?:[^<>"']|"[^"]*"|'[^']*')*>/g;

export function readingText(text) {
    let result = '', cursor = 0, hidden = '';
    for (const tag of text.matchAll(token)) {
        const name = tag[2]?.toLowerCase();
        if (hidden) {
            if (!tag[1] || name !== hidden) continue;
            hidden = '';
        } else {
            result += text.slice(cursor, tag.index);
            if (!tag[1] && (name === 'script' || name === 'style')) hidden = name;
            else if (name === 'br') result += '\n';
            else if (name && /^(?:p|div|li|h[1-6])$/.test(name)) result += '\n\n';
        }
        cursor = tag.index + tag[0].length;
    }
    return hidden ? result : result + text.slice(cursor);
}

export function messageTagName(value) {
    const name = String(value ?? '').trim().replace(/^<|>$/g, '');
    return /^[A-Za-z_\u4e00-\u9fff][\w:.\-\u4e00-\u9fff]*$/.test(name) ? name : '';
}

export function pairedTags(text, wanted, includeTags = false) {
    const stacks = new Map();
    const pairs = [];
    for (const match of text.matchAll(token)) {
        if (!match[2]) continue;
        const key = match[2].toLowerCase();
        if (wanted && !wanted.has(key)) continue;
        let stack = stacks.get(key);
        if (match[1]) {
            const open = stack?.pop();
            if (open) open.end = includeTags ? match.index + match[0].length : match.index;
        } else if (!/\/\s*>$/.test(match[0])) {
            if (!stack) stacks.set(key, stack = []);
            const open = { name: match[2], start: includeTags ? match.index : match.index + match[0].length };
            stack.push(open);
            pairs.push(open);
        }
    }
    // 保留开标签顺序。孤立的开标签不吞掉后面的完整标签。
    return pairs.filter(pair => pair.end !== undefined);
}

// 对同名嵌套标签只遍历最外层正文，不修改内层标签本身或重复替换。
export function* searchRanges(text, tag) {
    if (!tag) { yield [0, text.length]; return; }
    let previousEnd = -1;
    for (const { start, end } of pairedTags(text, new Set([tag]))) {
        if (start < previousEnd) continue;
        previousEnd = end;
        let cursor = start;
        for (const match of text.slice(start, end).matchAll(token)) {
            if (match[2]?.toLowerCase() !== tag) continue;
            yield [cursor, start + match.index];
            cursor = start + match.index + match[0].length;
        }
        yield [cursor, end];
    }
}

// 只整理删掉标签后相接的空白。其余正文不做 trim 或换行转换。
export function removeTagBlocks(text, names) {
    const parts = [];
    let cursor = 0;
    for (const { start, end } of pairedTags(text, names, true)) {
        if (start < cursor) {
            if (end > cursor) throw new Error('标签交叉闭合');
            continue;
        }
        parts.push(text.slice(cursor, start));
        cursor = end;
    }
    if (!parts.length) return { text, count: 0 };
    const count = parts.length;
    parts.push(text.slice(cursor));
    let gap = '', output = '';
    for (const [i, part] of parts.entries()) {
        const body = part.trim();
        if (!body) {
            gap += part;
            continue;
        }
        const start = part.length - part.trimStart().length;
        gap += part.slice(0, start);
        if (!output) {
            // 首段之前有标签才去掉接缝空行，保留正文缩进。
            if (i > 0) gap = gap.replace(/^[\s\S]*[\r\n]/, '');
        } else {
            const breaks = gap.match(/\r\n?|\n/g);
            if (breaks?.length > 2) {
                const first = gap.search(/[\r\n]/);
                const last = Math.max(gap.lastIndexOf('\n'), gap.lastIndexOf('\r'));
                gap = gap.slice(0, first) + breaks[0].repeat(2) + gap.slice(last + 1);
            }
        }
        output += gap + body;
        gap = part.slice(start + body.length);
    }
    if (output) output += parts.at(-1).trim() ? gap : gap.split(/[\r\n]/, 1)[0];
    return { text: output, count };
}
