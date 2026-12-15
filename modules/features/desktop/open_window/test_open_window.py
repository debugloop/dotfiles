import json
import os
from pathlib import Path
import re
import shlex
import signal
import subprocess
import sys
import tempfile
import time
import unittest


PLACEMENTS = ("here", "above", "below", "fresh", "first")


def save_state(path, state):
    temporary = path.with_suffix(f".{os.getpid()}.tmp")
    temporary.write_text(json.dumps(state))
    temporary.replace(path)


def mock_command():
    state_path = Path(os.environ["OPEN_WINDOW_TEST_STATE"])
    state = json.loads(state_path.read_text())
    args = sys.argv[1:]
    command = Path(sys.argv[0]).name

    def siblings(output):
        return sorted((w for w in state["workspaces"] if w["output"] == output), key=lambda w: w["idx"])

    def renumber(output, ordered):
        for idx, workspace in enumerate(ordered, 1):
            workspace["output"] = output
            workspace["idx"] = idx

    def occupied(workspace):
        return any(w["workspace_id"] == workspace["id"] for w in state["windows"])

    def ensure_tail(output):
        ordered = siblings(output)
        if not ordered or ordered[-1]["name"] or occupied(ordered[-1]):
            state["workspaces"].append({"id": state["next_id"], "idx": len(ordered) + 1, "output": output, "name": None})
            state["next_id"] += 1

    def clean(output):
        ensure_tail(output)
        ordered = siblings(output)
        keep = [w for w in ordered if w["name"] or w.get("is_active") or occupied(w) or w is ordered[-1]
                or (state["top_empty"] and w is ordered[0])]
        state["workspaces"] = [w for w in state["workspaces"] if w["output"] != output or w in keep]
        renumber(output, keep)

    if command == "ps":
        print(f"{os.getppid()} pts/1" if "--ppid" in args else os.environ["KITTY_PID"])
    elif command == "kitty":
        staging = next(w for w in state["workspaces"] if w["name"] == "launcher-staging")
        assert not staging.get("is_active", False)
        assert "--title" not in args
        session = Path(args[args.index("--session") + 1]).read_text().splitlines()
        app_id = session[0].removeprefix("os_window_class ")
        assert re.fullmatch(r"open-window-staging-[0-9a-f]{32}", app_id)
        assert "--class" not in args
        launcher = shlex.split(session[1].removeprefix("launch "))
        child = shlex.split(Path(launcher[1]).read_text().removeprefix("exec "))
        assert child[8:] == state["command"], child
        assert "WINDOW_TITLE=test · Test placement" in child
        state["socket"] = args[args.index("--listen-on") + 1]
        state["title_is_fixed"] = True
        state["initial_class"] = app_id
        state["activation_env"] = {key: os.environ.get(key) for key in ("XDG_ACTIVATION_TOKEN", "DESKTOP_STARTUP_ID")}
        new_id = 99 + len(state["spawned"])
        state["spawned"].append(new_id)
        state["events"].append("spawn")
        if not state["no_window"]:
            state["windows"].append({"id": new_id, "pid": 888888, "app_id": app_id, "workspace_id": staging["id"], "title": "kitty"})
        if state["activation_env"]["XDG_ACTIVATION_TOKEN"]:
            state["focus"] = new_id
            state["workspace_switches"].append(staging["id"])
        if state["navigate_during_launch"]:
            state["focus"] = 3
            for workspace in state["workspaces"]:
                workspace["is_focused"] = workspace["id"] == 202
                if workspace["output"] == "DP-2":
                    workspace["is_active"] = workspace["id"] == 202
        state["active_at_spawn"] = {w["output"]: w["id"] for w in state["workspaces"] if w.get("is_active")}
        save_state(state_path, state)
    elif command == "kitten":
        assert args[:4] == ["@", "--to", state["socket"], "set-window-title"]
        assert args[4:6] == ["--match", "all"]
        launch_events = state["events"][max(i for i, event in enumerate(state["events"]) if event == "spawn"):]
        assert "move" not in launch_events and "reorder" not in launch_events
        state["title_is_fixed"] = "--temporary" not in args
        state["final_title"] = args[-1]
        state["events"].append("title-handoff")
        save_state(state_path, state)
    elif command == "socat":
        action = json.load(sys.stdin)["Action"]
        if "SetWorkspaceName" in action:
            request = action["SetWorkspaceName"]
            staging = next(w for w in state["workspaces"] if w["id"] == request["workspace"]["Id"])
            assert staging["name"] in (None, "launcher-staging")
            staging["name"] = request["name"]
            state["events"].append("create")
            ensure_tail(staging["output"])
        elif "UnsetWorkspaceName" in action:
            staging = next(w for w in state["workspaces"] if w["id"] == action["UnsetWorkspaceName"]["reference"]["Id"])
            staging["name"] = None
            state["events"].append("cleanup")
            clean(staging["output"])
        elif "MoveWindowToWorkspace" in action:
            request = action["MoveWindowToWorkspace"]
            assert request["window_id"] in state["spawned"]
            assert request["focus"] is False
            state["move"] = request
            state["events"].append("move")
            if state["reject_move"]:
                save_state(state_path, state)
                print(json.dumps({"Err": "test move failure"}))
                return
            window = next(w for w in state["windows"] if w["id"] == request["window_id"])
            window["workspace_id"] = request["reference"]["Id"]
        elif "MoveWorkspaceToMonitor" in action:
            request = action["MoveWorkspaceToMonitor"]
            workspace = next(w for w in state["workspaces"] if w["id"] == request["reference"]["Id"])
            assert workspace["name"] == "launcher-staging"
            assert not workspace.get("is_active", False)
            if state["reject_workspace"] == "output":
                save_state(state_path, state)
                print(json.dumps({"Err": "test workspace move failure"}))
                return
            old_output = workspace["output"]
            ordered = siblings(request["output"])
            active_idx = next(w["idx"] for w in ordered if w.get("is_active"))
            ordered.insert(active_idx, workspace)
            renumber(request["output"], ordered)
            state["events"].append("output")
            clean(old_output)
            clean(request["output"])
        elif "MoveWorkspaceToIndex" in action:
            request = action["MoveWorkspaceToIndex"]
            if state["top_empty"]:
                assert request["index"] > 1, "do not move into Niri's reserved empty top slot"
            workspace = next(w for w in state["workspaces"] if w["id"] == request["reference"]["Id"])
            assert workspace["name"] == "launcher-staging"
            assert occupied(workspace)
            if state["reject_workspace"] == "reorder":
                save_state(state_path, state)
                print(json.dumps({"Err": "test workspace reorder failure"}))
                return
            ordered = siblings(workspace["output"])
            new_idx = min(max(request["index"], 1), len(ordered)) - 1
            ordered.remove(workspace)
            ordered.insert(new_idx, workspace)
            renumber(workspace["output"], ordered)
            state["events"].append("reorder")
            clean(workspace["output"])
        else:
            raise AssertionError(action)
        save_state(state_path, state)
        print(json.dumps({"Ok": "Handled"}))
    elif command == "niri":
        if args[:2] == ["msg", "--json"]:
            print(json.dumps(state[args[2]]))
        elif args[:4] == ["msg", "action", "focus-window", "--id"]:
            state["focus"] = int(args[4])
            save_state(state_path, state)
        elif args[:4] == ["msg", "action", "spawn", "--"]:
            if state["spawn_failure"]:
                print("test spawn failure", file=sys.stderr)
                sys.exit(1)
            time.sleep(0.1)
            env = os.environ | {"XDG_ACTIVATION_TOKEN": "compositor-token", "DESKTOP_STARTUP_ID": "startup-id"}
            subprocess.run(args[4:], env=env, check=True)
        else:
            raise AssertionError(f"unexpected action: {args}")
    elif command != "sleep":
        raise AssertionError(command)


