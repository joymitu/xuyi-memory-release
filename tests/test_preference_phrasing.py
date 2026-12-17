"""1.0.2 两个记忆短板：单独一句的喜好（各种问法/说法）、不带「改成」的改口。"""
import unittest
from datetime import datetime, timedelta, timezone

from xuyi import index
from xuyi.retrieval import Retriever
from xuyi.store import Store

PEER = 'f' * 64
SCOPE = 'qq:c2c:' + PEER
START = datetime(2026, 11, 1, 20, 0, tzinfo=timezone(timedelta(hours=8)))
OTHERS = ['我最喜欢喝奶茶。', '我最爱的动物是猫。']   # 档案里还有别的喜好，问题必须分得清类别


class Archive:
    def __init__(self, store):
        self.store, self.n = store, 0

    def say(self, text, minutes=1, role='user'):
        self.n += 1
        at = START + timedelta(minutes=self.n * minutes) if isinstance(minutes, int) else minutes
        event = {'scope': SCOPE, 'event_id': f'dsh:p:{self.n}', 'role': role,
                 'sender_id': PEER if role == 'user' else 'bot',
                 'origin': 'quoted' if role == 'user' else 'assistant',
                 'recorded_at': at.isoformat(), 'text': text}
        self.store.add(event)
        index.update(self.store, SCOPE, [event])
        return self

    def at(self, text, when):
        return self.say(text, minutes=when)


class Base(unittest.TestCase):
    def setUp(self):
        self.store = self.enterContext(Store(':memory:'))
        self.archive = Archive(self.store)

    def auto(self, query):
        return Retriever(self.store).recall(SCOPE, query, 900, highlight_only=True)['context']

    def current(self, query):
        found = [p for p in Retriever(self.store).recall(SCOPE, query, 900)['sources']
                 if 'unverified_current_highlight' in p]
        return found[0]['unverified_current_highlight']['值'] if found else None


class SingleStatementTests(Base):
    CASES = [
        ('我最爱的水果是芒果', '芒果', ['我最爱的水果是什么？', '我最爱吃什么水果', '你还记得我最爱的水果吗',
                                    '我最喜欢的水果是啥来着', '我最爱的水果是哪个']),
        ('我最喜欢的颜色是蓝色', '蓝色', ['我最喜欢什么颜色？', '我最喜欢的颜色是？', '你记得我最喜欢的颜色吗',
                                      '我喜欢什么颜色']),
        ('我最喜欢的歌手是周深', '周深', ['我最喜欢的歌手是谁？', '我最喜欢哪个歌手', '还记得我最喜欢的歌手吗']),
        ('对了，我最爱的水果就是芒果！', '芒果', ['我最爱的水果是什么？']),
        ('我最喜欢蓝色', '蓝色', ['我最喜欢什么颜色？']),
        ('我最爱吃的水果是芒果', '芒果', ['我最爱的水果是什么？', '我最爱吃什么水果']),
        ('我最喜欢的电影是千与千寻', '千与千寻', ['我最喜欢的电影是哪部？']),
        ('我最喜欢的季节是秋天', '秋天', ['我最喜欢哪个季节？', '我最喜欢的季节是什么']),
        ('芒果是我最爱的水果', '芒果', ['我最爱的水果是什么？']),
    ]

    def test_said_once_among_other_tastes_is_recalled(self):
        for said, value, questions in self.CASES:
            for question in questions:
                with self.subTest(said=said, question=question):
                    store = self.enterContext(Store(':memory:'))
                    archive = Archive(store)
                    for text in (OTHERS[0], said, OTHERS[1]):
                        archive.say(text)
                    context = Retriever(store).recall(SCOPE, question, 900, highlight_only=True)['context']
                    self.assertIn(value, context)

    def test_other_categories_are_not_confused(self):
        for text in (OTHERS[0], '我最爱的水果是芒果', OTHERS[1]):
            self.archive.say(text)
        self.assertEqual(self.current('我最喜欢的歌手是谁？'), None)   # 没说过就不猜
        self.assertEqual(self.current('我最喜欢喝什么？'), '奶茶')
        self.assertEqual(self.current('我最爱的动物是什么'), '猫')

    def test_questions_about_someone_else_stay_out(self):
        self.archive.say('我最爱的水果是芒果')
        self.assertEqual(self.auto('我朋友最爱的水果是什么？'), '')

    def test_plain_competing_values_still_abort(self):
        self.archive.say('我最喜欢的歌手是周深').say('我最喜欢的歌手是毛不易', minutes=60 * 24)
        self.assertIsNone(self.current('我最喜欢的歌手是谁？'))


