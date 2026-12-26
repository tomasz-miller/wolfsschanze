"""Tests for the A/B report over run logs. Run from the repo root:

    python3 -m unittest tools/tactics-server/test_report.py

Every log line is built here in the shape the game sends (src/tactics/telemetry.ts) plus the server's `received`.
"""
import io
import json
import math
import os
import re
import sys
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import report  # noqa: E402

SESSION = 'aaaa-1111'


def member(last_seen=None):
    return {'kind': 'guard', 'health': 25, 'state': 'chase', 'tile': [5.5, 6.5], 'seesPlayer': False,
            'lastSeen': last_seen, 'distanceToLastSeen': None}


def state(seen=False, last_seen=False):
    s = {'situation': '...', 'members': [member([3.5, 4.5] if last_seen else None), member()],
         'heardShotsLast3s': 0, 'alarm': 'off', 'alarmSwitchSteps': None, 'doorsWithin8': 0, 'partnerAlive': True}
    if seen:
        s['playerSeenAt'] = [7.5, 8.5]
    return s


def decision(squad, tick, *, session=SESSION, epoch=1, seen=False, last_seen=False, prompt='v1', order='push',
             with_id=True):
    entry = {'tick': tick, 'squad': squad, 'latencyMs': 900, 'request': {'state': state(seen, last_seen),
             'questions': []}, 'probs': {'squad': squad, 'order': {order: 1}, 'aggression': [0, 1, 0]},
             'prompt': prompt, 'answer': {}, 'chosen': order, 'vanilla': []}
    if with_id:
        entry['decision'] = f'{epoch}:{squad}:{tick}'
    return {'v': 1, 'session': session, 'type': 'decision', 'entry': entry, 'received': '2026-12-15T10:00:00.000Z'}


def outcome(squad, tick, score, *, session=SESSION, epoch=1, prompt='v1', order='push', killed=False, deaths=0):
    return {'v': 1, 'session': session, 'type': 'outcome', 'outcome': {
        'decision': f'{epoch}:{squad}:{tick}', 'squad': squad, 'prompt': prompt, 'order': order, 'startTick': tick,
        'endTick': tick + 360, 'reason': 'ttl', 'dmgDealt': max(score, 0), 'killedPlayer': killed, 'hpLost': 0,
        'deaths': deaths, 'score': score}, 'received': '2026-12-15T10:00:06.000Z'}


def lifetime(enemy, first, end, died, prompt='v1', *, session=SESSION):
    return {'v': 1, 'session': session, 'type': 'lifetime', 'lifetime': {
        'enemy': enemy, 'kind': 'guard', 'squad': enemy, 'prompt': prompt, 'firstContactTick': first,
        'endTick': end, 'died': died}, 'received': '2026-12-15T10:00:07.000Z'}


def run(result='died', *, session=SESSION):
    return {'v': 1, 'session': session, 'type': 'run', 'run': {
        'level': 'Gatehouse', 'result': result, 'ticks': 6000, 'playerDamageTaken': 100,
        'damageByPrompt': {'v1': 60, 'none': 40}, 'decisionsByPrompt': {'v1': 3}}, 'received': '2026-12-15T10:01:00.000Z'}


def paired(squad, tick, score, **kw):
    """A decision and its outcome; decision-only keywords go to the decision, the rest to both where they apply."""
    seen = kw.pop('seen', False)
    last_seen = kw.pop('last_seen', False)
    d = decision(squad, tick, seen=seen, last_seen=last_seen, prompt=kw.get('prompt', 'v1'),
                 order=kw.get('order', 'push'))
    return [d, outcome(squad, tick, score, **kw)]


class TempLogs:
    """Writes the given lines (dicts as JSON, str as is) to JSONL files in a temporary directory."""

    def __init__(self):
        self.dir = tempfile.TemporaryDirectory()

    def write(self, name, lines):
        path = os.path.join(self.dir.name, name)
        with open(path, 'w', encoding='utf-8') as f:
            for line in lines:
                f.write((line if isinstance(line, str) else json.dumps(line)) + '\n')
        return path

    def close(self):
        self.dir.cleanup()


