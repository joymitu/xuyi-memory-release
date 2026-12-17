"""Persona presets shipped with the plugin.

Each preset is a data file: a ready-to-paste companion persona whose memory
manners encode the naturalness rules (relative time, one proactive mention
per turn, honest uncertainty, graceful corrections, sensitive silence).
Personas are text for the host's own prompt config — the plugin never edits
host configuration itself.
"""
import json
import shutil
from datetime import datetime
from hashlib import sha256
from pathlib import Path

from .store import MemoryError

ROOT = Path(__file__).resolve().parent / "personas"
REQUIRED = ("name", "label", "description", "systemPrompt")

# 识别旧版写入 QQ 配置的预设。只匹配完整提示词，用户改过的仍是自定义人设。
# 前两项分别覆盖 1.0.2–1.0.3 和 1.0.4–1.0.5 的完整私聊提示词。
LEGACY_PROMPT_HASHES = {
    "aojiao": (
        "543f78b05716c24eb7928d0885b578af8c849d8faecd27f694ba85b6d33c6335",
        "8974af2c3d5540dde4344b1f6d14b41a67fbf460ca3682955c590196d12ac451",
        "eee65490f5bb7c9aee564448411ba4ecb679c042406e1718eb6f75c60b44eb96",
        "1068a0493efb5a71a64b57c6af46ab065f7ac4ab47b46b18183f4ce48096c6be",
        "4e97742e74a887a69faff4ac9c9f5c2472d31c03f75e68ce6853d04e6c19dc40",
    ),
    "chenjing": (
        "bafdefb37476fdeaf369d3172833a029e3d1c01582ba7bf97ea76ef704c7c46b",
        "6ec98d4b230f84bff9921c7f66bbcdc45aa2d54759c3294956faba95bb59b916",
        "9a93887abfd776720a11e85039642f310aca3fe5373f40649f04bfdee88a5fa8",
        "f9a81b24b944780085ed6b871ef5b267a4057fa4d03b612a4b6c1db390411501",
        "10cfeb4155721e022e84ba07b0666cf4305194e71228ade261f4f1ab524aa842",
    ),
    "deepseek": (
        "ef9ed078ad8ad771bccab863e205cdefb3a7d5d411394a3de49d0cd29b50bca0",
        "ef277264f413e43f9e0ee3fe4e5a256c1019ef9f1ebbc7458c34f7c15fc1646a",
        "767d39dfc92036e4341accbdd06de0a387149795ec437583af8958a92aa3d00b",
        "33450f23f0722eac596b0d1abf56b822e3f42fd16be6e9ebd495843c47167f73",
        "34bc2ae8bda9df4eb4f8900abaf96d9b37425f14ea749221a7b6a339803c957b",
    ),
    "dushe": (
        "4f39500cd35280c2be7e5d909e85e92b5f98371efeaf4bc086d95fe6cdbda491",
        "795cbad0c67bc3ba05c5ae38214c8d6c373813d10c65d0583a734e65dc006a1e",
        "3f4687e8d6ab1072c634d0654fec5641c20337edd6b9c4d9d8dec105dc918fe5",
        "e4ff960adac996945a6229eb20bee7dc0c878b2112c9edd62770fc8383695990",
        "f74fb000ea0d9f93bc6e2be9196b52f0f05a56c39659ea2053722f01338d9c03",
    ),
    "gaoleng": (
        "4b4517f92639fcb17223f2075c3d2c529d5e9e6857a6d2f918eb9d742967ba42",
        "e4038e0d215d242f9e39a88d89389d18e08ba80911dd0aecaf83d12215e361f3",
        "edf75947baa51b268f8875a473f08510972e234e689ecd2bf687a79f89c30d10",
        "0b8e38dfa12bcd12ff814e688718fe5c208983047ee3c9c163fcd6005bc2c8fe",
        "f2102c8f76f3bccf3c984b4ffb93f67b9018ef2cae3de0ef8669c044773d858c",
    ),
    "ruanmeng": (
        "1b46a4de1192a4d5a536faf3b389204cb82d36d82a8a89c99cd2e1f6fa85cf11",
        "c3f4ee0f636f997086ff768d09fbf516fd6652eac9714551ea29815ba2919937",
        "da4455952421f815b2923afe94d2e2be98cbe446a0dc7b18eb3b647b692e6067",
        "b6e886f124dc626abb22b2377e49d89d00ae9875badb2a8fe2c856b89bcdeb44",
        "f66efa498b3b74f7683d1666eed5d7971102dceb2851db5bc77e2a4fbb9cacb2",
    ),
    "wenrou": (
        "168bed2b3c358a2a6d81283d06b0341b1d487504118cfb25dfd15b01909d1375",
        "bbfb8f1dc96f10d034538e961e86d600f8d0f71f2c0aeba11284b25f538016c0",
        "2e33a4341d134004e84e73d24b387d154b149523f940eeb5ed67a383cb029630",
        "4fadda9debea86fadcb3a65591575761327f238a7656116663f2211616fc3b57",
        "6219e4a51c2c66b9a37078f08512310acd32a0bc39b8e10203fe5421a48bc57b",
    ),
    "wenrun": (
        "bb24f7fe736d1e9d750459a689ab272876109a47cf178bcabb58aea0691d78af",
        "904698f0137fe44290192c66082922b4051f1733723e80188052b8d4f3e1e975",
        "c583f32de2f3f22ef8a23a22a0b4dd59f69a6daef32cb2025f1aed9e33bd43e1",
        "91ec8f0fe44c9b948cfdba77855eb3684eb6f2fce2dac8d8b55ee13588642d26",
        "bc653d1146fafb5aef779ab111b9162ade618d46d79dbe9a8022d99b227f4d0b",
    ),
    "yangguang": (
        "4d15549443119e6517e22c786a5de5627bd78803f91081996f5739de07dd2d79",
        "5a0a58226b6da42633880bab4b79d3bd32379d51635e5fcc88deb915658e2c9d",
        "a1b7226946ae319bbab40d32d30f1397f4e157d573da7c455f35827c92c11b11",
        "94442e1f200429318fa0a6ed6a69710cba3ddc36aaf966d97b627f608edc1d4a",
        "28f697e0836bd04c1b95d13ee309eb8d1549e4aac7b285ccf5773e55a8ac5c22",
    ),
    "yuanqi": (
        "3dadbc58ede75475fc095245a9d1e9abeef227832093e14ea30e45c7bc1cc566",
        "f03326d1cca266969063bc3696df4629577302adb406bd10354aa55ac03dfb93",
        "68ad0992bcc890823d0b2df7d648a566cb470d79971129c946da520b5dfea591",
        "b34c279f268d045169caca276422619599fd26793a60861461c0b02b73d3be6d",
        "483b4e054ce31d91e36523d588a21c2356148b946c5f28575c03893bf47398e9",
    ),
    "zhixing": (
        "4397b99951f5ce48f8556f86cbd391f0c4cf311839bded50561082d18d5cbf06",
        "da08d71bd02157fb7c4971d68ed0111b3a93752fecfffa24581d3da27f63d6a5",
        "172380bb160a3cfdc2540f8dd5859c05ca070e0003e6a26d3c749cbbfaf66b9a",
        "40ccc8b6749059c33a567ed9077ec258dcd90808033c56a7a0c517480fbab0e2",
        "477c4e9c5e6a0366e24e8236562251b836564fb9b33610f27f8d833d240c4cea",
    ),
}


