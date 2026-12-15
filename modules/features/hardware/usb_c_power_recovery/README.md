# LG USB-C power recovery

`usb_c_power_recovery` enables one recovery service on `delos`.
A timer starts it 30 seconds after boot and five minutes after the previous check completes.
The timer allows up to ten seconds of scheduling delay.
The existing NixOS resume hook also starts the same service without delaying resume.
If the monitor enumerates later, the next timer check handles it.

The service sends no desktop notifications.
It does not collect traces, snapshots, or persistent diagnostic logs.
The captured archives from the investigation remain untouched.

## Recovery conditions

The helper sends the tested sink-only `SET_PDR` request only when:

- External power is offline.
- The monitor's USB control device matches the configured serial hash.
- Its internal USB hub connects directly through the configured PCI controller and USB root port.
- That path maps to a supported UCSI connector on `USBC000:00`.
- The connector has a partner and reports the PD source role.

The explicit wiring map avoids guessing from a display name or from another connected USB-C device.
If identification fails, the helper makes no request.
No raw serial number appears in the journal.
The current `delos` map assigns USB root port 5 to `port0`, and root port 1 to `port1`.
The UCSI connector numbers are 1 and 2 respectively.

The helper inhibits lid-triggered sleep and ordinary sleep requests during each check.
It makes at most one request, then waits ten seconds.
It reports recovery only if AC and the selected USB-C supply are online and the port reports sink.
A controller communication error remains a journal warning even if power recovers.
A failed attempt has no immediate retry. The timer checks again later.

The request does not reset the link, reset the controller, or update firmware.
Its policy clears when the device disconnects or the controller resets.
The display or USB devices can disconnect briefly during recovery.
If the display does not return, the laptop can suspend when the inhibitor ends.

## Operation

After rebuilding, check the timer:

```sh
systemctl status usb-c-power-recover.timer
```

Inspect checks and recovery results:

```sh
journalctl -u usb-c-power-recover.service
```

Start the same service manually:

```sh
sudo systemctl start usb-c-power-recover.service
```

The packaged helper also remains available as `sudo usb-c-power-recover`.
A private runtime lock prevents overlapping checks.
There is no new passwordless sudo rule and no user-session hook.
Failed recovery produces a failed service result and journal messages, not a notification.
Use the power LED or journal to check the result.