class LoadTest(unittest.TestCase):
    def setUp(self):
        self.logs = TempLogs()
        self.addCleanup(self.logs.close)

    def test_malformed_lines_are_skipped_and_counted(self):
        path = self.logs.write('a.jsonl', [
            decision(1, 60),
            '{"v":1,"session":"x","type":"outc',   # torn line
            '[1, 2]',                             # not an object
            {'v': 1, 'session': SESSION, 'type': 'outcome', 'outcome': 'nope'},  # known type, wrong shape
            {'v': 1, 'session': SESSION, 'type': 'decision', 'entry': {'squad': 1}},  # no tick
            '',                                   # blank lines are not malformed
            outcome(1, 60, 5),
        ])
        records = report.load([path])
        self.assertEqual([r['type'] for r in records], ['decision', 'outcome'])
        self.assertEqual(records.skipped, 4)

    def test_status_and_unknown_types_are_ignored_not_counted(self):
        path = self.logs.write('a.jsonl', [
            {'v': 1, 'session': SESSION, 'type': 'status', 'status': 'connected'},
            {'v': 1, 'session': SESSION, 'type': 'future'},
            outcome(1, 60, 5),
        ])
        records = report.load([path])
        self.assertEqual(len(records), 1)
        self.assertEqual(records.skipped, 0)

    def test_several_files_are_read_in_order(self):
        a = self.logs.write('a.jsonl', [outcome(1, 60, 5)])
        b = self.logs.write('b.jsonl', ['oops', outcome(2, 90, 7)])
        records = report.load([a, b])
        self.assertEqual([r['outcome']['squad'] for r in records], [1, 2])
        self.assertEqual(records.skipped, 1)


class JoinTest(unittest.TestCase):
    def test_decision_without_outcome_is_left_out_and_counted(self):
        records = [decision(1, 60, seen=True), *paired(2, 90, 10)]
        rows = report.table(records)
        self.assertEqual([(r.version, r.order, r.visibility, r.n) for r in rows], [('v1', 'push', 'never', 1)])
        self.assertEqual(report.summary(records)['decisionsWithoutOutcome'], 1)

    def test_outcome_joins_its_decision_by_the_decision_id(self):
        # Same squad and tick in two sessions: only the decision id within its own session decides the match.
        records = [
            decision(1, 60, session='s-a', seen=True),
            decision(1, 60, session='s-b'),
            outcome(1, 60, 10, session='s-b'),
        ]
        rows = report.table(records)
        self.assertEqual([(r.visibility, r.n) for r in rows], [('never', 1)])
        # The id carries the epoch: a decision of epoch 2 at the same squad and tick is another decision.
        records = [decision(1, 60, epoch=2, seen=True), decision(1, 60, epoch=1), outcome(1, 60, 10, epoch=1)]
        self.assertEqual([r.visibility for r in report.table(records)], ['never'])
        self.assertEqual(report.summary(records)['decisionsWithoutOutcome'], 1)

    def test_decision_without_id_joins_on_session_squad_and_tick(self):
        records = [decision(3, 120, seen=True, with_id=False), outcome(3, 120, 4)]
        rows = report.table(records)
        self.assertEqual([(r.visibility, r.n) for r in rows], [('inSight', 1)])
        self.assertEqual(report.summary(records)['decisionsWithoutOutcome'], 0)

    def test_outcome_without_decision_counts_with_unknown_visibility(self):
        records = [outcome(4, 30, 8)]
        rows = report.table(records)
        self.assertEqual([(r.visibility, r.n) for r in rows], [('unknown', 1)])
        self.assertEqual(report.summary(records)['outcomesWithoutDecision'], 1)

    def test_visibility_comes_from_the_request_state(self):
        records = [
            *paired(1, 60, 1, seen=True, last_seen=True),
            *paired(2, 60, 2, last_seen=True),
            *paired(3, 60, 3),
        ]
        rows = report.table(records)
        self.assertEqual([r.visibility for r in rows], ['inSight', 'outOfSight', 'never'])


def sample_records():
    return [
        *paired(1, 60, 10),
        *paired(2, 60, 20, order='flank'),
        *paired(3, 60, 30, killed=True),
        *paired(4, 60, -50, prompt='v2'),
        *paired(5, 60, 50, prompt='v2', order='hold', deaths=1),
        lifetime(1, 100, 400, True),                 # 5 s, died
        lifetime(2, 100, 1000, False),               # 15 s, alive at level end
        lifetime(4, 0, 120, True, prompt='v2'),      # 2 s, died
        lifetime(6, 0, 600, False, prompt=None),     # its squad never decided
        run('died'),
        run('complete'),
    ]