# 本机短版支持独立修改群聊，只有两份全文都未改动时才提示更新。
SHORT_PRESET_PAIRS = {
    "aojiao": "88a322e16d660dfa82a2f6ac2a3e2ade03abf2247b399449f2a7b60c71c513a5",
    "chenjing": "1dae0fd9e7eb5d08a2e7ddd2128005f41a13c0c8373091d0b3ea6797bb311460",
    "deepseek": "45b27b27d5684e289440d2808973788317b1a38d6e6db6c691f5e39c142bfc0f",
    "dushe": "e4ca9d945d02504e635fca08fa63716949e1b49bb35ab5bb7289c50b67f6c548",
    "gaoleng": "8e0ff9590989bb9d51cebcc16d71dc887d64882e7d718040f0014c3124158383",
    "ruanmeng": "f3afaf08edc518c2b35393170c169bdd5c0b5f6f1744381afe7dcd5249072a52",
    "wenrou": "e6b8b67633f439818a41bb4ebf1e56a82d0d9022d557b7d22b6b0b6b06a5b38f",
    "wenrun": "fb3140bfc7d0f5ed85f9ba5533dd458aa640f46c6d3bf66b890251a0a3605131",
    "yangguang": "5a3d773b78193d62e1db1bd26ab80245dd260ea73841e3addba67373d3d3da96",
    "yuanqi": "966e09e9681e01c5fa0fb3d8d9111e9cac2ee69499c1a8ec7a3b3ce836ba9360",
    "zhixing": "289af5d0021ebd6db3f83f0ceec55306436a80da07a41015eb3bfcbf4b2e50f9"
}

