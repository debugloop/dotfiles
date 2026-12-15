import errno
import hashlib
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

import recover


class RecoveryTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.sys = self.root / "sys"
        self.command = self.root / "command"
        self.command.touch()
        self.policy = {
            "monitorSerialSha256": hashlib.sha256(b"TEST-MONITOR").hexdigest(),
            "usbHostController": "0000:00:14.0",
            "usbPortMap": {"port0": 5, "port1": 1},
        }
        self.add_monitor(5)
        controller = self.sys / "devices/platform/USBC000:00"
        controller.mkdir(parents=True)
        for port in ("port0", "port1"):
            directory = self.sys / "class/typec" / port
            directory.mkdir(parents=True)
            (directory / "device").symlink_to(controller)
            self.put(f"class/typec/{port}/power_role", "[source] sink")
            self.put(f"class/typec/{port}/power_operation_mode", "usb_power_delivery")
        (self.sys / "class/typec/port0-partner").mkdir()
        self.put("class/power_supply/AC/online", "0")
        for number in (1, 2):
            self.put(
                f"class/power_supply/ucsi-source-psy-USBC000:{number:03d}/online", "0"
            )
        self.sleep = Mock()

    def put(self, name, value):
        path = self.sys / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(value)

    def add_monitor(self, number, serial="TEST-MONITOR"):
        hub = self.sys / f"devices/pci0000:00/0000:00:14.0/usb3/3-{number}"
        device = hub / f"3-{number}.3"
        device.mkdir(parents=True)
        for p, value in (
            (hub / "idVendor", "0bda"),
            (hub / "idProduct", "5411"),
            (device / "idVendor", "043e"),
            (device / "idProduct", "9a39"),
            (device / "serial", serial),
        ):
            p.write_text(value)
        links = self.sys / "bus/usb/devices"
        links.mkdir(parents=True, exist_ok=True)
        (links / f"3-{number}.3").symlink_to(device)
        return device

    def healthy(self, port="port0"):
        self.put("class/power_supply/AC/online", "1")
        self.put(f"class/typec/{port}/power_role", "source [sink]")
        number = recover.CONNECTORS[port]
        self.put(f"class/power_supply/ucsi-source-psy-USBC000:{number:03d}/online", "1")

    def run_recovery(self):
        return recover.recover(
            self.policy, sysfs=self.sys, command_file=self.command, sleep=self.sleep
        )

    def test_target_monitor_receives_one_verified_request(self):
        def write(path, word):
            path.write_text(f"0x{word:08x}\n")
            self.healthy()

        with patch.object(recover, "write_command", side_effect=write) as request:
            self.assertEqual(self.run_recovery(), 0)
        request.assert_called_once_with(self.command, 0x0101000B)
        self.sleep.assert_called_once_with(10)

    def test_communication_error_can_still_recover(self):
        def write(_path, _word):
            self.healthy()
            raise OSError(errno.ECOMM, "test communication error")

        with patch.object(recover, "write_command", side_effect=write) as request:
            self.assertEqual(self.run_recovery(), 0)
        self.assertEqual(request.call_count, 1)

    def test_failure_does_not_retry(self):
        with patch.object(
            recover,
            "write_command",
            side_effect=OSError(errno.EINVAL, "test rejection"),
        ) as request:
            self.assertEqual(self.run_recovery(), 1)
        self.assertEqual(request.call_count, 1)

    def test_disconnect_before_request_is_a_no_op(self):
        with (
            patch.object(recover, "monitor_port", side_effect=["port0", None]),
            patch.object(recover, "write_command") as request,
        ):
            self.assertEqual(self.run_recovery(), 0)
        request.assert_not_called()

    def test_other_monitor_serial_is_ignored(self):
        device = (self.sys / "bus/usb/devices/3-5.3").resolve()
        (device / "serial").write_text("OTHER-MONITOR")
        with patch.object(recover, "write_command") as request:
            self.assertEqual(self.run_recovery(), 0)
        request.assert_not_called()

    def test_monitor_on_other_usb_path_cannot_target_a_phone(self):
        (self.sys / "bus/usb/devices/3-5.3").unlink()
        self.add_monitor(6)
        with patch.object(recover, "write_command") as request:
            self.assertEqual(self.run_recovery(), 0)
        request.assert_not_called()

    def test_healthy_connection_and_existing_sink_are_no_ops(self):
        self.healthy()
        with patch.object(recover, "write_command") as request:
            self.assertEqual(self.run_recovery(), 0)
            self.put("class/power_supply/AC/online", "0")
            self.assertEqual(self.run_recovery(), 0)
        request.assert_not_called()

    def test_wrong_typec_controller_is_ignored(self):
        link = self.sys / "class/typec/port0/device"
        link.unlink()
        link.symlink_to(self.sys / "devices/platform/OTHER")
        with patch.object(recover, "write_command") as request:
            self.assertEqual(self.run_recovery(), 0)
        request.assert_not_called()

    def test_second_physical_port_uses_second_connector(self):
        (self.sys / "bus/usb/devices/3-5.3").unlink()
        self.add_monitor(1)
        (self.sys / "class/typec/port1-partner").mkdir()

        def write(path, word):
            path.write_text(f"0x{word:08x}\n")
            self.healthy("port1")

        with patch.object(recover, "write_command", side_effect=write) as request:
            self.assertEqual(self.run_recovery(), 0)
        request.assert_called_once_with(self.command, 0x0102000B)


if __name__ == "__main__":
    unittest.main()