class UnmarkedChangeTests(Base):
    def test_now_is_right_after_a_taste_is_a_change(self):
        self.archive.say('我最爱吃芒果').say('现在是草莓了')
        self.assertEqual(self.current('我最爱吃什么？'), '草莓')
        self.assertNotIn('我最爱吃芒果', self.auto('我最爱吃什么？'))

    def test_variants_of_now(self):
        for later in ('不过现在是草莓了', '现在换成草莓了', '现在变成草莓了'):
            with self.subTest(later=later):
                store = self.enterContext(Store(':memory:'))
                Archive(store).say('我最爱的水果是芒果').say(later)
                found = [p for p in Retriever(store).recall(SCOPE, '我最爱的水果是什么？', 900)['sources']
                         if 'unverified_current_highlight' in p]
                self.assertEqual(found[0]['unverified_current_highlight']['值'], '草莓')

    def test_then_and_now_in_one_sentence(self):
        for said, question in (('我以前最爱吃芒果，现在是草莓了', '我最爱吃什么？'),
                               ('我以前最爱的水果是芒果，现在是草莓了', '我最爱的水果是什么？'),
                               ('以前最喜欢喝奶茶，现在改喝美式了', '我最喜欢喝什么？')):
            with self.subTest(said=said):
                store = self.enterContext(Store(':memory:'))
                Archive(store).say(said)
                found = [p for p in Retriever(store).recall(SCOPE, question, 900)['sources']
                         if 'unverified_current_highlight' in p]
                self.assertEqual(found[0]['unverified_current_highlight']['值'],
                                 '美式' if '美式' in said else '草莓')

    def test_then_and_now_replaces_an_earlier_statement(self):
        self.archive.say('我最爱的水果是芒果').say('我以前最爱的水果是芒果，现在是草莓了', minutes=60 * 24)
        self.assertEqual(self.current('我最爱的水果是什么？'), '草莓')

    def test_times_seasons_and_roles_are_not_tastes(self):
        for later in ('现在是下午三点了', '现在是冬天了', '现在是周末了', '现在是夜班了', '现在是大学生了',
                      '现在是不是草莓了', '我妈现在是草莓了'):
            with self.subTest(later=later):
                store = self.enterContext(Store(':memory:'))
                Archive(store).say('我最爱的水果是芒果').say(later)
                found = [p for p in Retriever(store).recall(SCOPE, '我最爱的水果是什么？', 900)['sources']
                         if 'unverified_current_highlight' in p]
                self.assertEqual(found[0]['unverified_current_highlight']['值'], '芒果')

    def test_now_is_long_after_is_not_a_change(self):
        self.archive.say('我最爱的水果是芒果').at('现在是草莓了', START + timedelta(days=3))
        self.assertEqual(self.current('我最爱的水果是什么？'), '芒果')

    def test_now_is_without_any_taste_is_ignored(self):
        self.archive.say('今天好累').say('现在是草莓了')
        self.assertEqual(self.auto('我最爱的水果是什么？'), '')

    def test_now_is_follows_the_most_recent_category(self):
        self.archive.say('我最喜欢的颜色是蓝色', minutes=60).say('我最爱的水果是芒果').say('现在是草莓了')
        self.assertEqual(self.current('我最爱的水果是什么？'), '草莓')
        self.assertEqual(self.current('我最喜欢什么颜色？'), '蓝色')


class ExplicitPreferenceUpdateTests(unittest.TestCase):
    OLD = '我最喜欢的零食是海苔。'
    WITHDRAW = '我已经不喜欢海苔了。'
    QUERY = '我最喜欢什么零食？'

    def check(self, lines, expected, query=QUERY, *, source=-1, withdrawn=False):
        with Store(':memory:') as store:
            archive = Archive(store)
            for line in (*lines, query):
                archive.say(line)
            for budget, options in ((900, dict(highlight_only=True, about_me=True)), (1600, dict(focus=True))):
                with self.subTest(lines=lines, query=query, budget=budget):
                    result = Retriever(store).recall(SCOPE, query, budget, **options)
                    found = [p for p in result['sources'] if 'unverified_current_highlight' in p]
                    if expected is None:
                        self.assertEqual(found, [])
                        continue
                    self.assertEqual(len(found), 1)
                    record = found[0]['unverified_current_highlight']
                    self.assertEqual(record['值'], expected)
                    self.assertEqual(found[0]['text'], lines[source])
                    self.assertEqual('撤回' in record['属性'], withdrawn)
                    if withdrawn:
                        self.assertNotIn(self.OLD, result['context'])

    def test_change_modifiers_are_not_part_of_the_category_or_value(self):
        for change in ('又改成', '又换为', '已经改成', '改成了', '又换成了'):
            self.check(['我最喜欢的动物是狐狸。', '我最喜欢的动物换成水獭了。',
                        f'我最喜欢的动物{change}雪豹。'], '雪豹', '我最喜欢的动物是什么？')
        self.check(['我最喜欢喝青柠茶。', '我最喜欢喝的又改成桂花乌龙了。'], '桂花乌龙', '我最喜欢喝什么？')
        for title in ('改成了不起的盖茨比', '改成了了不起的盖茨比'):
            self.check(['我最喜欢的书是小王子。', f'我最喜欢的书{title}。'],
                       '了不起的盖茨比', '我最喜欢的书是哪本？')
        for question in ('我最喜欢的动物又换成啥了', '我最喜欢的动物又改成哪种了'):
            self.check([question], None, '我最喜欢的动物是什么？')
        self.check(['我现在改喝桂花乌龙了。'], None, '我最喜欢喝什么？')

    def test_retraction_is_evidence_not_a_new_favourite(self):
        for later in (self.WITHDRAW, '我现在不喜欢海苔了。', '我不再喜欢海苔了。'):
            self.check([self.OLD, later], '不再喜欢海苔', withdrawn=True)
        self.check([self.OLD, '我最喜欢的饮料是玫瑰茶。', self.WITHDRAW], '不再喜欢海苔', withdrawn=True)
        self.check([self.WITHDRAW], None)

    def test_a_new_preference_after_retraction_including_changing_back(self):
        self.check([self.OLD, '我已经不喜欢海苔了，我现在最喜欢的零食是米饼。'], '米饼')
        self.check([self.OLD, '我不喜欢海苔了，我现在最喜欢的是米饼。'], '米饼')
        self.check([self.OLD, self.WITHDRAW, '我现在最喜欢的零食是米饼。'], '米饼')
        self.check([self.OLD, self.WITHDRAW, self.OLD], '海苔')
        self.check([self.OLD, '我最喜欢的零食是米饼。'], None)

    def test_only_unambiguous_first_person_retractions_count(self):
        for later in ('我朋友已经不喜欢海苔了。', '我已经不喜欢海苔了吗？', '如果我已经不喜欢海苔了，你会怎么办？',
                      '我不喜欢海苔饼了。', '我不喜欢他家的海苔了。', '别人说，我不喜欢海苔了。',
                      '我可能不喜欢海苔了。', '我已经不喜欢海苔了吧。', '你说的不是我不喜欢海苔了。'):
            self.check([self.OLD, later], '海苔', source=0)
        self.check([self.OLD, '我最喜欢的食物是海苔。', self.WITHDRAW], '海苔', source=0)
        self.check([self.OLD, '我最喜欢的零食换成米饼了。', self.WITHDRAW], '米饼', source=1)
        self.check([self.OLD, '我最讨厌的零食是鱼干。', self.WITHDRAW], '鱼干', '我最讨厌什么零食？', source=1)
        self.check([self.OLD, '我最喜欢的饮料是玫瑰茶。', self.WITHDRAW], '玫瑰茶', '我最喜欢的饮料是什么？', source=1)


