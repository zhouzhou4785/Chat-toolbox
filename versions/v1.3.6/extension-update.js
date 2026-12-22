// Only loaded when the user asks to check for updates.
async function installation() {
    const folder = new URL(import.meta.url).pathname.match(/\/third-party\/([^/]+)\/[^/]+$/);
    if (!folder) throw new Error('Unknown extension folder');
    const extensionName = decodeURIComponent(folder[1]);
    const response = await fetch('/api/extensions/discover', {
        cache: 'no-store',
        signal: window.AbortSignal.timeout(15000),
    });
    if (!response.ok) throw new Error('Extension discovery failed');
    const list = await response.json();
    const installed = list.find(item => item.name === 'third-party/' + extensionName);
    if (!['local', 'global'].includes(installed?.type)) throw new Error('Extension not found');
    return { extensionName, global: installed.type === 'global' };
}

export async function checkOrUpdate(target, post) {
    if (!target) {
        const current = await installation();
        const data = await post('/api/extensions/version', current, { timeoutSec: 30 });
        if (typeof data?.isUpToDate !== 'boolean') throw new Error('Missing update status');
        if (!data.currentCommitHash) return { label: '此安装不支持更新' };
        return data.isUpToDate ? { label: '已是最新版本' } : { label: '更新', target: current };
    }

    const result = await post('/api/extensions/update', target, { timeoutSec: 90 });
    if (result?.isUpToDate === true) return { label: '已是最新版本' };
    if (result?.isUpToDate !== false || !result.shortCommitHash) throw new Error('Update not confirmed');
    return { label: '已更新，请刷新', updated: true };
}