class StatsTest(unittest.TestCase):
    def records(self):
        return sample_records()

    def test_table_groups_by_version_order_and_visibility(self):
        rows = report.table(self.records())
        got = [(r.version, r.order, r.visibility, r.n, r.mean_score, r.player_kills) for r in rows]
        self.assertEqual(got, [
            ('v1', 'push', 'never', 2, 20.0, 1),
            ('v1', 'flank', 'never', 1, 20.0, 0),
            ('v2', 'hold', 'never', 1, 50.0, 0),
            ('v2', 'push', 'never', 1, -50.0, 0),
        ])

    def test_ab_means_and_intervals_on_a_hand_computed_example(self):
        ab = report.ab(self.records())
        self.assertEqual(sorted(ab), ['v1', 'v2'])
        v1, v2 = ab['v1'], ab['v2']
        # v1 scores 10, 20, 30: mean 20, sample sd 10, 1.96 * 10 / sqrt(3).
        self.assertEqual(v1['n'], 3)
        self.assertAlmostEqual(v1['meanScore'], 20.0)
        self.assertAlmostEqual(v1['ci95'], 1.96 * 10 / math.sqrt(3))
        self.assertAlmostEqual(v1['ci95'], 11.3161, places=4)
        # Lifetimes 300 and 900 ticks at 60 Hz: 5 s and 15 s, one of two died.
        self.assertEqual(v1['enemies'], 2)
        self.assertAlmostEqual(v1['meanLifetimeSec'], 10.0)
        self.assertAlmostEqual(v1['enemyDeathShare'], 0.5)
        self.assertEqual(v1['playerDeaths'], 1)
        # v2 scores -50, 50: mean 0, sd 50 * sqrt(2), 1.96 * sd / sqrt(2) = 98.
        self.assertEqual(v2['n'], 2)
        self.assertAlmostEqual(v2['meanScore'], 0.0)
        self.assertAlmostEqual(v2['ci95'], 98.0)
        self.assertEqual(v2['enemies'], 1)
        self.assertAlmostEqual(v2['meanLifetimeSec'], 2.0)
        self.assertAlmostEqual(v2['enemyDeathShare'], 1.0)
        self.assertEqual(v2['playerDeaths'], 0)

    def test_difference_between_two_versions(self):
        d = report.difference(report.ab(self.records()))
        # v2 - v1 = 0 - 20; 1.96 * sqrt(10^2 / 3 + (50 * sqrt(2))^2 / 2).
        self.assertEqual((d['a'], d['b']), ('v1', 'v2'))
        self.assertAlmostEqual(d['meanDiff'], -20.0)
        self.assertAlmostEqual(d['ci95'], 1.96 * math.sqrt(100 / 3 + 5000 / 2))
        self.assertIsNone(report.difference(report.ab(paired(1, 60, 7))))

    def test_single_decision_has_no_interval(self):
        ab = report.ab(paired(1, 60, 7))
        self.assertEqual(ab['v1']['n'], 1)
        self.assertIsNone(ab['v1']['ci95'])
        self.assertIsNone(ab['v1']['meanLifetimeSec'])
        self.assertIsNone(ab['v1']['enemyDeathShare'])

    def test_summary_counts_runs_and_enemies_without_a_decision(self):
        s = report.summary(self.records())
        self.assertEqual(s['runs'], {'total': 2, 'died': 1, 'complete': 1, 'abandoned': 0})
        self.assertEqual(s['noPromptEnemies']['enemies'], 1)
        self.assertAlmostEqual(s['noPromptEnemies']['meanLifetimeSec'], 10.0)
        self.assertAlmostEqual(s['noPromptEnemies']['enemyDeathShare'], 0.0)


