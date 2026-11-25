import unittest

from interaction import DownloadOutput, LoginBudget

LOGIN_PROMPT = (
    b"Enter=login complete, retry group; n=Institute no access "
    b"(marks whole platform; be cautious); s=skip group; q=stop login assistance: "
)


class DownloadOutputTests(unittest.TestCase):
    def test_wrapped_console_groups_remain_distinct_without_retry_output(self):
        events, controls = [], []
        output = DownloadOutput(lambda **event: events.append(event), controls.append)
        first = b"Institutional login\nassistance\n[1/2] \n" + b"publisher.\n" * 7
        for byte in first + b" (2 paper(s))\n" + LOGIN_PROMPT:
            output.feed(bytes([byte]))
        output.feed(b"\n[2/2] second.publisher (1 paper(s))\n" + LOGIN_PROMPT)
        self.assertEqual(controls, [2, 1])
        self.assertEqual([event["status"] for event in events], ["action_required"] * 2)

    def test_paper_text_and_ended_assistance_do_not_request_login(self):
        events, controls = [], []
        output = DownloadOutput(lambda **event: events.append(event), controls.append)
        output.feed(b"[1/1] doi: paper\n[1/1] ordinary (2 paper(s))\n" + LOGIN_PROMPT)
        output.feed(b"\nInstitutional login assistance\nStopping institutional-login assistance.\n")
        output.feed(b"[1/1] ordinary (2 paper(s))\n" + LOGIN_PROMPT)
        self.assertFalse(controls)
        self.assertNotIn("action_required", [event["status"] for event in events])

    def test_reports_wrapped_captcha_once_then_resumes(self):
        events = []
        output = DownloadOutput(lambda **event: events.append(event))
        output.feed(b"[1/2] doi: 10.1234/first\n    ! CAPTCHA / bot challenge")
        output.feed(b" detected \xe2\x80\x94 please solve it\n    in the browser")
        output.feed(b"\n    ...still waiting for you to solve the captcha\n")
        output.feed(
            b"    challenge cleared \xe2\x80\x94 continuing.\n[2/2] url: https://example.org/paper"
        )
        self.assertEqual(
            [step["status"] for step in events],
            [
                "running",
                "action_required",
                "running",
                "running",
            ],
        )
        self.assertEqual(events[-1]["current"], 2)

    def test_only_live_login_prompt_requests_action(self):
        events = []
        controls = []
        output = DownloadOutput(lambda **event: events.append(event), controls.append)
        output.feed(
            b"  institutional login required \xe2\x80\x94 no independent fallback remains\r\n"
        )
        output.feed(b"Institutional login assistance\r\n[1/2] publisher.test (2 paper(s))\r\n")
        self.assertEqual(events, [])
        output.feed(b"Enter=login complete, retry group; n=Institute no access")
        self.assertEqual(controls, [])
        output.feed(
            b" (marks whole platform; be cautious); s=skip group; q=stop login assistance: "
        )
        self.assertEqual(events[-1]["status"], "action_required")
        self.assertEqual(controls, [2])
        output.feed(b"\nStopping institutional-login assistance.\n")
        self.assertEqual(events[-1]["status"], "running")
        output.feed(b"Press Enter\n alone to finish.")
        self.assertEqual(controls, [2, None])

    def test_group_and_total_login_wait_do_not_consume_download_budget(self):
        budget = LoginBudget(started=0, execution=30, per_group=10, total=15)
        budget.begin(20)
        self.assertIsNone(budget.command(29, None))
        self.assertEqual(budget.command(30, None), "s\n")
        self.assertFalse(budget.execution_expired(30))
        budget.begin(35)
        self.assertEqual(budget.command(40, "retry"), "q\n")
        self.assertFalse(budget.execution_expired(44))
        self.assertTrue(budget.execution_expired(45))
