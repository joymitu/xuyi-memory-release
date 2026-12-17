import { createHash, randomUUID } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { request as httpRequest } from 'node:http';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { installRhythm } from './rhythm.js';


const PEER = /^qqbot:[^:]+:c2c:[^:]+$/;
const toolBudget = 1600;
const autoBudget = 900;
const groupBudget = 700;   // 群里一次最多递这么多字节（大约两条原话，一个汉字 3 字节）
// Windows 上启动 Python 约 2 倍于 macOS（实测单次自动召回约 230ms），给足余量。
const defaultAutoDeadline = process.platform === 'win32' ? 900 : 450;
const writeWait = 1500;
const snapshotBudget = 800;
// 固定的会话规矩也覆盖旧版和自定义人设；不能把一次检索未命中说成用户从没讲过。
export const recallMissHint = '自身经历以实际身份或明确角色设定为准。回忆以对话和可靠记录为准，没查到不等于对方没说过，缺少依据时不猜测。';
// Keep in sync with the family QUERY regexes in xuyi/highlights.py: name, preference, appointment.
// Diet (allergies/restrictions) fires on any eating or drinking turn; mirrors _DietFamily.QUERY.
const dietQuestion = /过敏|忌口|(?:能|可以)不?(?:能)?(?:吃|喝)|不能(?:吃|喝)|(?:吃|喝)(?:点|些)?(?:什么|啥)|推荐.{0,6}(?:吃|喝|菜|外卖|餐|饭|零食|水果|甜品)|外卖|(?:早|午|晚)(?:饭|餐)|早点|夜宵|做(?:什么|啥)菜|(?:买|挑|选|点|订)(?:点|些|个|杯|份)?.{0,4}(?:水果|零食|吃的|喝的|甜品|蛋糕|奶茶|饮料|咖啡|夜宵)|想吃(?:东西|点)/;
const memoryQuestion = /叫(?:我)?(?:什么|啥|哪个)|(?:名字|昵称|称呼)(?:是)?(?:什么|啥|哪个)|记得.*(?:名字|昵称|称呼)|(?:怎么|如何)(?:叫|称呼)我|最(?:爱|喜欢|讨厌)(?:[^。？！?]*?)?(?:什么|啥)|(?:爱|喜欢|讨厌)(?:[喝吃玩看听用穿去])(?:[^。？！?]{0,6})?(?:什么|啥)|还(?:在|再)?(?:[喝吃玩用去])(?:[^。？！?]{0,8})?(?:吗|么)|戒了(?:吗|没有)|(?:有什么|啥)(?:约定|安排|计划)|(?:约定|安排|赴约|约会|邀约|见面|碰面)(?:[^。？！?]{0,12})?(?:吗|么|啥|什么|哪)|还(?:要|得)?(?:去|见|来)(?:不)?(?:吗|么)|还有约[吗么]|见不见|去不去|(?:最近|接下来)?(?:有什么|啥)(?:打算|计划)|(?:要|想|打算|准备)(?:做|干|办)的?什么(?:来着)?|准备得?(?:怎么样|如何|咋样)|我(?:今天|昨天|这几天|最近)?(?:心情|感觉)(?:怎么样|如何|咋样)|我(?:开不开心|难不难过|累不累|烦不烦)|你还?记得我(?:今天|昨天)?(?:心情|感觉|状态)吗|最(?:爱|喜欢|讨厌)[^。？！?，,]{0,8}?(?:是谁|是哪|哪(?:个|位|首|部|本|种|款|家|样|一))|最(?:爱|喜欢|讨厌)的[^。？！?，,]{1,6}是\s*[？?]|(?:记得|知道|猜猜?)[^。？！?，,]{0,4}最(?:爱|喜欢|讨厌)的?[^。？！?，,]{1,8}?(?:吗|么|没|不)|我(?:平时)?(?:爱|喜欢)(?:什么|啥|哪个|哪种)(?:饮料|饮品|食物|零食|水果|游戏|电影|音乐|歌|书|颜色|运动|花|动物|季节|歌手|明星|城市|菜|电视剧|剧|动漫)/;
const nameChange = /别叫|不要叫|改叫|改名|取个名字|起个名字/;

// 和 Python 侧家族问句（xuyi/highlights.py 各 QUERY）要一起改：这里不放行，自动召回就不会发生。
// tests/fixtures/memory_questions.json 两边共用，Node 和 Python 测试都会检查。
// 问的是用户自己的事（「我老公叫啥」「我多高」「我还抽烟吗」）：六类重点不管的，也自动带上有共同词的原话。
// 求助/求推荐（「我该怎么办」「给我推荐…」）不算：那是要建议，不是问记忆。
const aboutMeQuestion = /^[^。！!？?，,]{0,8}?(?:我(?!们)|俺(?!们)|咱(?!们))[^。！!？?你]{0,16}?(?:(?:什么|啥|哪|谁|多少|几|多(?:高|重|大|久|远)|怎么样|怎么了|咋样|咋了|干嘛)[^。！!？?，,你]{0,6}|吗|么|没有?|了没|呢)[？?]?\s*$/;
const notAboutMe = /怎么办|该|要不要|帮我|给我|推荐|建议|你觉得|你说我|教我|可以吗|行吗|好吗|对吧|是吧|好看吗|对吗|对不对|来得及|好呢|刚刚|刚才|^我是谁[？?]?$|^我在哪[？?]?$|在想什么/;

// 问某个有名字的人/宠物近况（「泡泡还好吗」「阿花最近怎么样」）。名字是不是档案里的专名，由核心再查一遍。
const howIsIt = /^[^你我俺咱。！!？?，,\s]{1,6}(?:还好吗|还好不|怎么样了|最近怎么样|最近还好吗|现在怎么样)[？?]?\s*$/;

// 问她还记不记得某件事（「还记得上次那家火锅吗」「那部电影你忘了没」）：不带「我」也是在问旧事。
// 和 xuyi/retrieval.py 的 REMIND_QUESTION 一起改；核心那边只给和问题有实质共同词的原话。
const remindQuestion = /(?:还|你)记得[^。！!？?]{1,20}?(?:吗|么|不|没)|记不记得[^。！!？?]{1,20}|(?:你|还)?忘了[^。！!？?]{1,12}?(?:吗|么|没)|[^。！!？?，,]{2,12}忘了(?:吗|么|没)|上次(?:说|提|聊|讲|去)的[^。！!？?]{1,12}/;

export function isAboutMe(text) {
  return (aboutMeQuestion.test(text) && !notAboutMe.test(text)) || howIsIt.test(text) || remindQuestion.test(text);
}

// 问她自己的喜好（「你最喜欢什么零食」「你爱听谁的歌」）：带上她以前对同一问题的回答，前后说法一致。
const asksHerTaste = /你(?:最|平时|一般|自己)?(?:喜欢|爱|讨厌|爱吃|爱喝|爱看|爱听|爱玩)[^。！!？?你]{0,10}?(?:什么|啥|哪|谁|干嘛|干啥|吗|么|呢|没)|你最(?:爱|喜欢|讨厌)的[^。！!？?]{1,8}是/;

// 问她自己的身世（老家、年纪、工作、学校、家里人）：定下来就不该再变。「你昨天干嘛了」随日子变，不算。
const asksHerBackstory = /你[^。！!？?我]{0,6}?(?:老家|家乡|哪(?:里|儿|的)?人|多大(?:了|啦|年纪)?|几岁|年纪|年龄|岁数|(?:在)?(?:哪里|哪儿|哪)(?:上班|工作|上学|读书|住|念书)|住(?:在)?(?:哪|哪里|哪儿)|做什么工作|什么工作|干什么的|做什么的|哪(?:个|所|家)?(?:学校|大学|公司)|学什么|什么专业|兄弟姐妹|有(?:哥哥|姐姐|弟弟|妹妹)吗|家里有)/;

export function isAboutHer(text) {
  return (asksHerTaste.test(text) || asksHerBackstory.test(text)) && !/我最|我(?:喜欢|爱)/.test(text);
}

export function isMemoryQuestion(text) {
  return memoryQuestion.test(text) || dietQuestion.test(text);
}

function userText(message, acceptAny = false) {
  if (message?.role !== 'user' || message.source?.kind !== 'user'
      || message.content?.length !== 1 || message.content[0]?.type !== 'text') return '';
  const raw = message.content[0].text;
  if (typeof raw !== 'string' || /[\r\n\[\]]/.test(raw)) return '';
  const query = raw.trim();
  if (Array.from(query).length > 120 || nameChange.test(query)) return '';
  return acceptAny ? query
    : (isMemoryQuestion(query) || isAboutMe(query) || isAboutHer(query) ? query : '');
}

function checkedContext(result, budget) {
  if (typeof result.context !== 'string' || Buffer.byteLength(result.context) > budget) {
    throw new Error('续忆返回的回忆区超出限制或格式错误');
  }
  return result.context;
}

export function resolvePeer(file, sessionId) {
  if (typeof sessionId !== 'string' || !sessionId) return null;
  try {
    const mapping = JSON.parse(readFileSync(file, 'utf8')).sessionIds;
    if (!mapping || typeof mapping !== 'object' || Array.isArray(mapping)) return null;
    const matches = Object.entries(mapping).filter(([, id]) => id === sessionId);
    if (matches.length !== 1 || !PEER.test(matches[0][0])) return null;
    return createHash('sha256').update(matches[0][0]).digest('hex');
  } catch {
    return null;
  }
}

const GROUP_KEY = /^qqbot:[^:]+:group:([^:]+)$/;

// 会话 key → {kind, hash, id}；私聊 c2c、群聊 group。hash 是整个 key 的 sha256（和原来一致）。
export function resolveScope(file, sessionId) {
  if (typeof sessionId !== 'string' || !sessionId) return null;
  try {
    const mapping = JSON.parse(readFileSync(file, 'utf8')).sessionIds;
    if (!mapping || typeof mapping !== 'object' || Array.isArray(mapping)) return null;
    const matches = Object.entries(mapping).filter(([, id]) => id === sessionId);
    if (matches.length !== 1) return null;
    return scopeOfKey(matches[0][0]);
  } catch {
    return null;
  }
}

// QQ 插件的会话 key（qqbot:<appId>:c2c|group:<id>）→ {kind, hash, id}；认不出的给 null。
export function scopeOfKey(key) {
  if (typeof key !== 'string') return null;
  const group = GROUP_KEY.exec(key);
  const kind = group ? 'group' : PEER.test(key) ? 'c2c' : null;
  if (!kind) return null;
  return { kind, hash: createHash('sha256').update(key).digest('hex'),
           id: group ? group[1] : key.split(':').pop() };
}

// 群消息在宿主里是一整段文本：历史每行 "[显示名 (成员OpenID)] 内容"，最后是当前消息。
const GROUP_LINE = /^\[([^\]]+?) \(([0-9A-Fa-f]{16,})\)\]\s*([\s\S]*)$/;

export function parseGroupLines(text) {
  const out = [];
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || /^\[Chat history (begins|ends)\]$/.test(line) || /^\[Current message\]$/.test(line)) continue;
    const match = GROUP_LINE.exec(line);
    if (!match) continue;
    const said = match[3].replace(/<@[^>]+>/g, '').replace(/\(\s*@you\s*\)/g, '').trim();
    if (!said) continue;
    out.push({ sender_id: match[2], sender_name: match[1], text: said });
  }
  return out;
}

