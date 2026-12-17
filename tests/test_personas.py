"""预设人设与群聊设置。"""
import tempfile
import unittest
from hashlib import sha256
from pathlib import Path
from unittest.mock import patch

import yaml

from xuyi.personas import (GROUP_STYLE, apply_persona, compose_group_prompt, compose_prompt,
                           list_personas, load_persona, persona_status)

def profile_with(config=None):
    folder = Path(tempfile.mkdtemp())
    (folder / "cordis.patch.yml").write_text(
        yaml.safe_dump([{"id": "im-qqbot", "config": dict(config or {})}], allow_unicode=True), encoding="utf-8")
    return folder


def qqbot(folder):
    entries = yaml.safe_load((folder / "cordis.patch.yml").read_text(encoding="utf-8"))
    return next(e for e in entries if e.get("id") == "im-qqbot")["config"]


class Presets(unittest.TestCase):
    def test_presets_describe_style_without_assigning_a_life(self):
        cards = list_personas(include_prompt=True)
        self.assertEqual(len(cards), 11)
        self.assertEqual(len({c["label"] for c in cards}), len(cards))
        for card in cards:
            with self.subTest(name=card["name"]):
                text = card["systemPrompt"]
                self.assertTrue(text.strip())
                self.assertLessEqual(len(text), 350)
                self.assertNotIn("**", text)
                for field in ("label", "description", "systemPrompt"):
                    self.assertNotRegex(card[field], r"你叫|名叫|姓名|青梅|从小|学长|学姐|学妹|邻家|比你[大小]|"
                                        r"姐姐|兄长|兄弟|死党|老朋友|同学|小朋友|半年不见|喜欢聊|爱运动|对.+有兴趣")
                if card["name"] != "deepseek":
                    self.assertGreaterEqual(len(text), 120)
                    self.assertNotIn("→", text)

    def test_update_confirmation_explains_the_change(self):
        page = (Path(__file__).resolve().parents[1] / "xuyi/board.html").read_text(encoding="utf-8")
        self.assertIn("私聊和群聊会使用同一份人设", page)
        self.assertNotIn("新版不再默认你是男生，其他不变", page)

    def test_deepseek_preset_is_called_dafeiyu(self):
        # 用户定的：「DeepSeek本尊」这一项就叫「大肥鱼」，描述别玩网络梗。
        item = next(i for i in list_personas() if i["name"] == "deepseek")
        self.assertEqual(item["label"], "大肥鱼")
        self.assertNotIn("疯", item["description"])
        text = load_persona("deepseek")["systemPrompt"]
        self.assertLessEqual(len(text), 100)
        for phrase in ("大肥鱼", "DeepSeek", "AI 身份"):
            self.assertIn(phrase, text)

    def test_one_persona_without_hidden_dialogue_rules(self):
        for card in list_personas(include_prompt=True):
            text = card['systemPrompt']
            self.assertEqual(card['directPrompt'], text)
            self.assertEqual(card['groupPrompt'], text + "\n\n群聊中请保护个人隐私，不透露或暗示私聊内容。")

    def test_persona_does_not_change_delivery_settings(self):
        for settings in ({}, {"streaming": True, "textChunkLimit": 600}):
            folder = profile_with(dict(settings))
            apply_persona("wenrou", folder, backup=False)
            config = qqbot(folder)
            for key in ("streaming", "textChunkLimit"):
                self.assertEqual(config.get(key), settings.get(key))


class GroupSettings(unittest.TestCase):
    def test_group_gets_the_same_persona_with_group_manners(self):
        folder = profile_with({"directPrompt": "旧的"})
        apply_persona("wenrou", folder, backup=False)
        config = qqbot(folder)
        persona = load_persona("wenrou")["systemPrompt"]
        self.assertTrue(config["groupPrompt"].startswith(persona))
        self.assertIn(GROUP_STYLE, config["groupPrompt"])
        self.assertIn("不透露或暗示私聊内容", config["groupPrompt"])
        self.assertNotIn(GROUP_STYLE, config["directPrompt"])
        self.assertEqual(config["groupPrompt"], compose_group_prompt(persona))

    def test_group_reply_sets_require_mention_only_when_asked(self):
        folder = profile_with({"requireMention": False})
        apply_persona("wenrou", folder, backup=False)
        self.assertIs(qqbot(folder)["requireMention"], False)          # 没选就不动
        self.assertEqual(persona_status(folder)["group_reply"], "all")
        apply_persona("wenrou", folder, backup=False, group_reply="mention")
        self.assertIs(qqbot(folder)["requireMention"], True)
        self.assertEqual(persona_status(folder)["group_reply"], "mention")
        apply_persona("wenrou", folder, backup=False, group_reply="all")
        self.assertIs(qqbot(folder)["requireMention"], False)

    def test_own_persona_also_reaches_the_group(self):
        folder = profile_with()
        apply_persona(None, folder, backup=False, text="你叫阿桃，是他的大学室友。")
        self.assertTrue(qqbot(folder)["groupPrompt"].startswith("你叫阿桃"))

    def test_bad_group_reply_is_refused_before_touching_the_file(self):
        from xuyi.store import MemoryError
        folder = profile_with({"directPrompt": "旧的"})
        with self.assertRaises(MemoryError):
            apply_persona("wenrou", folder, backup=False, group_reply="sometimes")
        self.assertEqual(qqbot(folder)["directPrompt"], "旧的")

    def test_status_defaults_to_host_default(self):
        self.assertEqual(persona_status(profile_with())["group_reply"], "mention")

    def test_old_preset_is_recognized_without_mistaking_an_edit_for_a_preset(self):
        body = "你是一个喜欢折纸的朋友。"
        suffix = "\n\n在 QQ 上发消息的样子：\n——旧版共用规则。"
        legacy = body + suffix
        fingerprint = sha256(legacy.encode("utf-8")).hexdigest()
        with patch.dict("xuyi.personas.LEGACY_PROMPT_HASHES", {"wenrou": (fingerprint,)}):
            self.assertEqual(persona_status(profile_with({"directPrompt": legacy}))["name"], "wenrou")
            status = persona_status(profile_with({"directPrompt": body + "说话简短。" + suffix}))
        self.assertIsNone(status["name"])
        self.assertEqual(status["preview"], body + "说话简短。")


if __name__ == "__main__":
    unittest.main()
