// 自动换新对话：私聊的对话太长、又隔了一阵没聊时，替用户做一次 /new。
//
// 「哪个 QQ 好友用哪个 DSH 对话」由官方 QQ 插件管：它启动时读一次 model-prefs.json，之后只认内存，
// 也没有对外的换对话接口。所以续忆在运行时包一层它的 SessionManager.prototype.getOrCreate
// （每条消息进来先走这里拿对话）：这个好友眼下没有活着的对话（QQ 插件闲置 30 分钟就放掉）、
// 并且续忆判断该换了，就先调它自己的 remove()（/new 背后就是这一步：铸一个新对话 id、写回 prefs），
// 再照常往下走，由 QQ 插件自己新建对话。旧对话的文件不删，留在硬盘上。
//
// 依赖 QQ 插件的内部方法，所以每一步都安静失败：方法对不上、已经包过、判断出错，就什么都不做，
// 消息照常进旧对话。

const PATCHED = Symbol.for('xuyi.rotate.getOrCreate');
const NEEDED = ['getOrCreate', 'remove', 'sessionKey', 'currentSessionId'];

export function installRotation(SessionManager, decide, { log = () => {} } = {}) {
  const proto = SessionManager?.prototype;
  if (!proto || NEEDED.some(name => typeof proto[name] !== 'function')) return null;
  if (proto.getOrCreate[PATCHED]) return null;
  const original = proto.getOrCreate;
  const pending = new WeakMap();   // manager → Map(key → 正在判断/换的那一次)
  const wrapped = async function getOrCreate(scope, peerId, ...rest) {
    try {
      const key = this.sessionKey(scope, peerId);
      // 有活着的对话、或者别的消息正在打开它：说明刚聊过，不换。
      if (!this.sessions?.has?.(key) && !this.inflight?.has?.(key)) {
        let running = pending.get(this);
        if (!running) pending.set(this, running = new Map());
        // 同一个好友几乎同时来两条消息：只判断、只换一次，后一条等前一条换完。
        let step = running.get(key);
        if (!step) {
          step = (async () => {
            const sessionId = String(this.currentSessionId(key));
            if (!await decide({ key, scope, peerId, sessionId })) return;
            // 补档期间可能已经手动 /new 或打开了对话；remove 只看好友，不核对旧 id。
            if (String(this.currentSessionId(key)) !== sessionId
                || this.sessions?.has?.(key) || this.inflight?.has?.(key)) return;
            await this.remove(scope, peerId);
            log(`auto new: key=${key} from=${sessionId} to=${this.currentSessionId(key)}`);
          })().catch(error => log(`auto new skipped: ${error?.message ?? error}`))
            .finally(() => running.delete(key));
          running.set(key, step);
        }
        await step;
      }
    } catch (error) {
      log(`auto new skipped: ${error?.message ?? error}`);
    }
    return original.call(this, scope, peerId, ...rest);
  };
  wrapped[PATCHED] = true;
  proto.getOrCreate = wrapped;
  return () => { if (proto.getOrCreate === wrapped) proto.getOrCreate = original; };
}