// 群里这一轮是谁在说话（整段群消息最后一行的成员编号）。
export function groupSpeaker(message) {
  const text = (Array.isArray(message?.content) ? message.content : [])
    .filter(block => block?.type === 'text' && typeof block.text === 'string').map(block => block.text).join('\n');
  return parseGroupLines(text).at(-1)?.sender_id ?? null;
}

// 群里这一轮要回的那句：整段群消息的最后一行（当前消息），谁说的、说了什么；不像在问记忆就不查。
export function groupQuestion(message) {
  if (message?.role !== 'user' || message.source?.kind !== 'user' || !Array.isArray(message.content)) return null;
  const text = message.content.filter(block => block?.type === 'text' && typeof block.text === 'string')
    .map(block => block.text).join('\n');
  const current = parseGroupLines(text).at(-1);
  if (!current) return null;
  const said = current.text.replace(/[\r\n]+/g, ' ').trim();
  if (!said || Array.from(said).length > 120 || /[[\]]/.test(said)) return null;
  if (!(isMemoryQuestion(said) || isAboutMe(said) || isAboutHer(said))) return null;
  return { speaker: current.sender_id, name: current.sender_name, text: said };
}

export function archiveGroupEvents(hash, sessionId, event) {
  if (!hash || !Number.isSafeInteger(event?.seq) || event.seq < 0
      || !Number.isFinite(event.time) || Math.abs(event.time) > 8.64e15) return [];
  const assistant = event.type === 'assistant/message';
  const message = assistant ? event.data?.message : event.data;
  if (event.type !== 'user/message' && !assistant) return [];
  if (event.surfaceOp !== undefined && event.surfaceOp !== 'append') return [];
  if (message?.role !== (assistant ? 'assistant' : 'user') || !Array.isArray(message.content)) return [];
  if (!assistant && message.source?.kind !== 'user') return [];
  const text = message.content.filter(block => block?.type === 'text' && typeof block.text === 'string')
    .map(block => block.text).join('\n');
  if (assistant) {
    // 她在群里说过的话也要进档：群里查"她之前怎么说的"才有原文。
    if (!text.trim()) return [];
    return [{
      scope: 'qq:group:' + hash,
      event_id: 'dsh:' + sessionId + ':' + event.seq,
      sender_id: 'assistant',
      role: 'assistant',
      origin: 'assistant',
      recorded_at: new Date(event.time).toISOString(),
      text,
    }];
  }
  const lines = parseGroupLines(text);
  if (!lines.length && text.trim()) {
    // 不是标准 "[名字 (OpenID)]" 格式时，至少把这句话存下来，不丢内容。
    lines.push({ sender_id: 'unknown', text: text.trim() });
  }
  return lines.map((line, index) => ({
    scope: 'qq:group:' + hash,
    event_id: 'dsh:' + sessionId + ':' + event.seq + ':' + index,
    sender_id: line.sender_id,
    // 群昵称进成员表（不进消息本身）：提醒她时写「[小王] 我养了只柯基」，不再只有一串编号。
    ...(line.sender_name ? { sender_name: line.sender_name } : {}),
    role: 'user',
    origin: 'quoted',
    recorded_at: new Date(event.time).toISOString(),
    text: line.text,
  }));
}

export function archiveEvent(peer, sessionId, event) {
  if (!peer || !Number.isSafeInteger(event?.seq) || event.seq < 0
      || !Number.isFinite(event.time) || Math.abs(event.time) > 8.64e15) return null;
  const role = event.type === 'user/message' ? 'user'
    : event.type === 'assistant/message' ? 'assistant' : null;
  if (!role || (event.surfaceOp !== undefined && event.surfaceOp !== 'append')
      || event.data?.surfaceOp || event.data?.interrupted) return null;
  const message = role === 'user' ? event.data : event.data?.message;
  if (message?.role !== role || !Array.isArray(message.content)) return null;
  if (role === 'user' && message.source?.kind !== 'user') return null;
  const text = message.content.filter(block => block?.type === 'text' && typeof block.text === 'string')
    .map(block => block.text).join('\n');
  if (!text.trim()) return null;
  return {
    scope: 'qq:c2c:' + peer,
    event_id: 'dsh:' + sessionId + ':' + event.seq,
    sender_id: role === 'user' ? peer : 'assistant',
    role,
    // Tencent assembles quotes, transcriptions and the current message into one text block.
    origin: role === 'user' ? 'quoted' : 'assistant',
    recorded_at: new Date(event.time).toISOString(),
    text,
  };
}

// 宿主配置通常不给 projectDir：依次取 配置 → XUYI_PROJECT_DIR → `xuyi register` 写的登记文件
// → macOS 旧默认路径；用第一个真有虚拟环境的，都没有时退回第一个给出的。
export function findProjectDir(config = {}, { env = process.env, home = homedir(),
  exists = existsSync, platform = process.platform } = {}) {
  let registered;
  try { registered = JSON.parse(readFileSync(join(home, '.xuyi', 'project.json'), 'utf8')).projectDir; } catch {}
  const candidates = [config.projectDir, env.XUYI_PROJECT_DIR, registered,
    join(home, 'Documents', 'Codex', 'xuyi-memory')].filter(dir => typeof dir === 'string' && dir.trim());
  const found = candidates.find(dir => exists(venvPython(resolve(dir), platform)));
  return resolve(found ?? candidates[0]);
}

export function venvPython(projectDir, platform = process.platform) {
  return join(projectDir, platform === 'win32' ? '.venv/Scripts/python.exe' : '.venv/bin/python');
}

// DSH 安装时自带一份 Python（runtime.json 里的 "python"），放在用户主目录的 .dsh 下。
// Windows 使用 python.exe，macOS 使用 bin/python3。
export function dshPython(home = homedir(), platform = process.platform, root = join(home, '.dsh')) {
  const base = join(root, 'dsh-runtimes', 'dsh-primary-runtime', 'dependencies', 'python');
  return platform === 'win32' ? join(base, 'python.exe') : join(base, 'bin', 'python3');
}

const packageDir = dirname(fileURLToPath(import.meta.url));
const macRuntimeRelease = '20261110'; // 对应 xuyi/prepare.py 固定校验的独立 Python。

// 怎么跑 Python 核心：
// - 开发模式：找到带虚拟环境的项目（配置/环境变量/登记文件/旧默认路径）——照旧，数据在项目 data/。
// - 包模式：从 npm 装进 DSH 时没有项目，用包里的 py/ + DSH 自带的 Python，数据在 ~/.xuyi/data。
export function resolveRuntime(config = {}, { env = process.env, home = homedir(), exists = existsSync,
  platform = process.platform, arch = process.arch, packageDir: pkg = packageDir } = {}) {
  let registered;
  try { registered = JSON.parse(readFileSync(join(home, '.xuyi', 'project.json'), 'utf8')).projectDir; } catch {}
  const candidates = [config.projectDir, env.XUYI_PROJECT_DIR, registered,
    join(home, 'Documents', 'Codex', 'xuyi-memory')].filter(dir => typeof dir === 'string' && dir.trim());
  const found = candidates.find(dir => exists(venvPython(resolve(dir), platform)));
  const codeDir = join(pkg, 'py');
  // 装进 DSH 的包自带核心时用包里的：早年登记的开发目录（~/.xuyi/project.json）里是旧代码，
  // 新插件配旧核心会认不得新参数、自动提醒全部失效（1.0.2 模拟测试发现）。只有明确指定的开发目录
  // （插件配置 projectDir 或环境变量 XUYI_PROJECT_DIR）才连代码一起用开发目录的。
  const explicit = [config.projectDir, env.XUYI_PROJECT_DIR].filter(dir => typeof dir === 'string' && dir.trim())
    .find(dir => exists(venvPython(resolve(dir), platform)));
  if (!explicit && exists(join(codeDir, 'xuyi', '__init__.py'))) {
    const root = env.DSH_HOME?.trim();
    const bundled = root ? [dshPython(home, platform, resolve(root)), dshPython(home, platform)]
      : [dshPython(home, platform)];
    const python = [config.python, env.XUYI_PYTHON].find(p => typeof p === 'string' && p.trim())
      ?? bundled.find(path => exists(path)) ?? null;
    // 数据接着用原来的：以前在开发目录里聊的，档案在那儿，换成包里的核心也不能「忘了」。
    const earlier = found && exists(join(resolve(found), 'data', 'dsh-qq.sqlite')) ? join(resolve(found), 'data') : null;
    const dataDir = resolve(config.dataDir ?? earlier ?? join(home, '.xuyi', 'data'));
    // 语义依赖由 `xuyi prepare` 装进 ~/.xuyi/py-site，量化模型下到 ~/.xuyi/models（见 xuyi/prepare.py）。
    const siteDir = join(home, '.xuyi', 'py-site');
    const macArch = { arm64: 'arm64', x64: 'x86_64' }[arch];
    const macRoot = platform === 'darwin' && macArch
      ? join(home, '.xuyi', 'semantic-runtime', `${macRuntimeRelease}-${macArch}`) : null;
    return { mode: 'packaged', python, dataDir, cwd: dataDir, siteDir, home,
      macSemantic: macRoot && {
        python: join(macRoot, 'python', 'bin', 'python3.12'),
        pythonPath: [codeDir, join(macRoot, 'site')].join(':'),
      },
      modelDir: join(home, '.xuyi', 'models', 'bge-small-zh-q8'),
      env: { ...env, PYTHONPATH: [codeDir, siteDir].join(platform === 'win32' ? ';' : ':'),
        PYTHONUTF8: '1', PYTHONNOUSERSITE: '1' } };
  }
  const projectDir = resolve(found ?? candidates[0]);
  return { mode: 'project', projectDir, python: venvPython(projectDir, platform), env,
    dataDir: resolve(config.dataDir ?? join(projectDir, 'data')), cwd: projectDir,
    modelDir: join(projectDir, 'models', 'bge-small-zh') };
}

// Why a core call failed, for diagnosis: command name, error code and the tail of
// Python's stderr only — never the message text, which travels on stdin.
export function recordFailure(dataDir, command, error, stderr, at = new Date()) {
  try {
    const dir = dataDir;
    mkdirSync(dir, { recursive: true });
    const detail = String(stderr ?? '').trim().split(/\r?\n/).slice(-3).join(' | ').slice(0, 400);
    appendFileSync(join(dir, 'adapter-errors.log'),
      `${at.toISOString()} ${command} code=${error?.code ?? '?'} signal=${error?.signal ?? ''} `
      + `killed=${!!error?.killed} ${String(error?.message ?? '').split(/\r?\n/)[0].slice(0, 200)} :: ${detail}\n`);
  } catch {
    // Diagnostics must never break a chat turn.
  }
}