# 旧版两份提示词均未修改时，才提供预设升级。
LOCAL4_PAIRS = {
    "aojiao": "b340931c80396177e8cb041caa68988832cf8330a934a5ac5e82daae15f8f09e",
    "chenjing": "9fc946f7bd7440f33f2867b0fdf9398db5e27511687f9ed5817f5a79d968bcee",
    "deepseek": "0f41365f4de09656d790ed5cc7a3e0577df31550413e4495b5a25dcb170f2433",
    "dushe": "c8ceae6cdedb8e3289e7b5db06dabef8e495e8d367951a0b8021bd23daba417a",
    "gaoleng": "e26d7180a8054415350f921e824d9ea1e499aeb6d83f0af88afe9f02c1b283b5",
    "ruanmeng": "8141fe56a6731c40b6c258dca08b77726b163e10c89bad64b1bf30f22a2e0ab9",
    "wenrou": "efb6bf7c539a3ebcce14b611f89ff31ee07208ef6c91563a276ade2474140982",
    "wenrun": "c84b17bdb2d93e25eb82a52d6217a95e4448af33524ae5694289e828dbe9f609",
    "yangguang": "576733548540fb207534506a1b3a7909b09abd25d855cf845fb2b8d12a31d39c",
    "yuanqi": "df2fdae00ef1dbd2a094061c9643f2873dbea0f8ca126cf76c4a026408e92056",
    "zhixing": "9fe6ccc175f688f754251771b7d57fe5538ae2b98e7d7c032780806dbf3c2744"
}

CHAT_STYLE_HEADING = "在 QQ 上发消息的样子："  # 仅用于读取旧版
GROUP_STYLE = "群聊中请保护个人隐私，不透露或暗示私聊内容。"


# 群里什么时候回：mention = 只在 @ 她时回（宿主默认）；all = 群里每条消息都会触发她回。
GROUP_REPLY = {"mention": True, "all": False}

def compose_prompt(persona):
    persona = persona.strip()
    if not persona:
        raise MemoryError("人设内容不能为空")
    return persona


def compose_group_prompt(persona):
    return compose_prompt(persona) + "\n\n" + GROUP_STYLE


def prompt_pair(body):
    return {"directPrompt": compose_prompt(body), "groupPrompt": compose_group_prompt(body)}