class IndexParityTests(Base):
    def test_v4_missing_retractions_fall_back_then_heal_only_the_written_scope(self):
        self.archive.say('我最喜欢的零食是海苔。').say('我已经不喜欢海苔了。')
        before = self.store.events(SCOPE)
        other = 'qq:c2c:' + 'a' * 64
        event = dict(before[0], scope=other, sender_id='a' * 64, text='我最喜欢的零食是米饼。')
        self.store.add(event)
        index.update(self.store, other, [event])
        # 规则 4 不把撤回句放进重点索引；原始记录是完整的。
        self.store.db.execute('DELETE FROM highlight_lines WHERE scope=? AND seq IN '
                              '(SELECT seq FROM events WHERE scope=? AND event_id=?)',
                              (SCOPE, SCOPE, before[1]['event_id']))
        self.store.db.execute('UPDATE highlight_rules SET version=4')
        self.assertFalse(index.highlight_fresh(self.store, SCOPE))
        self.assertEqual(self.current('我最喜欢什么零食？'), '不再喜欢海苔')
        self.assertFalse(index.highlight_fresh(self.store, SCOPE))
        self.archive.say('路过一棵树。')
        self.assertTrue(index.highlight_fresh(self.store, SCOPE))
        self.assertEqual(index.highlight_events(self.store, SCOPE), before)
        self.assertEqual(self.current('我最喜欢什么零食？'), '不再喜欢海苔')
        self.assertFalse(index.highlight_fresh(self.store, other))
        self.assertEqual(self.store.events(other), [event])
        self.assertIn('米饼', Retriever(self.store).recall(other, '我最喜欢什么零食？', 900,
                                                        highlight_only=True)['context'])

    def test_new_phrasings_reach_the_highlight_index(self):
        lines = ['芒果是我最爱的水果', '我最喜欢蓝色', '我最爱吃的水果是芒果', '现在是草莓了',
                 '我以前最爱吃芒果，现在是草莓了']
        for text in lines:
            self.archive.say(text)
        self.assertTrue(index.highlight_fresh(self.store, SCOPE))
        indexed = {event['text'] for event in index.highlight_events(self.store, SCOPE)}
        self.assertEqual(indexed, set(lines))

    def test_archives_indexed_by_older_rules_rebuild_on_next_write(self):
        self.archive.say('芒果是我最爱的水果')
        # 模拟 1.0.1 建的索引：新句式不在里面，且没有规则版本号。
        self.store.db.execute('DELETE FROM highlight_lines')
        self.store.db.execute('DELETE FROM highlight_rules')
        self.assertFalse(index.highlight_fresh(self.store, SCOPE))
        self.assertIn('芒果', self.auto('我最爱的水果是什么？'))   # 过期时走全量，照样找得到
        self.archive.say('今天好累')                                  # 下一条消息写入时重建
        self.assertTrue(index.highlight_fresh(self.store, SCOPE))
        self.assertIn('芒果', self.auto('我最爱的水果是什么？'))


if __name__ == '__main__':
    unittest.main()