// Windows 虚拟环境的 python.exe 只是个启动器，由它再去找基础解释器。真机上由开始菜单启动的
// DSH 里这个启动器报 "No Python at '"C:\…'"（路径多一个引号），而在命令行里同一个文件能跑。
// 兜底：启动器失败时，改用 pyvenv.cfg 里记录的基础解释器，并把项目与虚拟环境的包目录放进
// PYTHONPATH——不经过启动器，效果相同。
export function fallbackInterpreter(projectDir, platform = process.platform, read = readFileSync) {
  if (platform !== 'win32') return null;
  try {
    const cfg = read(join(projectDir, '.venv', 'pyvenv.cfg'), 'utf8');
    const home = /^home\s*=\s*(.+?)\s*$/m.exec(cfg)?.[1]?.replace(/^"+|"+$/g, '');
    if (!home) return null;
    return { python: join(home, 'python.exe'),
      pythonPath: [projectDir, join(projectDir, '.venv', 'Lib', 'site-packages')].join(';') };
  } catch {
    return null;
  }
}

function run(python, env, cwd, dbPath, args, input, signal) {
  return new Promise((accept, reject) => {
    const child = execFile(python, ['-m', 'xuyi', '--db', dbPath, ...args],
      { cwd, env, timeout: 15000, maxBuffer: args[0] === 'setup-state' ? 8 * 1024 * 1024 : 256 * 1024, signal }, (error, stdout, stderr) => {
        if (error) return reject(Object.assign(error, { stderrText: stderr }));
        try { accept(JSON.parse(stdout)); }
        catch { reject(Object.assign(new Error('续忆本地进程返回格式无效'), { format: true })); }
      });
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

async function callCore(runtime, dbPath, args, input, signal) {
  if (!runtime.python) {
    recordFailure(runtime.dataDir, args[0], { code: 'NO_PYTHON',
      message: '没找到 Python：DSH 自带的运行时不在预期位置，可用插件配置 python 指定' }, '');
    throw new Error('续忆本地进程调用失败');
  }
  try {
    mkdirSync(runtime.cwd, { recursive: true });
    return await run(runtime.python, runtime.env, runtime.cwd, dbPath, args, input, signal);
  } catch (first) {
    if (first.name === 'AbortError' || signal?.aborted) throw new Error('续忆本地进程调用失败');
    if (first.format) throw new Error(first.message);
    recordFailure(runtime.dataDir, args[0], first, first.stderrText);
    const fallback = runtime.mode === 'project' ? fallbackInterpreter(runtime.projectDir) : null;
    if (!fallback) throw new Error('续忆本地进程调用失败');
    try {
      return await run(fallback.python, { ...process.env, PYTHONPATH: fallback.pythonPath, PYTHONUTF8: '1' },
        runtime.cwd, dbPath, args, input, signal);
    } catch (second) {
      if (second.name !== 'AbortError') recordFailure(runtime.dataDir, args[0] + '(fallback)', second, second.stderrText);
      throw new Error(second.format ? second.message : '续忆本地进程调用失败');
    }
  }
}

// ---- 便利贴：由宿主模型按用户实际配置的人设来写 ----
// 看板是单独的本机网页，自己调不了模型；它把"要写哪几条"写成请求文件，这里看到后
// 调用宿主模型，用那个人设的口吻写成一两张小纸条。只在看板打开且内容变化时生成一次，
// 结果写回同一个目录缓存；没有宿主、失败或超时都只是让看板继续用模板。
const noteFreshMs = 30000;
const noteBackoffMs = 300000;
const noteFactLimit = 8;
// 请求没带版本时的兜底；正常以请求里的 writer 为准（版本只在 xuyi/board_bridge.py 定）。
const noteWriter = 2;

export function readJson(file) {
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; }
}

function writeJson(file, data) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(data), 'utf8');
  renameSync(tmp, file);   // replaces an existing file on Windows and POSIX
}

export function noteScopeKey(scope) {
  return createHash('sha256').update(scope).digest('hex').slice(0, 16);
}

export function readNoteRequests(dir) {
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return []; }
  const out = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const folder = join(dir, entry.name);
    let names;
    try {
      names = readdirSync(folder).filter(name => name === 'request.json'
        || /^diary-\d{4}-\d{2}-\d{2}\.request\.json$/.test(name));
    } catch { continue; }
    for (const name of names) {
      const request = readJson(join(folder, name));
      if (!request || typeof request !== 'object') continue;
      if (typeof request.scope !== 'string' || !request.scope.startsWith('qq:c2c:')) continue;
      if (typeof request.fingerprint !== 'string' || typeof request.persona !== 'string'
          || !request.persona.trim()) continue;
      if (!Number.isFinite(Date.parse(request.at))) continue;
      if (request.kind === 'diary') {
        if (!Array.isArray(request.messages) || typeof request.date !== 'string') continue;
      } else if (!Array.isArray(request.facts)) continue;
      out.push({ ...request, kind: request.kind === 'diary' ? 'diary' : 'notes', folder,
        replyFile: join(folder, name === 'request.json' ? 'notes.json'
          : name.replace('.request.json', '.reply.json')) });
    }
  }
  return out;
}

export function noteFacts(request) {
  return (request.facts ?? []).filter(fact => fact && typeof fact.fact === 'string' && fact.fact.trim()
    && typeof fact.kind === 'string').slice(0, noteFactLimit);
}

export function notePrompt(request) {
  const facts = noteFacts(request);
  const lines = facts.map((fact, i) => `${i + 1}. ${fact.fact.trim()}`).join('\n');
  return `现在请你写便利贴。下面 ${facts.length} 条是你刚想起来的事。用你平时说话的口吻，一条写成一张便利贴上的短句。\n`
    + '规矩：一条一张，一张一行。每张 15 到 35 个字——写清「对方说的哪件事」加上「你的反应或答案」，'
    + '别只写一个词、一个名字或半句话；便利贴不是发消息，可以比聊天时多说几个字。'
    + '只写纸条上的话，不编号、不加引号、不解释、不寒暄。\n\n'
    + lines;
}

// 模型偶尔会加编号、引号或寒暄；能收拾的收拾，收拾不成"一事实一行"就整批作废（退回模板）。
export function parseNoteLines(text, count) {
  if (typeof text !== 'string') return null;
  const lines = text.split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean)
    .map(line => line.replace(/^\s*(?:\d+\s*[.、)．]|[-*•·])\s*/, '')
      .replace(/^[「『"“]/, '').replace(/[」』"”]$/, '').trim())
    .filter(Boolean);
  if (lines.length !== count) return null;
  if (lines.some(line => Array.from(line).length > 40)) return null;
  if (lines.some(line => /^(?:便利贴|以下是|好的|当然|这是|明白)/.test(line))) return null;
  return lines;
}

export async function askForNotes(llm, route, request, { maxTokens = 400, signal, extra = '' } = {}) {
  // 提示词由 Python 侧随请求下发（改语气不用重启 DSH）；旧请求没有就按事实现场拼。
  const prompt = (typeof request.prompt === 'string' && request.prompt.trim())
    ? request.prompt : notePrompt(request);
  let text = '';
  let finish;
  for await (const chunk of llm.stream({
    provider: route.provider,
    model: route.model,
    system: request.persona,
    messages: [{ role: 'user', content: [{ type: 'text', text: prompt + extra }] }],
    maxTokens,
    signal,
  })) {
    if (chunk?.type === 'text-delta' && typeof chunk.text === 'string') text += chunk.text;
    else if (chunk?.type === 'finish') finish = chunk.reason;
  }
  if (finish && finish.kind !== 'stop' && finish.kind !== 'max-tokens') {
    throw new Error('模型没有正常写完便利贴');
  }
  return text;
}

// 日记正文：按天的原话交给人格写，分段、只挑有内容的，不编。与便利贴共用同一个桥和缓存规则。
// 请求没带版本时的兜底；正常以请求里的 writer 为准（版本只在 xuyi/board_bridge.py 定）。
const diaryWriter = 2;
const diaryMaxChars = 500;

export async function askForDiary(llm, route, request, { maxTokens = 600, signal, extra = '' } = {}) {
  let text = '';
  let finish;
  for await (const chunk of llm.stream({
    provider: route.provider,
    model: route.model,
    system: request.persona,
    messages: [{ role: 'user', content: [{ type: 'text', text: request.prompt + extra }] }],
    maxTokens,
    signal,
  })) {
    if (chunk?.type === 'text-delta' && typeof chunk.text === 'string') text += chunk.text;
    else if (chunk?.type === 'finish') finish = chunk.reason;
  }
  if (finish && finish.kind !== 'stop' && finish.kind !== 'max-tokens') {
    throw new Error('模型没有正常写完日记');
  }
  return text;
}

// 日记正文的字数（不算空白），与提示词里的"不超过 500 字"同一口径。
export function diaryChars(text) {
  return Array.from(String(text ?? '').replace(/\s/g, '')).length;
}