def checked_pair(pair):
    if not isinstance(pair, dict):
        raise MemoryError("请提供私聊和群聊提示词")
    for field in ("directPrompt", "groupPrompt"):
        value = pair.get(field)
        if not isinstance(value, str) or not value.strip() or len(value) > 12000:
            raise MemoryError("私聊和群聊提示词各需 1 到 12000 字")
    return {key: pair[key] for key in ("directPrompt", "groupPrompt")}


def list_personas(*, include_prompt=False):
    out = []
    for path in sorted(ROOT.glob("*.json")):
        data = json.loads(path.read_text(encoding="utf-8"))
        item = {"name": data["name"], "label": data["label"],
                "description": data["description"], "prompt_chars": len(data["systemPrompt"])}
        if include_prompt:
            item["systemPrompt"] = data["systemPrompt"]
            item.update(prompt_pair(data["systemPrompt"]))
        out.append(item)
    return out


def load_persona(name):
    if not isinstance(name, str) or Path(name).name != name or not name:
        raise MemoryError("人设名必须是目录内的安全文件名")
    path = ROOT / f"{name}.json"
    if not path.is_file():
        raise MemoryError(f"没有人设预设：{name}")
    data = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(data, dict) or any(key not in data for key in REQUIRED):
        raise MemoryError("人设预设字段不完整")
    return data


def persona_status(profile_root):
    """宿主里现在配的是哪个人设：预设名/「我写的人设」/没配。给首次引导显示用。"""
    from .board_bridge import find_persona
    found = find_persona(profile_root)
    group = group_reply_status(profile_root)
    if not found:
        return {"configured": False, "name": None, "label": None, "preview": "", "group_reply": group}
    text = found["text"]
    fingerprint = sha256(text.strip().encode("utf-8")).hexdigest()
    pair_hash = sha256(json.dumps([text, found.get("groupPrompt")], ensure_ascii=False).encode()).hexdigest()
    for item in list_personas():
        name = item["name"]
        current = compose_prompt(load_persona(name)["systemPrompt"]) == text
        if current and found.get("groupPrompt") not in (None, compose_group_prompt(text)):
            break  # 只微调群聊也算自定义，不能在下次切换时丢掉。
        if current or pair_hash in (SHORT_PRESET_PAIRS.get(name), LOCAL4_PAIRS.get(name)) or fingerprint in LEGACY_PROMPT_HASHES.get(name, ()):
            # outdated：宿主里是这个预设的旧版（比如还把对方写成「他」），界面上提示可以更新。
            status = {"configured": True, "name": item["name"], "label": item["label"],
                      "preview": item["description"], "group_reply": group, "outdated": not current}
            if not current:
                status["previous"] = {"directPrompt": text, "groupPrompt": found.get("groupPrompt") or ""}
            return status
    body = text.rsplit("\n\n" + CHAT_STYLE_HEADING, 1)[0].strip()
    return {"configured": True, "name": None, "label": "我写的人设", "preview": body[:80], "group_reply": group}


def qq_saved_at(profile_root):
    """QQ 插件扫码后有没有把机器人信息写进 profile 补丁。

    扫码成功后，QQ 插件先把 appId/appSecret 写进 cordis.patch.yml，再等 DSH 重新加载它才算绑好。
    引导卡在「正在连上机器人」时，靠这个分清是「存好了、只差 DSH 重新加载」还是「根本没存进去」。
    写了返回补丁文件的修改时间（秒），没写或读不了返回 None。只看有没有，密钥本身不读出来、不往外传。
    """
    try:
        import yaml
        patch = Path(profile_root) / "cordis.patch.yml" if profile_root else None
        if not patch or not patch.is_file():
            return None
        entries = yaml.safe_load(patch.read_text(encoding="utf-8"))
        saved_at = patch.stat().st_mtime
    except Exception:
        return None
    for entry in entries if isinstance(entries, list) else []:
        config = entry.get("config") if isinstance(entry, dict) and entry.get("id") == "im-qqbot" else None
        if isinstance(config, dict) and str(config.get("appId") or "").strip() and str(config.get("appSecret") or "").strip():
            return saved_at
    return None