class CliTest(unittest.TestCase):
    def setUp(self):
        self.logs = TempLogs()
        self.addCleanup(self.logs.close)
        self.path = self.logs.write('run.jsonl', [*sample_records(), 'not json', decision(9, 999)])

    def main(self, argv):
        out, err = io.StringIO(), io.StringIO()
        with redirect_stdout(out), redirect_stderr(err):
            report.main(argv)
        return out.getvalue(), err.getvalue()

    def test_text_output_has_table_ab_warnings_and_counts(self):
        out, _ = self.main([self.path])
        self.assertIn('version', out)
        self.assertRegex(out, r'v1\s+push\s+never\s+2\s+20\.0')
        self.assertRegex(out, r'v1\s+n=3\s+mean score 20\.0 \+/- 11\.3')
        self.assertIn('WARNING: v1 has n=3 < 10', out)
        self.assertIn('WARNING: v2 has n=2 < 10', out)
        self.assertIn('skipped malformed lines: 1', out)
        self.assertIn('decisions without outcome: 1', out)

    def test_no_warning_at_ten_decisions(self):
        path = self.logs.write('ten.jsonl', [line for i in range(10) for line in paired(i, 60, i)])
        out, _ = self.main([path])
        self.assertNotIn('WARNING', out)

    def test_json_output_is_valid_json(self):
        out, _ = self.main([self.path, '--json'])
        data = json.loads(out)
        self.assertEqual(data['skipped'], 1)
        self.assertEqual(data['decisionsWithoutOutcome'], 1)
        self.assertEqual(data['ab']['v1']['n'], 3)
        self.assertEqual(data['table'][0], {'version': 'v1', 'order': 'push', 'visibility': 'never', 'n': 2,
                                            'meanScore': 20.0, 'playerKills': 1})
        self.assertEqual(data['warnings'], ['v1 has n=3 < 10', 'v2 has n=2 < 10'])

    def test_json_output_has_no_nan_for_empty_logs(self):
        path = self.logs.write('empty.jsonl', [])
        out, _ = self.main([path, '--json'])
        data = json.loads(out)
        self.assertEqual(data['ab'], {})
        self.assertEqual(data['table'], [])

    def test_missing_file_exits_2(self):
        with self.assertRaises(SystemExit) as cm:
            self.main([os.path.join(self.logs.dir.name, 'nope.jsonl')])
        self.assertEqual(cm.exception.code, 2)


class FixRoundTest(unittest.TestCase):
    """Task 7 fix round: unattributed player deaths, join without an outcome id, duplicate input paths."""

    def setUp(self):
        self.logs = TempLogs()
        self.addCleanup(self.logs.close)

    def test_player_deaths_no_version_got_are_counted(self):
        # Three runs died; v1 caused one death: two deaths no version got.
        records = [*paired(1, 60, 10, killed=True), run('died'), run('died'), run('died'), run('complete')]
        self.assertEqual(report.summary(records)['unattributedPlayerDeaths'], 2)

    def test_unattributed_player_deaths_never_go_below_zero(self):
        # Two attributed kills (outcome windows can overlap) but only one run died.
        records = [*paired(1, 60, 10, killed=True), *paired(2, 60, 10, killed=True), run('died')]
        self.assertEqual(report.summary(records)['unattributedPlayerDeaths'], 0)

    def test_unattributed_player_deaths_in_text_and_json(self):
        path = self.logs.write('run.jsonl', [*paired(1, 60, 10), run('died'), run('died')])
        out = io.StringIO()
        with redirect_stdout(out):
            report.main([path])
        self.assertRegex(out.getvalue(), r'player deaths no version got: 2')
        out = io.StringIO()
        with redirect_stdout(out):
            report.main([path, '--json'])
        self.assertEqual(json.loads(out.getvalue())['unattributedPlayerDeaths'], 2)

    def test_outcome_without_id_joins_a_decision_that_has_one(self):
        o = outcome(3, 120, 4)
        del o['outcome']['decision']
        records = [decision(3, 120, seen=True), o]
        self.assertEqual([(r.visibility, r.n) for r in report.table(records)], [('inSight', 1)])
        s = report.summary(records)
        self.assertEqual(s['decisionsWithoutOutcome'], 0)
        self.assertEqual(s['joinedByTick'], 1)

    def test_outcome_without_id_joins_each_decision_at_most_once(self):
        first, second = outcome(3, 120, 4), outcome(3, 120, 5)
        del first['outcome']['decision']
        del second['outcome']['decision']
        records = [decision(3, 120, seen=True), first, second]
        self.assertEqual(sorted((r.visibility, r.n) for r in report.table(records)), [('inSight', 1), ('unknown', 1)])

    def test_outcome_with_an_unknown_id_does_not_join_a_decision_with_another_id(self):
        # Same session, squad and tick but another epoch: two different decisions.
        records = [decision(1, 60, epoch=2, seen=True), outcome(1, 60, 10, epoch=1)]
        self.assertEqual([r.visibility for r in report.table(records)], ['unknown'])

    def test_the_same_file_given_twice_is_read_once(self):
        path = self.logs.write('a.jsonl', [*paired(1, 60, 10), 'oops'])
        link = os.path.join(self.logs.dir.name, 'link.jsonl')
        os.symlink(path, link)
        records = report.load([path, path, link, os.path.join(self.logs.dir.name, '.', 'a.jsonl')])
        self.assertEqual([r['type'] for r in records], ['decision', 'outcome'])
        self.assertEqual(records.skipped, 1)


