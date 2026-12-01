# Payment machines add-on (EDC)

Card machines from **Paytm** and **Pine Labs**, connected over the internet or by cable. In Settle, a Card or UPI payment goes to the machine. The bill is settled only when the machine approves, and the machine's approval code becomes the payment reference.

The code is ported from the quickPOS add-on of the same name: the same companies, connectors and safety rules. It is a signed DinePOS add-on (`docs/adr/0004-signed-addons.md`), installed with its own installer on the main PC, the one whose DinePOS runs the outlet server. Its screens need **DinePOS 0.1.20 or newer**, which added payment buttons from add-ons to Settle.

## What it adds

**Settings › Payment machines** (admin):
- Add, change, **Test** and remove machines. Each machine has:
  - a company: Paytm or Pine Labs;
  - a connection: over the internet, or by cable;
  - what it takes: Card, UPI, or both;
  - whether it is the default machine.
- The merchant key or security token is kept on the main PC only. It is never sent to a screen or written to the audit log.
- **Daily match:** every amount sent to a machine and its result, matched with the bill:
  - **Approved, not settled** and **unclear** rows are flagged;
  - **Reverse on machine** gives the money back on the card or UPI. It is allowed on the same day only and needs the Void-bill right, so a manager PIN may be asked.

**Settle:** one button per machine and payment type, for example **Card on Counter Paytm** or **UPI on Counter Paytm**. Pressing one:
1. sends the printed bill's own total (or the split part's) to the machine;
2. waits for the guest;
3. settles the bill through DinePOS's Settle when the machine approves.

| Machine | Connection | What the shop needs |
|---|---|---|
| Paytm | internet | merchant ID, terminal ID, channel ID, merchant key; Test or Live server |
| Paytm | USB cable | the machine plugged into the main PC (Windows); Paytm's wired library (Paytm_EDC, wired/netV4.0) in a folder |
| Pine Labs | internet | merchant ID, store ID, client ID, security token |
| Pine Labs | cable | Pine Labs' PAD Controller running on a PC in the shop (port 8082); cards only |

## Safety rules
- **No bill is touched until the machine approves.** The amount sent is the bill's own total, never the screen's.
- **An unclear result is never shown as failed.** If the machine stops answering, the server restarts, or a cable answer is lost, the attempt is UNKNOWN: "Check the machine". If the machine shows approved, the cashier settles by hand with the approval code from the slip. A guest is never charged twice.
- **The bill cannot change after approval.** If the bill changed, or another terminal settled it, completing is refused and the cashier is told to reverse the machine payment.
- **Settling happens once.** It runs once per approved payment (a fixed command id), so a retry never settles twice.
- **One attempt at a time.** One machine attempt per bill; a second press says it is already waiting.

## Build and install
- `npm run build -w @dinepos/addon-edc` gives the signed package in `addons/dist/packages/edc/`.
- `npm run installer -w @dinepos/addon-edc` gives `addons/dist/installers/DinePOS-PaymentMachines-Setup-<version>.exe`, which installs into `%ProgramData%\DinePOS\addons\edc\`.
- Raise `version` in `package.json` for each release.

## Tests
`src/backend.test.ts` runs the add-on inside a real DinePOS server, bundled the way the build does. The connectors module is swapped for `src/testing/connectors.ts`, and stand-in servers play Paytm and Pine Labs. It covers:
- Paytm over the internet: signed requests, UPI approved, settled, matched, reversed;
- Pine Labs over the internet: approved, and cancelled from DinePOS;
- Pine Labs by cable: the PAD Controller frame; approved, and declined;
- safety: unclear results, a bill settled elsewhere, no double settle.

`src/connectors.test.ts` checks:
- the Paytm checksum against Paytm's own library;
- the Pine Labs frame;
- that the Paytm USB script carries no shop values.

**Not yet tried on a real machine, or against Paytm's and Pine Labs' real servers.**