def group_reply_status(profile_root):
    """宿主现在群里怎么回：mention（只在 @ 时，宿主默认）/ all（每条都回）。读不到按宿主默认。"""
    try:
        import yaml
        patch = Path(profile_root) / "cordis.patch.yml" if profile_root else None
        entries = yaml.safe_load(patch.read_text(encoding="utf-8")) if patch and patch.is_file() else []
    except Exception:
        return "mention"
    for entry in entries if isinstance(entries, list) else []:
        if isinstance(entry, dict) and entry.get("id") == "im-qqbot" and isinstance(entry.get("config"), dict):
            if entry["config"].get("requireMention") is False:
                return "all"
    return "mention"


def apply_persona(name, profile_root, backup=True, text=None, bubbles=False, create=False, group_reply=None, prompts=None):
    """Write a persona (a preset by name, or the user's own text) into the host QQ bot.

    Leave QQ delivery settings untouched. The bubbles argument is retained
    for compatibility with older callers.
    """
    if group_reply is not None and group_reply not in GROUP_REPLY:
        raise MemoryError("群里怎么回只能是 mention 或 all")
    if text is not None:
        data = {"label": "我写的人设", "systemPrompt": text}
    else:
        data = load_persona(name)
    pair = checked_pair(prompts) if prompts is not None else prompt_pair(data["systemPrompt"])
    prompt = pair["directPrompt"]
    profile = Path(profile_root)
    patch_path = profile / "cordis.patch.yml"
    if not patch_path.is_file():
        raise MemoryError(f"未找到宿主配置：{patch_path}")
    import yaml
    entries = yaml.safe_load(patch_path.read_text(encoding="utf-8"))
    if not isinstance(entries, list):
        raise MemoryError("宿主补丁文件格式异常，拒绝修改")
    targets = [entry for entry in entries
               if isinstance(entry, dict) and entry.get("id") == "im-qqbot"
               and isinstance(entry.get("config"), dict)]
    if not targets and create:
        # QQ 插件已装、还没扫码时补丁里没有这一条：只加一条覆盖它配置的条目（不带 name，
        # 不新增插件行）。调用方（首次引导）负责先确认腾讯的 QQ 插件确实装上了。
        entries.append({"id": "im-qqbot", "config": {}})
        targets = [entries[-1]]
    if not targets:
        raise MemoryError("补丁里没有 im-qqbot 配置；请先在 DSH 里配置 QQ 机器人")
    if backup:
        backup_path = patch_path.with_name(
            f"cordis.patch.yml.bak-xuyi-persona-{datetime.now().strftime('%Y%m%d%H%M%S%f')}")
        shutil.copyfile(patch_path, backup_path)
    group_prompt = pair["groupPrompt"]
    for entry in targets:
        entry["config"]["directPrompt"] = prompt
        entry["config"]["groupPrompt"] = group_prompt
        if group_reply is not None:
            entry["config"]["requireMention"] = GROUP_REPLY[group_reply]
    patch_path.write_text(yaml.safe_dump(entries, allow_unicode=True, sort_keys=False,
                                         width=120), encoding="utf-8")
    return {"applied": data["label"], "backup": str(backup_path) if backup else None,
            "prompt_chars": len(prompt), "bubbles": False, "group_reply": group_reply}


# ---- 我写的人设：用户自己写的人设单独存一份，换成预设也不会丢 ----
OWN_LIMIT = 20
OWN_SCHEMA = """CREATE TABLE IF NOT EXISTS own_personas(
    id TEXT PRIMARY KEY, text TEXT NOT NULL, saved_at TEXT NOT NULL, used_at TEXT NOT NULL)"""


def persona_body(prompt):
    """宿主里存的是「人设 + 聊天规矩」，取回用户写的那段人设本身。"""
    return prompt.rsplit("\n\n" + CHAT_STYLE_HEADING, 1)[0].strip()