class FinalReviewTest(unittest.TestCase):
    """AI-PROMPT final review: printable text output, ORDER_IDS pinned to the sim, and which logs to pass."""

    REPO = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

    def test_log_strings_with_control_characters_print_as_question_marks(self):
        bad = 'v\x1b[31m9'
        records = report.Records([*paired(1, 60, 10, prompt=bad, order='pu\x07sh'), run('di\x1bed'),
                                  *paired(2, 60, 5, prompt='v\n2'), lifetime(1, 0, 60, True, prompt=bad)])
        out = report.report_text(records)
        self.assertFalse([c for c in out if not c.isprintable() and c != '\n'], repr(out))
        self.assertNotIn('v\n2', out)
        self.assertIn('v?[31m9', out)
        self.assertIn('pu?sh', out)
        self.assertIn('di?ed 1', out)
        self.assertIn('v?2', out)
        self.assertIn('WARNING: v?[31m9 has n=1', out)

    def test_order_ids_equal_the_sims_order_ids(self):
        with open(os.path.join(self.REPO, 'src', 'sim', 'ai', 'tactics.ts'), encoding='utf-8') as f:
            src = f.read()
        m = re.search(r'export const ORDER_IDS\b[^=]*=\s*\[([^\]]*)\]', src)
        self.assertIsNotNone(m, 'ORDER_IDS array not found in src/sim/ai/tactics.ts')
        self.assertEqual(tuple(re.findall(r"'([^']*)'", m.group(1))), report.ORDER_IDS)

    def test_order_ids_comment_points_to_the_sim_file(self):
        with open(report.__file__, encoding='utf-8') as f:
            src = f.read()
        comment = re.search(r'#:([^\n]*)\nORDER_IDS = ', src)
        self.assertIsNotNone(comment)
        self.assertIn('src/sim/ai/tactics.ts', comment.group(1))

    def test_help_and_docstring_say_to_pass_only_the_ab_sessions_logs(self):
        for text in (report.__doc__, report.build_parser().format_help()):
            flat = ' '.join(text.split())
            self.assertIn('only the run logs of the A/B sessions', flat)
            self.assertIn('out of runs/', flat)


def tuned_run(level='Gatehouse', result='died', *, damage_by_kind=None, boss_fight_ticks=None, session=SESSION):
    """A run record as AI stage B sends it: `damageByKind` always, `bossFightTicks` only after a boss fight."""
    r = run(result, session=session)
    r['run']['level'] = level
    r['run']['damageByKind'] = {} if damage_by_kind is None else damage_by_kind
    if boss_fight_ticks is not None:
        r['run']['bossFightTicks'] = boss_fight_ticks
    return r