export function parseDiary(text, maxChars = diaryMaxChars) {
  if (typeof text !== 'string') return null;
  const body = text.trim().replace(/\r\n/g, '\n');
  if (body.length < 20 || diaryChars(body) > maxChars) return null;
  if (/^\s*(?:[#*>]|-\s|\d+\.\s)/m.test(body) || body.includes('**') || body.includes('```')) return null;
  if (/(作为|以下是|好的[，,]|当然可以|这篇日记)/.test(body)) return null;
  const paragraphs = body.split(/\n\s*\n/).map(part => part.trim()).filter(Boolean);
  if (paragraphs.length < 1 || paragraphs.length > 6) return null;
  if (paragraphs.some(part => Array.from(part).length < 10)) return null;
  return paragraphs.join('\n\n');
}

// 看一眼桥目录：该写的写、该跳过的跳过。返回这次真正写成了几张。
export async function sweepBoardNotes({ dir, llm, route, now = Date.now(), maxAge = noteFreshMs,
  backoff = noteBackoffMs, maxTokens = 400, timeoutMs = 12000, signal } = {}) {
  if (!dir || !llm || !route) return 0;
  let written = 0;
  for (const request of readNoteRequests(dir)) {
    const diary = request.kind === 'diary';
    const facts = noteFacts(request);
    if (!diary && !facts.length) continue;
    const replyFile = request.replyFile;
    const reply = readJson(replyFile);
    // 写法版本以请求为准（Python 定）：Python 改动立刻生效、这里要重启 DSH 才生效，
    // 各自维护版本号时旧适配器写回的版本会被判过时，每次打开都重写（真机踩过）。
    const writer = Number.isInteger(request.writer) ? request.writer : (diary ? diaryWriter : noteWriter);
    if (reply?.fingerprint === request.fingerprint) {
      if (!reply.error && reply.writer === writer) continue;   // already written for this exact content
      if (reply.error && now - Date.parse(reply.at ?? 0) < backoff) continue;   // failed recently: wait
    }
    if (now - Date.parse(request.at) > maxAge) continue;  // board stopped asking
    // 写一整天的日记比写便利贴慢，给足时间；其余仍是 12 秒。
    const callTimeout = diary ? Math.max(timeoutMs, 45000) : timeoutMs;
    const timeout = AbortSignal.timeout(callTimeout);
    const callSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
    try {
      if (diary) {
        const cap = Number.isFinite(request.max_chars) ? Math.min(request.max_chars, diaryMaxChars) : diaryMaxChars;
        const write = extra => askForDiary(llm, route, request,
          { maxTokens: Math.max(maxTokens, 1200), signal: callSignal, extra });
        let draft = await write('');
        let body = parseDiary(draft, cap);
        if (!body) {
          // 写超了或格式不对：带着更正意见再要一次；仍然不行这一天先不出日记，下次打开再试。
          const over = diaryChars(draft) > cap;
          draft = await write(over
            ? `\n\n（刚才那版有 ${diaryChars(draft)} 字，太长了：删到 ${cap} 字以内，只留最有内容的事，格式要求不变。）`
            : '\n\n（刚才那版不合格式：只写日记正文，分段、段与段之间空一行，不要标题、列表、引号或开场白。）');
          body = parseDiary(draft, cap);
        }
        if (!body) throw new Error(diaryChars(draft) > cap ? '日记写得太长' : '日记正文不合规矩');
        writeJson(replyFile, { fingerprint: request.fingerprint, writer, text: body,
          model: route.model, at: new Date(now).toISOString() });
      } else {
        // 太短或不合"一事实一行"时，带着更正意见再要一次；仍然不行就用模板（并记住失败）。
        const attempt = async extra => parseNoteLines(
          await askForNotes(llm, route, request, { maxTokens, signal: callSignal, extra }), facts.length);
        let lines = await attempt('');
        if (!lines || lines.some(line => Array.from(line).length < 12)) {
          lines = await attempt('\n\n（刚才那版不合格：每张要 15 到 35 个字，把话说完整，别只写一个词；仍然一条一行。）');
        }
        if (!lines) throw new Error('模型写的便利贴不合规矩');
        if (lines.some(line => Array.from(line).length < 8)) throw new Error('模型写的便利贴太短');
        writeJson(replyFile, { fingerprint: request.fingerprint, writer,
          notes: facts.map((fact, i) => ({ kind: fact.kind, text: lines[i] })),
          model: route.model, at: new Date(now).toISOString() });
      }
      written++;
    } catch (error) {
      if (signal?.aborted) return written;   // 插件卸载中，不留下失败记录
      writeJson(replyFile, { fingerprint: request.fingerprint, writer, error: true,
        reason: String(error?.message ?? error).slice(0, 200),
        at: new Date(now).toISOString() });
    }
  }
  return written;
}

function routeOf(candidate) {
  return candidate && typeof candidate.provider === 'string' && typeof candidate.model === 'string'
    ? { provider: candidate.provider, model: candidate.model } : null;
}

// 写便利贴用哪条模型路由：显式配置 → 这轮聊天实际用的（从 request/header 学到，最准）
// → 宿主默认模型。三者都没有就安静地不写，看板继续用模板。
export function resolveNoteRoute(ctx, configured, learned) {
  const explicit = routeOf(configured) ?? routeOf(learned);
  if (explicit) return explicit;
  try {
    const selection = ctx?.get?.('agentDefaultModel')?.currentSelection?.();
    return routeOf(selection);
  } catch {
    return null;
  }
}

export function startBoardNotes(ctx, { dir, interval = 2000, route, maxTokens = 400,
  timeoutMs = 12000, warn = () => {} } = {}) {
  const lifetime = new AbortController();
  let running = false;
  let warned = false;
  const tick = async () => {
    if (running || lifetime.signal.aborted) return;
    running = true;
    try {
      const requests = readNoteRequests(dir);
      if (!requests.length) return;
      const llm = ctx?.get?.('llm');
      const chosen = typeof route === 'function' ? route() : route;
      if (!llm || !chosen) {
        if (!warned) { warned = true; warn('看板想请宿主模型写便利贴，但拿不到模型路由；先用模板'); }
        return;
      }
      await sweepBoardNotes({ dir, llm, route: chosen, maxTokens, timeoutMs, signal: lifetime.signal });
    } catch {
      // 便利贴写不成不影响聊天；下一轮再看。
    } finally {
      running = false;
    }
  };
  const timer = setInterval(tick, interval);
  timer.unref?.();
  tick();
  return () => { lifetime.abort(); clearInterval(timer); };
}

// ---- 日记本放进 DSH：会话页头的「日记本」打开 /xuyi/，这里转发给后台的 Python 看板 ----
// 看板进程由适配器在第一次打开时拉起（--announce 告诉我们端口和口令），之后一直复用；
// 口令只在两个进程之间传，页面里没有。DSH 退出时看板凭 --parent-pid 自己退出。

const boardPaths = new Set(['/', '/font/ZCOOLKuaiLe.ttf', '/api/contacts', '/api/board', '/api/diary', '/export', '/api/override',
  '/api/backup', '/api/selfcheck', '/api/restore']);
// 导入备份（换电脑带走）会往档案里写：和引导写接口一样要自定义头 + JSON，且体积上限单独放宽。
const boardWrites = new Set(['/api/override', '/api/restore']);
const restoreLimit = 64 * 1024 * 1024;
const loopbackHost = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/;
const passHeaders = ['content-type', 'content-length', 'cache-control', 'content-disposition', 'x-content-type-options'];

function startBoardProcess(python, env, cwd, dbPath, timeoutMs = 20000) {
  return new Promise((accept, reject) => {
    let child;
    try {
      mkdirSync(cwd, { recursive: true });
      child = spawn(python, ['-m', 'xuyi', '--db', dbPath, 'board', '--announce',
        '--parent-pid', String(process.pid)], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    } catch (error) { reject(error); return; }
    let out = '', err = '';
    const timer = setTimeout(() => { child.kill(); reject(new Error('看板启动超时')); }, timeoutMs);
    child.stderr.on('data', chunk => { err = (err + chunk).slice(-2000); });
    child.stdout.on('data', chunk => {
      out += chunk;
      const line = out.split(/\r?\n/)[0];
      if (!out.includes('\n')) return;
      clearTimeout(timer);
      try {
        const info = JSON.parse(line);
        if (typeof info.url !== 'string' || typeof info.token !== 'string') throw new Error('bad');
        accept({ url: info.url, token: info.token, child });
      } catch { child.kill(); reject(new Error('看板没有给出地址')); }
    });
    child.on('error', error => { clearTimeout(timer); reject(error); });
    child.on('exit', code => { clearTimeout(timer); reject(Object.assign(new Error(`看板进程退出（${code}）`), { stderrText: err })); });
  });
}

function askBoard(board, path) {
  return new Promise(done => {
    const req = httpRequest(board.url + path, { timeout: 3000 }, res => { res.resume(); res.on('end', done); });
    req.on('error', () => done());
    req.on('timeout', () => { req.destroy(); done(); });
    req.end();
  });
}

// 一个看板进程，懒启动、复用；进程没了下次打开时重启。
export function boardManager(runtime, dbPath) {
  let current = null;
  const launch = async () => {
    const attempts = [[runtime.python, runtime.env]];
    const fallback = runtime.mode === 'project' ? fallbackInterpreter(runtime.projectDir) : null;
    if (fallback) attempts.push([fallback.python, { ...process.env, PYTHONPATH: fallback.pythonPath, PYTHONUTF8: '1' }]);
    let last;
    for (const [python, env] of attempts) {
      if (!python) continue;
      try { return await startBoardProcess(python, env, runtime.cwd, dbPath); }
      catch (error) { last = error; recordFailure(runtime.dataDir, 'board', error, error.stderrText); }
    }
    throw last ?? new Error('没找到 Python');
  };
  const get = () => {
    if (!current) {
      current = launch().then(board => {
        board.child.on('exit', () => { if (current === promise) current = null; });
        return board;
      });
      const promise = current;
      current.catch(() => { if (current === promise) current = null; });
    }
    return current;
  };
  const stop = async () => {
    const running = current;
    current = null;
    if (!running) return;
    try {
      const board = await running;
      await askBoard(board, `/api/shutdown?t=${encodeURIComponent(board.token)}`);
      if (board.child.exitCode === null) {
        await new Promise(done => { const timer = setTimeout(done, 3000); board.child.once('exit', () => { clearTimeout(timer); done(); }); });
      }
      if (board.child.exitCode === null) board.child.kill();
    } catch { /* 没起来就不用关 */ }
  };
  return { get, stop };
}

export const unavailablePage = '<!doctype html><meta charset="utf-8"><title>日记本</title>'
  + '<body style="font:15px/1.8 system-ui,sans-serif;padding:48px;color:#555;background:#f4f1ea">'
  + '<h2 style="font-weight:500">日记本暂时打不开</h2><p>续忆的本地程序没能启动。可以关掉再打开一次；'
  + '还是不行的话，原因记在 ~/.xuyi/data/adapter-errors.log。</p></body>';

// ---- 首次运行准备：包模式下后台装语义依赖、下量化中文模型（约 42MB，xuyi/prepare.py） ----
// 没准备好之前照样能用（自动召回本来就是词法，工具查询也退回词法）。每次 DSH 启动最多跑一次。
export function maybePrepare(runtime, { launch = spawn, enabled = true } = {}) {
  if (!enabled || runtime.mode !== 'packaged' || runtime.prepareRun) return false;
  const run = runtime.prepareRun = { id: randomUUID(), finished: false };
  const progressPath = join(runtime.dataDir, 'prepare.json');
  if (!runtime.python) {
    run.finished = true;
    return false;
  }
  try {
    mkdirSync(runtime.cwd, { recursive: true });
    // 已有依赖和模型时 Python 会跳过下载，仍会用本次启动的解释器重验。
    const child = launch(runtime.python, ['-m', 'xuyi', 'prepare', '--home', runtime.home,
      '--progress-file', progressPath, '--run-id', run.id],
      { cwd: runtime.cwd, env: runtime.env, stdio: 'ignore', windowsHide: true });
    const finished = () => { run.finished = true; };
    child?.on?.('error', finished);
    child?.on?.('exit', finished);
    child?.unref?.();
    return true;
  } catch {
    run.finished = true;
    return false;
  }
}

export function prepareStateOf(runtime) {
  if (runtime.mode !== 'packaged') return { stage: 'done', percent: 100, ready: true, bundled: true };
  const run = runtime.prepareRun;
  if (!run) return { stage: 'disabled', percent: 0, ready: false };
  const progress = readJson(join(runtime.dataDir, 'prepare.json'));
  if (progress?.run_id === run.id) {
    const { stage, percent, error } = progress;
    if (!run.finished || stage === 'done' || stage === 'failed') {
      return { stage, percent, error, ready: stage === 'done',
        ...(stage === 'done' && progress.backend === 'mac-standalone' ? { backend: progress.backend } : {}) };
    }
  }
  return run.finished
    ? { stage: 'failed', percent: 0, ready: false,
      error: runtime.python ? '本地准备程序未完成检查' : '找不到可用的 Python' }
    : { stage: 'waiting', percent: 0, ready: false };
}

async function toolRecall(runtime, dbPath, scope, budget, query, signal, speaker = null) {
  const progress = prepareStateOf(runtime);
  const verified = !runtime.prepareRun || progress.ready;
  const model = verified && existsSync(join(runtime.modelDir, 'model.onnx')) ? ['--model', runtime.modelDir] : [];
  // 群里：带上这一轮是谁在说话（别人的私事不翻给别人看，提醒里写昵称）。
  const args = ['recall', scope, '--budget', String(budget), '--focus',
    ...(speaker && /^[0-9A-Fa-f]{16,}$/.test(speaker) ? ['--speaker', speaker] : [])];
  if (model.length && progress.backend === 'mac-standalone') {
    const alternate = runtime.macSemantic;
    if (alternate && existsSync(alternate.python)) {
      const env = { ...runtime.env, PYTHONPATH: alternate.pythonPath };
      delete env.PYTHONHOME;
      try {
        return await run(alternate.python, env, runtime.cwd, dbPath, [...args, ...model, '--', query], undefined, signal);
      } catch (error) {
        if (error.name === 'AbortError' || signal?.aborted) throw error;
        recordFailure(runtime.dataDir, 'recall(mac-standalone)', { code: error.code }, '');
      }
    }
    return callCore(runtime, dbPath, [...args, '--', query], undefined, signal);
  }
  return callCore(runtime, dbPath, [...args, ...model, '--', query], undefined, signal);
}

// ---- 首次引导：选人设、装/打开 QQ 插件、开聊（日记本里的「设置」面板调用） ----
const QQ_BUNDLE = '@tencent-connect/dsh-qqbot';

function readBody(req, limit = 64 * 1024) {
  return new Promise((accept, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', chunk => {
      size += chunk.length;
      if (size > limit) { reject(Object.assign(new Error('请求太大'), { status: 413 })); req.destroy?.(); return; }
      chunks.push(Buffer.from(chunk));
    });
    req.on('end', () => accept(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

// 装在 profile 里时，包在 <profile>/node_modules/dsh-xuyi-memory。
export function profileDirOf(pkg = packageDir, home = homedir()) {
  return dirname(pkg).endsWith('node_modules') ? dirname(dirname(pkg)) : join(home, '.dsh', 'profiles', 'desktop');
}

export function createSetup({ profileDir, getPluginManager, core, prefsPath, prepareState = () => null }) {
  const qqStatus = async () => {
    const manager = getPluginManager?.();
    if (typeof manager?.listBundles === 'function') {
      try {
        const found = (await manager.listBundles()).find(bundle => bundle?.name === QQ_BUNDLE);
        return { installed: Boolean(found && found.installed !== false && found.availability !== 'missing'),
          enabled: Boolean(found?.enabled), canInstall: typeof manager.installBundle === 'function' };
      } catch { /* 退回读文件 */ }
    }
    const deps = readJson(join(profileDir, 'package.json'))?.dependencies ?? {};
    return { installed: Object.hasOwn(deps, QQ_BUNDLE), enabled: Object.hasOwn(deps, QQ_BUNDLE), canInstall: false };
  };
  const chatted = () => {
    const ids = readJson(prefsPath)?.sessionIds;
    return Boolean(ids && typeof ids === 'object' && Object.keys(ids).some(key => PEER.test(key)));
  };
  return {
    async state() {
      const [found, qq] = await Promise.all([core(['setup-state', '--profile', profileDir]), qqStatus()]);
      return { ...found, qq, chatted: chatted(), prepare: prepareState() };
    },
    async persona(body) {
      const qq = await qqStatus();
      const tail = ['--apply', '--profile', profileDir, ...(qq.installed ? ['--create'] : []),
        // 群里怎么回：只认这两个值，其它一律不改宿主设置。
        ...(['mention', 'all'].includes(body?.groupReply) ? ['--group-reply', body.groupReply] : [])];
      if (typeof body?.name === 'string') {
        if (!/^[a-z0-9_-]{1,40}$/i.test(body.name)) throw new Error('人设名不对');
        return core(['persona', body.name, ...tail]);
      }
      if (typeof body?.own === 'string') {
        if (!/^[0-9a-f]{12}$/.test(body.own)) throw new Error('人设编号不对');
        return core(['persona', '--own', body.own, ...tail]);
      }
      if (body?.directPrompt !== undefined || body?.groupPrompt !== undefined) {
        const { directPrompt, groupPrompt } = body;
        if (![directPrompt, groupPrompt].every(t => typeof t === 'string' && t.trim() && [...t].length <= 12000))
          throw new Error('私聊和群聊提示词各需 1 到 12000 字');
        return core(['persona', '--prompts', ...tail], JSON.stringify({ directPrompt, groupPrompt }));
      }
      const text = typeof body?.text === 'string' ? body.text.trim() : '';
      if (!text || text.length > 4000) throw new Error('人设要写 1 到 4000 字');
      const folder = mkdtempSync(join(tmpdir(), 'xuyi-persona-'));
      const file = join(folder, 'persona.txt');
      try {
        writeFileSync(file, text, 'utf8');
        return await core(['persona', '--file', file, ...tail]);
      } finally { rmSync(folder, { recursive: true, force: true }); }
    },
    async forgetOwn(body) {
      if (typeof body?.own !== 'string' || !/^[0-9a-f]{12}$/.test(body.own)) throw new Error('人设编号不对');
      return core(['persona', '--forget-own', body.own]);
    },
    async diaryHour(body) {
      const hour = body?.hour;
      if (!Number.isInteger(hour) || hour < 18 || hour > 23) throw new Error('写日记时间只能选 18–23 点');
      return core(['diary-hour', '--set', String(hour)]);
    },
    async installQq() {
      const manager = getPluginManager?.();
      if (typeof manager?.installBundle !== 'function') {
        throw new Error(`这个版本的 DSH 不能从这里安装：请打开左侧插件页，点「添加插件」，填 ${QQ_BUNDLE}`);
      }
      const result = await manager.installBundle(QQ_BUNDLE, { enabled: true });
      return { installed: true, application: result?.application ?? null, restart: result?.application === 'restart-required' };
    },
  };
}

// ---- 有新版时提示、点一下更新（用户 12-07：插件的热更新） ----
// 查和装都交给 DSH 自己的插件管理（listVersions / updateBundle），跟用户在「插件」页里更新是同一条路：
// 它先核对目标版本（有没有、是不是插件、跟这个 DSH 兼不兼容），装出来的包名或版本不对会自动撤回，
// 有热替换时就地换新、装坏了把旧版装回去。
// 装完能不能马上生效：DSH 有热替换时它自己重载插件；没有时文件也已经换好了，行为文件（logic.js）
// 下一个事件就由外壳换成新版（见 index.js 的 createLogicLoader）；只有外壳本身（index.js、client.js、
// rhythm.js、cordis.patch.yml、package.json 的声明）变了，才要重启 DSH。
// 只提示发布满 24 小时的版本：DSH 装包时 pnpm 不装太新的版本，会退回上一版，DSH 发现版本不对就撤回，更新必然失败。
const SELF_PACKAGE = 'dsh-xuyi-memory';
export const updateCheckMs = 6 * 3600 * 1000;
export const releaseSettleMs = 24 * 3600 * 1000;
const SHELL_FILES = ['index.js', 'client.js', 'rhythm.js', 'rotate.js', 'cordis.patch.yml'];

export function installedVersion(dir = packageDir) {
  const version = readJson(join(dir, 'package.json'))?.version;
  return typeof version === 'string' ? version : null;
}

// 外壳的指纹：这些文件只在 DSH 启动时加载一次，变了就得重启才生效。package.json 只看版本号以外的部分。
export function shellFingerprint(dir = packageDir, read = readFileSync) {
  const hash = createHash('sha256');
  for (const name of SHELL_FILES) {
    hash.update(`${name}\0`);
    try { hash.update(read(join(dir, name))); } catch { hash.update('-'); }
  }
  try {
    const manifest = JSON.parse(read(join(dir, 'package.json'), 'utf8'));
    delete manifest.version;
    hash.update(JSON.stringify(manifest));
  } catch { hash.update('-'); }
  return hash.digest('hex');
}

// 从 DSH 列出的新版本（新的在前）里挑能装的：正式版、没废弃、是插件、跟这个 DSH 兼容、发布满一天。
export function pickUpdate(versions, now = Date.now(), settleMs = releaseSettleMs) {
  for (const item of Array.isArray(versions) ? versions : []) {
    if (!item || typeof item.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(item.version)) continue;
    if (item.prerelease || item.deprecated || item.incompatible || item.bundle === false) continue;
    const at = Date.parse(item.publishedAt ?? '');
    if (Number.isFinite(at) && now - at < settleMs) continue;
    return item.version;
  }
  return null;
}

const updateFailureText = result => {
  const code = result?.error?.code;
  const kind = result?.packageResult?.kind;
  if (code === 'incompatible-version') return '新版要更新的 DeepSeek Harness，先升级 DSH 再更新续忆。';
  if (kind === 'network' || kind === 'timeout') return '网络不通，没下载下来。稍后再试。';
  if (kind === 'disk-full') return '磁盘满了，腾点空间再试。';
  if (code === 'bundle-in-use') return '续忆正在忙，等一会儿再试。';
  return '没更新成功，续忆还是原来的版本。可以稍后再试，或在 DSH 的「插件」页里更新。';
};

// 状态放在外壳给的 shared 对象里：行为文件换新后，新实例接着用同一份（正在更新、已更新到哪一版）。
export function createUpdater({ getPluginManager, shared = {}, current = () => installedVersion(),
  bootShell = null, shellNow = () => shellFingerprint(), now = Date.now, settleMs = releaseSettleMs,
  firstDelay = 30 * 1000, interval = updateCheckMs } = {}) {
  if (!shared.status) Object.assign(shared, { status: 'idle', latest: null, checkedAt: 0 });
  let timer = null;
  let stopped = false;
  const manager = () => { try { return getPluginManager?.(); } catch { return undefined; } };
  const view = () => ({ current: current(), status: shared.status, latest: shared.latest,
    ...(shared.message ? { message: shared.message } : {}), ...(shared.status === 'done' ? { restart: Boolean(shared.restart) } : {}),
    ...(shared.checkedAt ? { checkedAt: new Date(shared.checkedAt).toISOString() } : {}) });

  async function check() {
    if (shared.status === 'updating' || shared.status === 'done') return view();
    const host = manager();
    if (typeof host?.listVersions !== 'function' || typeof host?.updateBundle !== 'function') {
      Object.assign(shared, { status: 'manual', message: '这个版本的 DeepSeek Harness 不能自动更新插件，请在「插件」页里更新续忆。' });
      return view();
    }
    let listed;
    try { listed = await host.listVersions(SELF_PACKAGE); } catch { listed = { status: 'refused', problem: 'unknown' }; }
    if (shared.status === 'updating' || shared.status === 'done') return view();
    shared.checkedAt = now();
    if (listed?.status === 'listed') {
      const latest = pickUpdate(listed.versions, now(), settleMs);
      Object.assign(shared, { status: latest ? 'available' : 'idle', latest, message: undefined });
    } else if (listed?.problem === 'not-updatable') {
      Object.assign(shared, { status: 'manual', latest: null,
        message: '这里的续忆不是从插件市场装的（比如手动装的安装包），没法自动更新。在「插件」页删掉续忆、再添加 dsh-xuyi-memory 就能换成可以自动更新的。' });
    } else if (shared.status !== 'available') {
      // 查不到（没网、镜像不通）：不打扰，下一轮再查。
      Object.assign(shared, { status: 'idle', message: undefined });
    }
    return view();
  }

  async function update() {
    if (shared.status === 'updating' || shared.status === 'done') return view();
    if (shared.status !== 'available' && shared.status !== 'failed') return view();
    const target = shared.latest;
    const host = manager();
    if (!target || typeof host?.updateBundle !== 'function') return view();
    Object.assign(shared, { status: 'updating', message: undefined });
    let outcome;
    try { outcome = await host.updateBundle(SELF_PACKAGE, target); } catch (error) { outcome = { result: { application: 'failed', error: { code: 'operation-error', diagnostic: String(error?.message ?? error) } } }; }
    const result = outcome?.result;
    if (result?.application === 'applied') {
      Object.assign(shared, { status: 'done', version: target, restart: false });
    } else if (result?.application === 'restart-required' || result?.application === 'overridden') {
      // 包换到了别的目录（外壳看的还是旧路径），或外壳文件变了：要重启。否则行为文件下一个事件就换新。
      const moved = result.restartReason === 'package-moved' || result.application === 'overridden';
      let changed = true;
      try { changed = moved || !bootShell || shellNow() !== bootShell; } catch { changed = true; }
      Object.assign(shared, { status: 'done', version: target, restart: changed });
    } else {
      Object.assign(shared, { status: 'failed', message: updateFailureText(result) });
    }
    return view();
  }

  function schedule(delay) {
    if (stopped) return;
    timer = setTimeout(async () => {
      try { await check(); } catch { /* 下一轮再查 */ }
      schedule(interval);
    }, Math.max(0, delay));
    timer.unref?.();
  }

  return {
    get: view,
    check,
    update,
    start() {
      stopped = false;
      // 行为文件换新时不必马上再查一遍：接着上一轮的钟点。
      const since = shared.checkedAt ? now() - shared.checkedAt : Infinity;
      schedule(since >= interval ? firstDelay : interval - since);
    },
    stop() { stopped = true; clearTimeout(timer); timer = null; },
  };
}

const setupWrites = new Set(['/setup/persona', '/setup/forget-own', '/setup/install-qq', '/setup/diary-hour']);

// ---- 到点写日记：DSH 开着时每隔几分钟问一次 Python（xuyi diary-due），该不该写、几点写由它按用户设置判断 ----
export function startDiaryClock(run, { firstDelay = 15000, interval = 5 * 60 * 1000 } = {}) {
  let stopped = false;
  let timer = null;
  const tick = async () => {
    if (stopped) return;
    try { await run(); } catch { /* 这一轮不写，下一轮再试；失败原因由 callCore 记日志 */ }
    if (!stopped) { timer = setTimeout(tick, interval); timer.unref?.(); }
  };
  timer = setTimeout(tick, firstDelay);
  timer.unref?.();
  return () => { stopped = true; clearTimeout(timer); };
}

// 自动换新对话的判断（真正去换的是外壳里的 rotate.js）：私聊对话最近一轮发给模型的总量到了门槛，
// 并且隔了一阵没聊，就该换了。总量取自 DSH 每轮回复带的用量：没命中缓存的 + 命中缓存的 + 写入缓存的，
// 就是这一轮整个对话有多长。记在档案旁边的小文件里，DSH 重启后接着用。
//
// 门槛怎么来的（2026-12 实测 DSH 的 deepseek-flash 对话 + DeepSeek 价目）：
// - 每回一句，旧聊天按「命中缓存」价重读一遍；新的那句按「未命中」价，回复按输出价。
//   价目比例 命中 : 未命中 : 输出 = 0.003 : 0.15 : 0.6（高峰时段整体翻倍，比例不变，所以门槛不随时段变）。
// - 私聊实测：起步量（系统提示 + 人设 + 工具）约 1.1 万 token，每来一句对话涨约 275 token，一次回复约 90 token。
// - 一句本身的花费 ≈ 275×0.15 + 90×0.6 ≈ 96；旧聊天重读的花费 = 旧聊天长度×0.003。
//   两者相等时旧聊天约 3.2 万 token：再往上，每回一句花在「重读旧聊天」上的就超过这句话本身了。
//   起步量 1.1 万 + 3.2 万 ≈ 4.3 万，就是门槛。换对话本身几乎不花钱：新对话的开头（系统提示、人设）
//   和旧对话一样，照样命中缓存。
// - 卡不卡：命中缓存时 2 万和 40 万 token 回复都在 2–2.5 秒；缓存过期后第一句要整段重读，
//   实测 68 万 token 等了 14 秒。DeepSeek 不保证缓存留多久，隔得越久越可能过期；
//   换对话正好发生在隔了一阵以后，用户回来时对话只有起步量，不会碰上这种等待。
// - 隔多久：QQ 插件闲置 30 分钟才放掉对话，钩子这之前不动手，所以至少 30 分钟。真实私聊里，
//   同一次聊天两句最多隔不到 1 小时，两次聊天之间都隔了 12 小时以上；取 3 小时，落在这段空档中间
//   （1 小时和 12 小时的几何中点约 3.5 小时），两头都有余量：吃个饭回来不会被换，第二天再来一定换。
export const autoNewTokens = 43_000;
export const autoNewIdleMs = 3 * 3600_000;
const LENGTH_KEEP = 200;

export function promptTokensOf(usage) {
  if (!usage || typeof usage !== 'object') return null;
  const parts = [usage.inputTokens, usage.cacheReadTokens, usage.cacheWriteTokens].map(Number);
  if (!Number.isFinite(parts[0])) return null;
  return parts.reduce((sum, n) => sum + (Number.isFinite(n) && n > 0 ? n : 0), 0);
}

export function createLengthTracker({ file, now = Date.now, tokens = autoNewTokens, idleMs = autoNewIdleMs } = {}) {
  let seen = null;
  const load = () => {
    if (seen) return seen;
    seen = new Map();
    const saved = file ? readJson(file) : null;
    for (const [id, entry] of Object.entries(saved?.sessions ?? {})) {
      if (Number.isFinite(entry?.at)) seen.set(id, { tokens: Number(entry.tokens) || 0, at: entry.at });
    }
    return seen;
  };
  const save = () => {
    if (!file) return;
    try { writeJson(file, { sessions: Object.fromEntries(seen) }); } catch { /* 只影响要不要换，不能拖垮聊天 */ }
  };
  function observe(sessionId, event) {
    if (!sessionId || (event?.type !== 'user/message' && event?.type !== 'assistant/message')) return;
    const map = load();
    const at = Number.isFinite(event.time) ? event.time : now();
    const entry = map.get(sessionId) ?? { tokens: 0, at };
    entry.at = Math.max(entry.at, at);
    const size = event.type === 'assistant/message' ? promptTokensOf(event.data?.usage) : null;
    if (size !== null) entry.tokens = size;
    map.delete(sessionId);
    map.set(sessionId, entry);
    while (map.size > LENGTH_KEEP) map.delete(map.keys().next().value);
    save();
  }
  // 只换私聊：群里大家共用一个对话，换了以后续忆也不给群聊递「上次聊到哪」。
  function shouldStartFresh({ scope, sessionId } = {}) {
    if (scope !== 'c2c' || !sessionId) return false;
    const entry = load().get(String(sessionId));
    return Boolean(entry && entry.tokens >= tokens && now() - entry.at >= idleMs);
  }
  return { observe, shouldStartFresh, get: id => load().get(id) };
}

// ---- 装续忆之前的聊天 ----
// 续忆只在装上以后才开始存，之前在 QQ 上聊过的话不在档案里。QQ 插件登记着每个好友、每个群眼下用的那个对话，
// 对话文件里有装续忆之前的全部消息：读出来按平时同样的格式生成入档行（消息 ID 一样，入档自动去重），
// 再问档案里已经有几条，剩下的就是「还没导入的」。已经被 /new 换掉的旧对话，QQ 插件没留下是哪个好友的，导不了。
export const historyBatch = 400;
const historyCacheMs = 60 * 1000;

export function historyRows(scope, sessionId, events) {
  const rows = [];
  for (const event of events ?? []) {
    if (scope.kind === 'group') rows.push(...archiveGroupEvents(scope.hash, sessionId, event));
    else { const row = archiveEvent(scope.hash, sessionId, event); if (row) rows.push(row); }
  }
  return rows;
}

export async function readSessionEvents(persistence, sessionId, signal) {
  if (typeof persistence?.open !== 'function') return null;
  let handle;
  try { handle = await persistence.open(sessionId, 'read', { signal }); }
  catch { return null; }   // 对话文件不在了（被删了、或从没写过盘）
  try {
    const result = await handle.read(0, Number.MAX_SAFE_INTEGER, { signal });
    return Array.isArray(result?.events) ? result.events : null;
  }
  finally { try { await handle.close(); } catch { /* 只读句柄，关不上也不影响 */ } }
}

export function createHistory({ prefsFile, getPersistence, core, serial = run => run(), now = Date.now, signal } = {}) {
  let cached = null;
  let running = null;

  async function collect(onlySession = null) {
    const persistence = getPersistence?.();
    if (typeof persistence?.open !== 'function') return null;
    const mapping = readJson(prefsFile)?.sessionIds;
    if (!mapping || typeof mapping !== 'object' || Array.isArray(mapping)) return { rows: [], sessions: 0 };
    // 和实时入档一样，归属不唯一的对话不能写进任何一个联系人的档案。
    const counts = new Map();
    for (const id of Object.values(mapping)) counts.set(id, (counts.get(id) ?? 0) + 1);
    const rows = [];
    let sessions = 0;
    for (const [key, sessionId] of Object.entries(mapping)) {
      if (typeof sessionId !== 'string' || !sessionId || (onlySession && sessionId !== onlySession)) continue;
      if (counts.get(sessionId) !== 1) continue;
      const scope = scopeOfKey(key);
      if (!scope) continue;
      const events = await readSessionEvents(persistence, sessionId, signal);
      if (!events) continue;
      const found = historyRows(scope, sessionId, events);
      if (found.length) { sessions++; rows.push(...found); }
    }
    return { rows, sessions };
  }

  // 还有多少句没导入。一分钟内复用上次的结果：页面每次打开都会问。
  async function scan({ force = false } = {}) {
    if (!force && cached && now() - cached.checkedAt < historyCacheMs) return cached;
    const found = await collect();
    if (!found) return { available: false, pending: 0, sessions: 0 };
    const { known } = found.rows.length
      ? await core(['known', '-'], JSON.stringify(found.rows.map(row => [row.scope, row.event_id])))
      : { known: 0 };
    cached = { available: true, pending: Math.max(0, found.rows.length - known), total: found.rows.length,
               sessions: found.sessions, checkedAt: now() };
    return cached;
  }

  async function ingest(rows) {
    let inserted = 0;
    for (let i = 0; i < rows.length; i += historyBatch) {
      if (signal?.aborted) throw new Error('续忆已停用');
      const result = await serial(() => core(['ingest', '-'], JSON.stringify(rows.slice(i, i + historyBatch))));
      if (!Array.isArray(result)) throw new Error('入档没有返回结果');
      inserted += result.filter(status => status === 'inserted').length;
    }
    return inserted;
  }

  // 全部导入：入档按消息 ID 去重，已经在的不会重复，用户删掉的也不会被补回来。
  function importAll() {
    running ??= (async () => {
      try {
        const found = await collect();
        if (!found) throw new Error('读不到 DSH 的对话记录');
        const imported = await ingest(found.rows);
        cached = null;
        return { imported, ...(await scan({ force: true })) };
      } finally { running = null; }
    })();
    return running;
  }

  // 自动换对话之前：把这一个对话里还没入档的补进去。补不进去就抛错，调用方不换。
  async function settle(sessionId, key) {
    // 批量扫描可以跳过读不到的对话；换新不能把它当作空对话，也不能替别的好友补档。
    const scope = scopeOfKey(key);
    const checkOwner = () => {
      if (scope?.kind !== 'c2c' || resolvePeer(prefsFile, sessionId) !== scope.hash)
        throw new Error('无法确认旧对话归属');
    };
    checkOwner();
    const events = await readSessionEvents(getPersistence?.(), sessionId, signal);
    if (!events) throw new Error('读不到 DSH 的对话记录');
    checkOwner();
    const rows = historyRows(scope, sessionId, events);
    if (!rows.length) return 0;
    const { known } = await core(['known', '-'], JSON.stringify(rows.map(row => [row.scope, row.event_id])));
    checkOwner();
    if (known >= rows.length) return 0;
    cached = null;
    const inserted = await ingest(rows);
    checkOwner();
    return inserted;
  }

  return { scan, importAll, settle, collect };
}

export function createBoardRoute(getBoard, setup = null, updater = null, history = null) {
  let lastManualCheck = 0;
  return async (req, res) => {
    const reply = (status, body, type = 'text/plain; charset=utf-8', extra = {}) => {
      res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extra });
      res.end(body);
    };
    const json = (status, data) => reply(status, JSON.stringify(data), 'application/json; charset=utf-8');
    if (!loopbackHost.test(String(req.headers?.host ?? ''))) return reply(403, '只允许本机打开日记本');
    const raw = String(req.url ?? '');
    let parsed;
    try { parsed = new URL(raw, 'http://local'); } catch { return reply(404, '没有这个页面'); }
    if (raw.split('?')[0].includes('..') || !parsed.pathname.startsWith('/xuyi')) return reply(404, '没有这个页面');
    const rest = parsed.pathname.slice('/xuyi'.length);
    if (updater && rest === '/setup/update') {
      try {
        if (req.method === 'GET') {
          // 「检查更新」按钮：带 ?check=1 时现查一次，一分钟内最多一次。
          if (parsed.searchParams.get('check') === '1' && Date.now() - lastManualCheck > 60 * 1000) {
            lastManualCheck = Date.now();
            return json(200, await updater.check());
          }
          return json(200, updater.get());
        }
        if (req.method !== 'POST') return reply(405, '只收 GET、POST', undefined, { Allow: 'GET, POST' });
        if (req.headers['x-xuyi-setup'] !== '1') return reply(403, '缺少引导请求头');
        if (!/^application\/json(?:\s*;|$)/i.test(String(req.headers['content-type'] ?? ''))) return reply(415, '要 JSON');
        return json(200, await updater.update());
      } catch (error) {
        return json(500, { error: String(error?.message ?? error).split(/\r?\n/)[0].slice(0, 300) });
      }
    }
    if (history && rest === '/setup/history') {
      try {
        if (req.method === 'GET') return json(200, await history.scan());
        if (req.method !== 'POST') return reply(405, '只收 GET、POST', undefined, { Allow: 'GET, POST' });
        if (req.headers['x-xuyi-setup'] !== '1') return reply(403, '缺少引导请求头');
        if (!/^application\/json(?:\s*;|$)/i.test(String(req.headers['content-type'] ?? ''))) return reply(415, '要 JSON');
        return json(200, await history.importAll());
      } catch (error) {
        return json(500, { error: String(error?.message ?? error).split(/\r?\n/)[0].slice(0, 300) });
      }
    }
    if (setup && setupWrites.has(rest)) {
      if (req.method !== 'POST') return reply(405, '只收 POST', undefined, { Allow: 'POST' });
      // 别的网页能发表单，但带不了自定义头、也不会被我们答复预检：这两条挡住跨站提交。
      if (req.headers['x-xuyi-setup'] !== '1') return reply(403, '缺少引导请求头');
      if (!/^application\/json(?:\s*;|$)/i.test(String(req.headers['content-type'] ?? ''))) return reply(415, '要 JSON');
      try {
        const body = JSON.parse((await readBody(req, 192 * 1024)) || '{}');
        const action = rest === '/setup/persona' ? setup.persona(body)
          : rest === '/setup/forget-own' ? setup.forgetOwn(body)
          : rest === '/setup/diary-hour' ? setup.diaryHour(body) : setup.installQq();
        return json(200, await action);
      } catch (error) {
        return json(error?.status ?? 400, { error: String(error?.message ?? error).split(/\r?\n/)[0].slice(0, 300) });
      }
    }
    if (req.method !== 'GET' && req.method !== 'HEAD'
        && !(req.method === 'POST' && boardWrites.has(rest))) return reply(405, '只读', undefined, { Allow: 'GET, HEAD, POST' });
    if (req.method === 'POST' && rest === '/api/restore') {
      if (req.headers['x-xuyi-setup'] !== '1') return reply(403, '缺少引导请求头');
      if (!/^application\/json(?:\s*;|$)/i.test(String(req.headers['content-type'] ?? ''))) return reply(415, '要 JSON');
    }
    if (setup && rest === '/setup/state') {
      try { return json(200, await setup.state()); }
      catch (error) { return json(500, { error: String(error?.message ?? error).slice(0, 300) }); }
    }
    if (parsed.pathname === '/xuyi') return reply(302, '', undefined, { Location: '/xuyi/' });
    if (!boardPaths.has(rest)) return reply(404, '没有这个页面');
    let board;
    try { board = await getBoard(); }
    catch { return reply(503, unavailablePage, 'text/html; charset=utf-8'); }
    const query = new URLSearchParams(parsed.search);
    query.delete('t');
    if (rest !== '/font/ZCOOLKuaiLe.ttf') query.set('t', board.token);
    const target = board.url + rest + (query.size ? '?' + query : '');
    const payload = req.method === 'POST' ? await readBody(req, rest === '/api/restore' ? restoreLimit : 4096) : undefined;
    await new Promise(done => {
      const requestHeaders = req.method === 'POST'
        ? { 'Content-Type': String(req.headers['content-type'] ?? 'application/json') } : undefined;
      const upstream = httpRequest(target, { method: req.method, timeout: 30000,
        headers: requestHeaders }, answer => {
        const headers = {};
        for (const name of passHeaders) if (answer.headers[name] !== undefined) headers[name] = answer.headers[name];
        res.writeHead(answer.statusCode ?? 502, headers);
        answer.on('data', chunk => res.write(chunk));
        answer.on('end', () => { res.end(); done(); });
        answer.on('error', () => { res.end(); done(); });
      });
      upstream.on('timeout', () => upstream.destroy(new Error('timeout')));
      upstream.on('error', () => { reply(503, unavailablePage, 'text/html; charset=utf-8'); done(); });
      upstream.end(payload);
    });
  };
}

// 续忆保存后才启用。配置变化才重读，旧外壳或读不到时沿用 QQ 结果。
// 缓存保存在外壳，替换 logic.js 时仍对同一会话生效。
export function livePersona({ state, profileDir, prefs, core }) {
  const file = join(profileDir, 'cordis.patch.yml');
  function stamp() {
    try {
      const st = statSync(file, { bigint: true });
      return [st.ino, st.ctimeNs, st.mtimeNs, st.size].join(':');
    } catch { return null; }
  }
  async function refresh() {
    const version = stamp();
    if (!version) return null;
    if (state.personaCache?.version === version) return state.personaCache.pair;
    const pair = await core(['persona-current', '--profile', profileDir]);
    if (stamp() !== version) return null;
    state.personaCache = { version, pair };
    return pair;
  }
  async function saved() {
    state.personaActive = true;
    state.personaCache = null;
    try {
      const pair = await refresh();
      return Boolean(state.personaHook && pair?.directPrompt && pair?.groupPrompt);
    } catch { return false; }
  }
  async function applyLivePersona(assembled, agent) {
    if (!state.personaActive || !agent?.id || !Array.isArray(assembled?.sections)) return assembled;
    const scope = resolveScope(prefs, agent.id);
    if (!scope) return assembled;
    const pair = await refresh();
    const text = scope.kind === 'group' ? pair?.groupPrompt : pair?.directPrompt;
    if (typeof text !== 'string' || !text.trim()) return assembled;
    const name = 'qqbot:scope-prompt';
    const existing = assembled.sections.find(section => section.name === name);
    if (existing?.text === text) return assembled;
    const sections = existing
      ? assembled.sections.map(section => section.name === name ? { ...section, text } : section)
      : [...assembled.sections, { name, order: 90, text }];
    return { ...assembled, sections };
  }
  return { saved, applyLivePersona };
}

export function create(ctx, config = {}, host) {
  const { runtime, dbPath, prefs, peerOf, routeFile, lifetime, state, warn } = host;
  const scopeOf = id => {
    const found = resolveScope(prefs, id);
    if (!found) return null;
    return (found.kind === 'group' ? 'qq:group:' : 'qq:c2c:') + found.hash;
  };
  const autoDeadline = Number.isFinite(config.autoDeadline) ? config.autoDeadline : defaultAutoDeadline;
  const board = config.diary === false ? null : boardManager(runtime, dbPath);
  const profileDir = resolve(config.profileDir ?? profileDirOf());
  const core = (args, input) => callCore(runtime, dbPath, args, input, lifetime.signal);
  const live = livePersona({ state, profileDir, prefs, core });
  const setup = board ? createSetup({ profileDir, prefsPath: prefs,
    prepareState: () => prepareStateOf(runtime),
    getPluginManager: () => { try { return ctx.get?.('pluginManager'); } catch { return undefined; } },
    core: async (args, input) => {
      const result = await core(args, input);
      if (args[0] === 'persona' && args.includes('--apply') && result.applied) {
        result.live = await live.saved();
        result['提示'] = result.live ? '下一条 QQ 消息生效' : '已保存，请重启 DSH 加载';
      }
      return result;
    } }) : null;
  // 外壳的指纹在 DSH 启动、行为文件第一次创建时记下；之后换新的行为文件沿用这一份，用来判断更新后要不要重启。
  if (state && !state.bootShell) { try { state.bootShell = shellFingerprint(); } catch { state.bootShell = null; } }
  const updater = config.updateCheck === false || runtime.mode !== 'packaged' ? null : createUpdater({
    getPluginManager: () => ctx.get?.('pluginManager'),
    shared: state ? (state.update ??= {}) : {},
    bootShell: state?.bootShell ?? null,
  });
  // 入档要排在平时的写入后面（同一个档案只让一个进程写），跟 onSessionEvent 共用 state.pending 这条队。
  const serial = job => { const run = state.pending.then(job); state.pending = run.catch(() => {}); return run; };
  const history = createHistory({ prefsFile: prefs, signal: lifetime.signal, serial,
    getPersistence: () => { try { return ctx.get?.('sessionPersistence'); } catch { return undefined; } },
    core: (args, input) => callCore(runtime, dbPath, args, input, lifetime.signal) });
  const route = board ? createBoardRoute(board.get, setup, updater, history) : null;
  const lengths = config.autoNew === false ? null : createLengthTracker({
    file: join(dirname(dbPath), 'session-length.json'),
    tokens: Number.isFinite(config.autoNewTokens) && config.autoNewTokens > 0 ? config.autoNewTokens : autoNewTokens,
    idleMs: Number.isFinite(config.autoNewIdleHours) && config.autoNewIdleHours >= 0 ? config.autoNewIdleHours * 3600_000 : autoNewIdleMs,
  });
  let stopBoardNotes = null;
  let stopClock = null;

  const tickClock = () => lifetime.signal.aborted ? undefined
    : callCore(runtime, dbPath, ['diary-due'], undefined, lifetime.signal);

  function start() {
    updater?.start();
    if (config.diaryClock !== false) {
      // 到了用户设的钟点（默认晚上十点）把当天写成日记并定稿；DSH 没开错过的，补写前一天。
      stopClock = startDiaryClock(tickClock);
    }
    if (config.boardNotes !== false) {
      // 看板请求落在数据库旁边；空目录时只是每两秒 stat 一下。
      stopBoardNotes = startBoardNotes(ctx, {
        dir: join(dirname(dbPath), 'board-bridge'),
        interval: Number.isFinite(config.boardNotesInterval) ? config.boardNotesInterval : 2000,
        route: () => resolveNoteRoute(ctx, config.boardNotesModel, state.learnedRoute),
        maxTokens: Number.isFinite(config.noteMaxTokens) ? config.noteMaxTokens : 400,
        timeoutMs: Number.isFinite(config.noteTimeoutMs) ? config.noteTimeoutMs : 12000,
        warn,
      });
    }
  }

  function dispose() {
    updater?.stop();
    stopClock?.();
    stopClock = null;
    stopBoardNotes?.();
    stopBoardNotes = null;
    board?.stop();
  }

  function handleRoute(req, res) {
    return route ? route(req, res) : undefined;
  }

  function onSessionEvent(session, event) {
    const scope = scopeOf(session?.id);
    if (event?.type === 'turn/end') state.turns.delete(session?.id);
    if (!scope || lifetime.signal.aborted) return;
    if (scope.startsWith('qq:c2c:')) lengths?.observe(session.id, event);
    if (event.type === 'request/header') {
      const chosen = routeOf(event.data?.header?.config);
      if (chosen && (state.learnedRoute?.provider !== chosen.provider || state.learnedRoute?.model !== chosen.model)) {
        state.learnedRoute = chosen;
        try { writeJson(routeFile, { ...chosen, at: new Date().toISOString() }); } catch { /* 只是提示 */ }
      }
    }
    if (event.type === 'turn/start') {
      // One state snapshot per session (on by default; sessionSnapshot:false turns it off).
      // Real chat showed why: after a new session she greeted "好久不见" minutes after the
      // previous one ended. Eligibility survives until a
      // pre-step actually attempts it, so a write backlog cannot swallow it.
      state.turns.set(session.id, { autoUsed: false, toolCalls: 0, peer: scope,
        snapshot: config.sessionSnapshot !== false && !state.snapshotted.has(session.id)
          && !scope.startsWith('qq:group:') });
    }
    // 群聊：一条消息里带好几行历史，拆成多行各自归档（发送人各自署名）。
    const rows = scope.startsWith('qq:group:')
      ? archiveGroupEvents(scope.slice('qq:group:'.length), session.id, event)
      : [archiveEvent(scope.slice('qq:c2c:'.length), session.id, event)].filter(Boolean);
    if (!rows.length) return;
    // 正在写的时候新来的消息先攒着，上一批写完后一次写进去：每次启动 Python 要半秒左右，
    // 一句一启动的话，消息来得快（群聊刷屏、长时间连聊）就排不过来，以前排满 128 句就开始丢。
    // 上限只防内存失控，正常聊天碰不到。
    if (state.queueSize >= 5000) {
      warn('续忆写入积压，跳过一条会话事件');
      return;
    }
    state.queueSize++;
    state.batch ??= [];
    state.batch.push(rows);
    if (state.batchQueued) return;
    state.batchQueued = true;
    let taken = [];
    state.pending = state.pending.then(async () => {
      state.batchQueued = false;
      taken = state.batch.splice(0);
      if (!lifetime.signal.aborted) await callCore(runtime, dbPath, ['ingest', '-'], JSON.stringify(taken.flat()), lifetime.signal);
    }).catch(() => {
      if (!lifetime.signal.aborted) warn(`续忆未能保存 ${taken.length} 条会话事件`);
    }).finally(() => { state.queueSize -= taken.length; });
  }

  function recallText(agent) {
    const turn = state.turns.get(agent?.id);
    if (!turn?.autoContext || lifetime.signal.aborted || scopeOf(agent.id) !== turn.peer) return '';
    // 开场快照只是背景（上次聊到哪），不占本轮查询：新会话第一句就是问题时，模型仍要能查。
    if (!turn.autoSnapshot) turn.autoUsed = true;   // 问句触发的自动重点算本轮一次查询
    return turn.autoContext;
  }

  async function recallPreStep({ agent, messages, signal }, next) {
    // DSH assembles prompt sections before this hook and refreshes runtime contexts after it.
    const decision = await next();
    const sessionId = agent?.id;
    const turn = state.turns.get(sessionId);
    if (decision.kind !== 'enter' || !turn || turn.toolCalls > 0 || turn.autoUsed || turn.autoContext
        || lifetime.signal.aborted || signal.aborted) return decision;
    // 群聊：只在她要回话、且这句像在问记忆时，查本群的记忆（不碰私聊）；没有开场快照。
    const group = turn.peer.startsWith('qq:group:');
    const users = messages.filter(message => message.source?.kind === 'user');
    if (users.length !== 1 || !decision.messages.includes(users[0])) return decision;
    // 先看这一轮要不要查，再决定等不等存档：闲聊不查，就不该为存档白等（每句要启动一次 Python，
    // 约半秒，档案越大越久），否则每条回复都被拖慢。
    let asked = null;
    let query = '';
    if (group) {
      turn.speaker = groupSpeaker(users[0]);
      asked = groupQuestion(users[0]);
      if (!asked) return decision;
    } else {
      query = userText(users[0], config.autoRelated === true);
      if (!query && !turn.snapshot) return decision;
    }
    // The host enters this hook right after emitting the user message, so its own write is
    // usually still in flight. Wait for it (bounded); skipping here meant never auto-recalling.
    if (state.queueSize > 0) {
      let timer;
      const drained = await Promise.race([state.pending.then(() => true),
        new Promise(done => { timer = setTimeout(done, writeWait, false); })]);
      clearTimeout(timer);
      if (!drained || state.queueSize > 0 || state.turns.get(sessionId) !== turn
          || lifetime.signal.aborted || signal.aborted) return decision;
    }
    const scope = scopeOf(sessionId);
    if (!scope || turn.peer !== scope) return decision;
    if (group) {
      const groupSignal = AbortSignal.any([signal, lifetime.signal, AbortSignal.timeout(autoDeadline)]);
      try {
        const result = await callCore(runtime, dbPath, ['recall', scope, '--group', '--speaker', asked.speaker,
          '--budget', String(groupBudget), ...(isAboutHer(asked.text) ? ['--her'] : []), '--', asked.text],
        undefined, groupSignal);
        if (!groupSignal.aborted && state.turns.get(sessionId) === turn && scopeOf(sessionId) === scope) {
          turn.autoContext = checkedContext(result, groupBudget);
        }
      } catch {
        // 查不到就照常回话，工具还能用。
      }
      return decision;
    }
    turn.snapshot = false;
    if (!query) state.snapshotted.add(sessionId);
    const lookupSignal = AbortSignal.any([signal, lifetime.signal, AbortSignal.timeout(autoDeadline)]);
    try {
      const args = query
        ? ['recall', scope, '--highlight-only', '--budget', String(autoBudget),
           ...(config.autoRelated === true ? ['--related'] : []),
           ...(isAboutMe(query) ? ['--about-me'] : []), ...(isAboutHer(query) ? ['--her'] : []), '--', query]
        : ['snapshot', scope, '--budget', String(snapshotBudget), '--session', String(sessionId)];
      const budget = query ? autoBudget : snapshotBudget;
      const result = await callCore(runtime, dbPath, args, undefined, lookupSignal);
      if (!lookupSignal.aborted && state.turns.get(sessionId) === turn && scopeOf(sessionId) === scope) {
        turn.autoContext = checkedContext(result, budget);
        turn.autoSnapshot = !query;
      }
    } catch {
      // Leave the manual lookup available if the automatic read fails or times out.
    }
    return decision;
  }

  function isPrivatePeer(agent) {
    // 名字保留：私聊和群聊都算「已识别的 QQ 会话」。
    return Boolean(scopeOf(agent?.id));
  }

  async function toolExecute(args, exec) {
    const sessionId = exec?.agent?.id;
    const scope = scopeOf(sessionId);
    const turn = state.turns.get(sessionId);
    if (!scope || !turn || turn.peer !== scope || lifetime.signal.aborted) return '续忆只在已识别的 QQ 会话轮次开放。';
    // 每轮最多查 maxLookups 次（默认 2，自动重点也算一次）：真机上模型查完常想换个关键词再查，
    // 一次就拦会让它只能凭第一次的结果答。快照不算。
    const maxLookups = Math.min(3, Math.max(1, Number.isInteger(config.maxLookups) ? config.maxLookups : 2));
    if ((turn.autoUsed ? 1 : 0) + turn.toolCalls >= maxLookups) return `本轮已经查过${maxLookups === 1 ? '一' : maxLookups === 2 ? '两' : '三'}次续忆。`;
    const query = typeof args?.query === 'string' ? args.query.trim() : '';
    if (!query || Array.from(query).length > 120) return '请使用 1 到 120 字的查询。';
    turn.toolCalls++;
    const signal = exec.signal ? AbortSignal.any([exec.signal, lifetime.signal]) : lifetime.signal;
    try {
      await state.pending;
      if (state.turns.get(sessionId) !== turn || scopeOf(sessionId) !== scope || signal.aborted) return '会话已切换或查询已取消。';
      const result = await toolRecall(runtime, dbPath, scope, toolBudget, query, signal, turn.speaker);
      if (state.turns.get(sessionId) !== turn || scopeOf(sessionId) !== scope || signal.aborted) return '会话已切换或查询已取消。';
      return checkedContext(result, toolBudget) || `这次查询没有找到可用原文。${recallMissHint}`;
    } catch {
      return '续忆查询暂时不可用。';
    }
  }

  // 外壳的 rotate.js 在 QQ 好友来消息、眼下没有活着的对话时问这一句。
  // 换之前先把旧对话里还没入档的（多半是装续忆之前聊的）补进档案：换了以后那段话就再也不会发给模型了，
  // 档案里没有的话她就真忘了。补不进去就这次不换，下次再来再试。
  async function shouldStartFresh(info) {
    if (lifetime.signal.aborted || !lengths?.shouldStartFresh(info)) return false;
    try {
      await history.settle(info.sessionId, info.key);
      return !lifetime.signal.aborted;
    } catch {
      warn('续忆没能先把旧对话补进档案，这次不换新对话。');
      return false;
    }
  }

  return { start, dispose, handleRoute, onSessionEvent, shouldStartFresh, applyLivePersona: live.applyLivePersona,
    recallText, recallPreStep, isPrivatePeer, toolExecute, tickClock };
}