def _ensure_own(store):
    store.db.execute(OWN_SCHEMA)
    store.db.execute("""CREATE TABLE IF NOT EXISTS own_prompt_pairs(
        id TEXT PRIMARY KEY, direct TEXT NOT NULL, group_text TEXT NOT NULL)""")


def save_own(store, text, used=False, prompts=None):
    """存一份用户自己写的人设（同样的内容只存一份）；最多留 OWN_LIMIT 份，挤掉最久没用的。"""
    text = (text or "").strip()
    if not text:
        return None
    _ensure_own(store)
    # 保留旧版编号。两份全文只要有一处改动，就单独存一份。
    pair = prompts or prompt_pair(text)
    key = text if pair == prompt_pair(text) else json.dumps([pair["directPrompt"], pair["groupPrompt"]])
    own_id = sha256(key.encode("utf-8")).hexdigest()[:12]
    now = datetime.now().astimezone().isoformat(timespec="microseconds")   # 同一秒里换两次也分得清先后
    store.db.execute("INSERT INTO own_personas(id,text,saved_at,used_at) VALUES(?,?,?,?) "
                     "ON CONFLICT(id) DO UPDATE SET used_at=CASE WHEN ? THEN excluded.used_at ELSE used_at END",
                     (own_id, text, now, now, 1 if used else 0))
    store.db.execute("INSERT OR REPLACE INTO own_prompt_pairs VALUES(?,?,?)",
                     (own_id, pair["directPrompt"], pair["groupPrompt"]))
    store.db.execute("DELETE FROM own_personas WHERE id NOT IN "
                     "(SELECT id FROM own_personas ORDER BY used_at DESC, saved_at DESC LIMIT ?)", (OWN_LIMIT,))
    store.db.execute("DELETE FROM own_prompt_pairs WHERE id NOT IN (SELECT id FROM own_personas)")
    store.db.commit()
    return own_id


def list_own(store):
    _ensure_own(store)
    rows = store.db.execute("SELECT id,text,saved_at,used_at,direct,group_text FROM own_personas "
                            "LEFT JOIN own_prompt_pairs USING(id) ORDER BY used_at DESC, saved_at DESC").fetchall()
    return [{"id": oid, "text": text, "preview": text[:60], "saved_at": saved, "used_at": used,
             **(prompt_pair(text) if direct is None else {"directPrompt": direct, "groupPrompt": group})}
            for oid, text, saved, used, direct, group in rows]


def own_prompts(store, oid):
    for entry in list_own(store):
        if entry["id"] == oid:
            return {key: entry[key] for key in ("directPrompt", "groupPrompt")}
    raise MemoryError("没有这份自己写的人设")


def load_own(store, own_id):
    store.db.execute(OWN_SCHEMA)
    row = store.db.execute("SELECT text FROM own_personas WHERE id=?", (own_id,)).fetchone()
    if not row:
        raise MemoryError("没有这份自己写的人设")
    return row[0]


def forget_own(store, own_id):
    _ensure_own(store)
    store.db.execute("DELETE FROM own_prompt_pairs WHERE id=?", (own_id,))
    gone = store.db.execute("DELETE FROM own_personas WHERE id=?", (own_id,)).rowcount
    store.db.commit()
    return gone


def keep_current_own(store, profile_root):
    """换人设之前：现在宿主里用的是自己写的人设，就先存进「我写的人设」。"""
    status = persona_status(profile_root)
    if status["configured"] and (status["name"] is None or status.get("outdated")):
        from .board_bridge import find_persona
        found = find_persona(profile_root)
        if found:
            body = persona_body(found["text"]) or found["text"]
            group = found.get("groupPrompt")
            return save_own(store, body, used=True, prompts={
                "directPrompt": found["text"], "groupPrompt": group if group is not None else compose_group_prompt(body)})
    return None