class RunsByLevelTest(unittest.TestCase):
    """AI stage B Task 4: damage to the player by enemy kind and the boss fight time, per level."""

    def setUp(self):
        self.logs = TempLogs()
        self.addCleanup(self.logs.close)

    def test_runs_section_averages_damage_by_kind_and_boss_fight_seconds(self):
        records = [
            tuned_run(damage_by_kind={'guard': 30, 'dog': 10}, boss_fight_ticks=1200),
            tuned_run(damage_by_kind={'guard': 10, 'boss': 40, 'none': 2}, boss_fight_ticks=2400, result='complete'),
            tuned_run(damage_by_kind={'soldier': 6}),  # never reached the boss
            tuned_run('Boss arena', damage_by_kind={'boss': 50}, boss_fight_ticks=600),
        ]
        by_level = report.runs_by_level(records)
        self.assertEqual(list(by_level), ['Boss arena', 'Gatehouse'])
        g = by_level['Gatehouse']
        self.assertEqual(g['runs'], 3)
        self.assertEqual(g['damageByKindRuns'], 3)
        # Kinds in sim order; a run without a kind counts 0 for it.
        self.assertEqual(list(g['damageByKind']), ['guard', 'soldier', 'dog', 'boss', 'none'])
        for kind, mean in {'guard': 40 / 3, 'soldier': 2.0, 'dog': 10 / 3, 'boss': 40 / 3, 'none': 2 / 3}.items():
            self.assertAlmostEqual(g['damageByKind'][kind], mean)
        # Mean over the runs that fought the boss: 20 s and 40 s.
        self.assertEqual(g['bossFightRuns'], 2)
        self.assertAlmostEqual(g['meanBossFightSec'], 30.0)
        self.assertEqual(by_level['Boss arena']['meanBossFightSec'], 10.0)

        path = self.logs.write('runs.jsonl', records)
        out = io.StringIO()
        with redirect_stdout(out):
            report.main([path])
        text = out.getvalue()
        self.assertIn('Runs by level', text)
        self.assertRegex(text, r'Gatehouse\s+runs 3\s+damage guard 13\.3, soldier 2\.0, dog 3\.3, boss 13\.3, none 0\.7'
                               r' \(3 runs\)\s+boss fight 30\.0 s \(2 runs\)')
        out = io.StringIO()
        with redirect_stdout(out):
            report.main([path, '--json'])
        data = json.loads(out.getvalue())
        self.assertEqual(data['runsByLevel']['Gatehouse']['runs'], 3)
        self.assertAlmostEqual(data['runsByLevel']['Gatehouse']['meanBossFightSec'], 30.0)
        # The run counts by result stay as they were.
        self.assertEqual(data['runs'], {'total': 4, 'died': 3, 'complete': 1, 'abandoned': 0})

    def test_old_run_records_without_the_new_fields_are_accepted(self):
        path = self.logs.write('old.jsonl', [run('died'), run('complete'), tuned_run(damage_by_kind={'dog': 8})])
        records = report.load([path])
        self.assertEqual(records.skipped, 0)
        self.assertEqual(len(records), 3)
        g = report.runs_by_level(records)['Gatehouse']
        self.assertEqual((g['runs'], g['damageByKindRuns'], g['bossFightRuns']), (3, 1, 0))
        self.assertEqual(g['damageByKind'], {'dog': 8.0})
        self.assertIsNone(g['meanBossFightSec'])
        # Only old records: no damage by kind, no boss fight, and the report still prints.
        old = report.load([self.logs.write('older.jsonl', [run('died')])])
        self.assertEqual(report.runs_by_level(old)['Gatehouse'],
                         {'runs': 1, 'damageByKindRuns': 0, 'damageByKind': {}, 'bossFightRuns': 0,
                          'meanBossFightSec': None})
        self.assertRegex(report.report_text(old), r'Gatehouse\s+runs 1\s+damage - \(0 runs\)\s+boss fight - \(0 runs\)')
        json.dumps(report.report_json(old), allow_nan=False)

    def test_malformed_new_fields_are_skipped_like_other_malformed_records(self):
        bad = [
            tuned_run(damage_by_kind=[1, 2]),
            tuned_run(damage_by_kind={'guard': 'x'}),
            tuned_run(damage_by_kind={'guard': True}),
            tuned_run(boss_fight_ticks=-1),
            tuned_run(boss_fight_ticks=1.5),
            tuned_run(boss_fight_ticks=True),
        ]
        null_ticks = tuned_run()
        null_ticks['run']['bossFightTicks'] = None
        null_kinds = tuned_run()
        null_kinds['run']['damageByKind'] = None
        path = self.logs.write('bad.jsonl', [*bad, null_ticks, null_kinds, tuned_run(boss_fight_ticks=0)])
        records = report.load([path])
        self.assertEqual(records.skipped, 8)
        self.assertEqual([r['run']['bossFightTicks'] for r in records], [0])

    def test_level_names_from_the_logs_print_safely(self):
        records = report.Records([tuned_run('Gate\x1bhouse', damage_by_kind={'gu\nard': 3})])
        out = report.report_text(records)
        self.assertFalse([c for c in out if not c.isprintable() and c != '\n'], repr(out))
        self.assertIn('Gate?house', out)
        self.assertIn('gu?ard 3.0', out)


if __name__ == '__main__':
    unittest.main()
