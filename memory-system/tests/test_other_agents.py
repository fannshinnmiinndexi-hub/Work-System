"""Messages to the agent from other agents (a subagent's report, another session's, a teammate's,
a channel's) are not the user's words, and the records don't keep them as hers."""
import json
import unittest

from memsys.records import parse_claude_lines, split_user_text


def line(**o):
    return json.dumps({"type": "user", "uuid": "u", "timestamp": "2026-12-10T08:00:00Z", **o}).encode()


class OtherAgents(unittest.TestCase):
    def test_peer_turns_are_not_hers(self):
        out = parse_claude_lines([
            line(origin={"kind": "human"}, message={"role": "user", "content": "Research it"}),
            line(origin={"kind": "peer", "name": "web-fetch"}, message={"role": "user", "content": "A report"}),
            line(origin={"kind": "coordinator"}, message={"role": "user", "content": "Wrap up"}),
        ])
        self.assertEqual([(e["kind"], e["text"]) for e in out], [("user", "Research it")])

    def test_peer_tags_are_dropped(self):
        for text in ('<agent-message from="a1">\n[Subagent hand-back] …\n  report\n</agent-message>',
                     '<cross-session-message from="x" from-name="Video">done</cross-session-message>',
                     '<teammate-message teammate_id="t">green</teammate-message>',
                     '<channel source="ci">failed</channel>',
                     '<tools-used-before-summary>Read</tools-used-before-summary>'):
            self.assertEqual(split_user_text(text), [], text)
        self.assertEqual(split_user_text("<channel source=\"ci\">x</channel>Go on"), [("user", "Go on")])


if __name__ == "__main__":
    unittest.main()