class OpenWindowTests(unittest.TestCase):
    def run_launcher(self, placement="here", navigate=False, dry_run=False, reject=False,
                     existing_stage=False, spawn_failure=False, no_window=False,
                     launches=1, interrupt=False, active_tail=False, focused_output="DP-2", home_id=101,
                     reject_workspace=None, top_empty=False, command=("true",), from_desktop=False,
                     home_window=None):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            mock = root / "mock"
            mock.write_text(f"#!{sys.executable}\n" + Path(__file__).read_text())
            mock.chmod(0o755)
            for tool in ("niri", "kitty", "kitten", "ps", "socat", "sleep"):
                (root / tool).symlink_to(mock)
            state_path = root / "state.json"
            initial = {
                "windows": [
                    {"id": 1, "pid": 777777, "workspace_id": home_id},
                    {"id": 2, "pid": 222222, "workspace_id": 201},
                    {"id": 3, "pid": 333333, "workspace_id": 202},
                    {"id": 4, "pid": 444444, "workspace_id": 102},
                ],
                "workspaces": [
                    {"id": 101, "idx": 1, "output": "DP-1", "name": None, "is_active": True, "is_focused": focused_output == "DP-1"},
                    {"id": 102, "idx": 2, "output": "DP-1", "name": None},
                    {"id": 103, "idx": 3, "output": "DP-1", "name": None},
                    {"id": 201, "idx": 1, "output": "DP-2", "name": None, "is_active": not active_tail, "is_focused": focused_output == "DP-2" and not active_tail},
                    {"id": 202, "idx": 2, "output": "DP-2", "name": None},
                    {"id": 900, "idx": 3, "output": "DP-2", "name": "launcher-staging" if existing_stage else None},
                    {"id": 901, "idx": 4, "output": "DP-2", "name": None, "is_focused": active_tail, "is_active": active_tail},
                ],
                "next_id": 902,
                "focus": None if active_tail else (1 if focused_output == "DP-1" else 2),
                "workspace_switches": [], "events": [], "spawned": [],
                "navigate_during_launch": navigate, "reject_move": reject,
                "spawn_failure": spawn_failure, "no_window": no_window, "reject_workspace": reject_workspace,
                "top_empty": top_empty,
                "command": list(command),
            }
            if top_empty:
                for workspace in initial["workspaces"]:
                    workspace["idx"] += 1
                initial["workspaces"].extend([
                    {"id": 100, "idx": 1, "output": "DP-1", "name": None},
                    {"id": 200, "idx": 1, "output": "DP-2", "name": None},
                ])
            state_path.write_text(json.dumps(initial))
            registry = root / "registry"
            args = ["bash", SCRIPT, "--name", "test", "--task", "Test placement", "--placement", placement, "--registry", str(registry)]
            if dry_run:
                args.append("--dry-run")
            args.extend(["--", *command])
            env = os.environ | {"PATH": f"{root}:{os.environ['PATH']}", "KITTY_PID": "777777",
                                "XDG_RUNTIME_DIR": str(root), "NIRI_SOCKET": str(root / "unused.sock"), "OPEN_WINDOW_TEST_STATE": str(state_path)}
            if from_desktop:
                args.insert(2, "--from-desktop")
                del env["KITTY_PID"]
            if home_window is not None:
                args[2:2] = ["--home-window", str(home_window)]
                del env["KITTY_PID"]
            processes = [subprocess.Popen(args, env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True) for _ in range(launches)]
            try:
                if interrupt:
                    deadline = time.monotonic() + 10
                    while time.monotonic() < deadline:
                        if "spawn" in json.loads(state_path.read_text())["events"]:
                            break
                        time.sleep(0.01)
                    else:
                        self.fail("the launch did not reach spawn")
                    processes[0].send_signal(signal.SIGTERM)
                results = []
                for process in processes:
                    stdout, stderr = process.communicate(timeout=20)
                    results.append(subprocess.CompletedProcess(args, process.returncode, stdout, stderr))
            finally:
                for process in processes:
                    if process.poll() is None:
                        process.kill()
                        process.wait()
            return results, json.loads(state_path.read_text()), registry.read_text() if registry.exists() else None

    def test_command_flags_and_spaces_survive_session_serialization(self):
        results, _, _ = self.run_launcher(command=(
            "/path with spaces/pi", "--name", "a b c", "-n", "literal", "--",
            "Ping back: 'quoted' \"text\" $HOME $(false) \\ end",
        ))
        self.assertEqual(results[0].returncode, 0, results[0].stderr)

    def assert_placement(self, state, placement, home_id=101):
        target_id = state["windows"][-1]["workspace_id"]
        target = next(w for w in state["workspaces"] if w["id"] == target_id)
        home = next(w for w in state["workspaces"] if w["id"] == home_id)
        self.assertEqual(target["output"], "DP-1")
        self.assertFalse(any(w["name"] == "launcher-staging" for w in state["workspaces"]))
        self.assertEqual(state["workspace_switches"], [])
        self.assertEqual({w["output"]: w["id"] for w in state["workspaces"] if w.get("is_active")}, state["active_at_spawn"])
        self.assertEqual([w["workspace_id"] for w in state["windows"][:4]], [home_id, 201, 202, 102])
        if placement == "here":
            self.assertEqual(target_id, home_id)
        else:
            self.assertNotIn(target_id, (101, 102, 201, 202))
            self.assertEqual(sum(w["workspace_id"] == target_id for w in state["windows"]), 1)
            if placement == "above":
                self.assertEqual(target["idx"] + 1, home["idx"])
            elif placement == "below":
                self.assertEqual(target["idx"], home["idx"] + 1)
            elif placement == "first":
                occupied_ids = {w["workspace_id"] for w in state["windows"]}
                self.assertEqual(target["idx"], min(w["idx"] for w in state["workspaces"]
                                                  if w["output"] == "DP-1" and w["id"] in occupied_ids))
            else:
                self.assertTrue(all(w["idx"] < target["idx"] for w in state["workspaces"] if w["output"] == "DP-1" and w["id"] in (101, 102)))
        occupied_order = [w["id"] for w in sorted(state["workspaces"], key=lambda w: w["idx"]) if w["id"] in (101, 102)]
        self.assertEqual(occupied_order, [101, 102])

    def test_titles_are_replaceable_by_default(self):
        for placement in PLACEMENTS:
            with self.subTest(placement=placement):
                results, state, _ = self.run_launcher(placement)
                self.assertEqual(results[0].returncode, 0, results[0].stderr)
                self.assertFalse(state["title_is_fixed"])
                self.assertEqual(state["final_title"], "test · Test placement")
                self.assertEqual(state["focus"], 2)
                self.assertEqual(state["workspace_switches"], [])
                self.assert_placement(state, placement)

    def test_background_launch(self):
        for existing_stage in (False, True):
            for placement in PLACEMENTS:
                for navigate in (False, True):
                    with self.subTest(existing_stage=existing_stage, placement=placement, navigate=navigate):
                        results, state, registry = self.run_launcher(placement, navigate, existing_stage=existing_stage)
                        self.assertEqual(results[0].returncode, 0, results[0].stderr)
                        self.assertEqual(state["activation_env"], {"XDG_ACTIVATION_TOKEN": None, "DESKTOP_STARTUP_ID": None})
                        self.assertEqual(state["focus"], 3 if navigate else 2)
                        self.assert_placement(state, placement)
                        self.assertIn("test\t99\t", registry)

    def test_source_output_is_focused(self):
        for placement in PLACEMENTS:
            with self.subTest(placement=placement):
                results, state, _ = self.run_launcher(placement, focused_output="DP-1")
                self.assertEqual(results[0].returncode, 0, results[0].stderr)
                self.assertEqual(state["focus"], 1)
                self.assert_placement(state, placement)

    def test_desktop_launch_uses_focused_workspace_without_kitty_parent(self):
        results, state, _ = self.run_launcher(from_desktop=True)
        self.assertEqual(results[0].returncode, 0, results[0].stderr)
        self.assertEqual(state["focus"], 2)
        self.assertEqual(state["workspace_switches"], [])
        window = next(window for window in state["windows"] if window["id"] == 99)
        self.assertEqual(window["workspace_id"], 201)

    def test_home_window_launch_joins_its_workspace_without_focus(self):
        results, state, _ = self.run_launcher(home_window=4)
        self.assertEqual(results[0].returncode, 0, results[0].stderr)
        self.assertEqual(state["windows"][-1]["workspace_id"], 102)
        self.assertEqual(state["focus"], 2)
        self.assertEqual(state["workspace_switches"], [])
        self.assertEqual({w["output"]: w["id"] for w in state["workspaces"] if w.get("is_active")}, state["active_at_spawn"])
        self.assertFalse(any(w["name"] == "launcher-staging" for w in state["workspaces"]))

    def test_missing_home_window_fails_before_spawn(self):
        results, state, _ = self.run_launcher(home_window=12345)
        self.assertNotEqual(results[0].returncode, 0)
        self.assertNotIn("spawn", state["events"])

    def test_desktop_fresh_launch_keeps_focus(self):
        results, state, _ = self.run_launcher("fresh", from_desktop=True)
        self.assertEqual(results[0].returncode, 0, results[0].stderr)
        self.assertEqual(state["focus"], 2)
        self.assertEqual(state["workspace_switches"], [])
        target = next(w for w in state["workspaces"] if w["id"] == state["windows"][-1]["workspace_id"])
        occupied_ids = {w["workspace_id"] for w in state["windows"]}
        self.assertEqual(target["output"], "DP-2")
        self.assertEqual(target["idx"], max(w["idx"] for w in state["workspaces"] if w["output"] == "DP-2" and w["id"] in occupied_ids))
        self.assertEqual(sum(w["workspace_id"] == target["id"] for w in state["windows"]), 1)

    def test_agent_workspace_is_not_the_active_workspace(self):
        for placement in ("above", "below", "fresh", "first"):
            with self.subTest(placement=placement):
                results, state, _ = self.run_launcher(placement, home_id=102)
                self.assertEqual(results[0].returncode, 0, results[0].stderr)
                self.assert_placement(state, placement, home_id=102)

    def test_reserved_empty_workspace_above_first(self):
        for placement in PLACEMENTS:
            with self.subTest(placement=placement):
                results, state, _ = self.run_launcher(placement, focused_output="DP-1", top_empty=True)
                self.assertEqual(results[0].returncode, 0, results[0].stderr)
                self.assertEqual(state["focus"], 1)
                self.assertEqual(next(w for w in state["workspaces"] if w["id"] == 100)["idx"], 1)
                self.assert_placement(state, placement)

    def test_dry_run(self):
        for placement in PLACEMENTS:
            with self.subTest(placement=placement):
                results, state, registry = self.run_launcher(placement, dry_run=True)
                self.assertEqual(results[0].returncode, 0, results[0].stderr)
                self.assertEqual(state["events"], [])
                self.assertIsNone(registry)
                expected_idx = {"here": 1, "above": 1, "below": 2, "fresh": 3, "first": 1}[placement]
                self.assertIn(f"target_idx={expected_idx}", results[0].stdout)

    def test_failures_remove_staging_name(self):
        for options, error in (({"reject": True}, "test move failure"),
                               ({"placement": "below", "reject_workspace": "output"}, "test workspace move failure"),
                               ({"placement": "below", "reject_workspace": "reorder"}, "test workspace reorder failure"),
                               ({"spawn_failure": True}, "test spawn failure"),
                               ({"no_window": True}, "did not appear"), ({"no_window": True, "interrupt": True}, "")):
            with self.subTest(options=options):
                results, state, registry = self.run_launcher(**options)
                self.assertNotEqual(results[0].returncode, 0)
                self.assertIn(error, results[0].stderr)
                self.assertEqual(state["focus"], 2)
                self.assertFalse(any(w["name"] == "launcher-staging" for w in state["workspaces"]))
                self.assertEqual(state["events"][-1], "cleanup")
                self.assertIsNone(registry)

    def test_active_empty_workspace(self):
        results, state, _ = self.run_launcher(active_tail=True)
        self.assertEqual(results[0].returncode, 0, results[0].stderr)
        self.assertIsNone(state["focus"])
        self.assertEqual(state["workspace_switches"], [])
        self.assertEqual(state["events"], ["create", "cleanup", "create", "spawn", "title-handoff", "move", "cleanup"])
        self.assertFalse(any(w["name"] == "launcher-staging" for w in state["workspaces"]))
        self.assertNotIn(902, [w["id"] for w in state["workspaces"]])
        self.assertIn(901, [w["id"] for w in state["workspaces"]])

    def test_concurrent_launches(self):
        for placement in ("here", "below"):
            with self.subTest(placement=placement):
                results, state, registry = self.run_launcher(placement, launches=2)
                for result in results:
                    self.assertEqual(result.returncode, 0, result.stderr)
                self.assertFalse(any(w["name"] == "launcher-staging" for w in state["workspaces"]))
                self.assertEqual(state["workspace_switches"], [])
                self.assertEqual(len(registry.splitlines()), 2)
                if placement != "here":
                    self.assertNotEqual(state["windows"][-1]["workspace_id"], state["windows"][-2]["workspace_id"])


if __name__ == "__main__":
    if Path(sys.argv[0]).name in ("niri", "kitty", "kitten", "ps", "socat", "sleep"):
        mock_command()
    else:
        SCRIPT = sys.argv.pop(1)
        unittest.main()
