import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PaytmWired } from './paytm.js';
import { paytmChecksum, verifyPaytmChecksum } from './paytmChecksum.js';
import { csvFields, frame } from './pinelabs.js';

const KEY = 'kbzk1DSbJiV_O3p5'; // a made-up 16-character test key

describe('machine connectors (same as quickPOS)', () => {
  it("Paytm checksum: identical to Paytm's own library (paytmchecksum 1.5.1); a wrong key or body is refused", () => {
    expect(paytmChecksum('{"paytmMid":"TEST123","amount":"1000"}', KEY, 'Ab1=')).toBe('mNaJTaLBjhrH4I+7hyqCxDlOJzsPLMyl0gjsMlPdKVlnSRwhWnq3tvR+rtGvJOyrn7A7h/K5uYSql45jnzLlg7rJkiX5XUj5AHeCC+TdrK4=');
    expect(paytmChecksum('{"a":"₹ हिंदी"}', KEY, 'xY9/')).toBe('hBTRXtT8qgEfVyEfNmfSKedITrymbbwukwtrpaxfipGECYIJ9oOIOlP/qcClh2iQO8odxLzsoBREJ27mdhE7liwo0w85x6S+aJGAASr/MVo=');
    const c = paytmChecksum('{"x":"1"}', KEY);
    expect(verifyPaytmChecksum('{"x":"1"}', KEY, c)).toBe(true);
    expect(verifyPaytmChecksum('{"x":"2"}', KEY, c)).toBe(false);
    expect(verifyPaytmChecksum('{"x":"1"}', 'AAAAAAAAAAAAAAAA', c)).toBe(false);
    expect(() => paytmChecksum('{}', 'short')).toThrow(/16 characters/);
  });

  it("Pine Labs PAD Controller frame and CSV", () => {
    expect([...frame('4001,TX1,100,,,,,,,')].slice(0, 6)).toEqual([0x10, 0x00, 0x09, 0x97, 0x00, 19]);
    expect(csvFields('105,"7261A9","APPROVED"," ************2802"')).toEqual(['105', '7261A9', 'APPROVED', '************2802']);
  });

  it("Paytm by USB cable: Paytm's library is called from a constant script, values in environment variables; other systems are told plainly", async () => {
    const lib = mkdtempSync(join(tmpdir(), 'paytm-lib-'));
    writeFileSync(join(lib, 'PaytmPayments_v1.0.0.9.dll'), 'stand-in');
    const calls: Array<{ script: string; env: Record<string, string> }> = [];
    const runner = (r: { script: string; env?: Record<string, string> }) => {
      calls.push({ script: r.script, env: r.env ?? {} });
      const out =
        r.env?.PAYTM_OP === 'CHECK'
          ? { statusCode: '000', statusMessage: 'Command Initiated Successfully', version: '1.1.0' }
          : { statusCode: '101', statusMessage: 'Transaction was successful', txnId: 'T-9', authCode: 'A55', rrn: '112233445566', cardNo: '4111XXXXXXXX1111', payMethod: 'DEBIT_CARD', cardScheme: 'VISA' };
      return Promise.resolve({ code: 0, stdout: JSON.stringify(out), stderr: '' });
    };
    try {
      const cfg = { mid: 'TEST123', comPort: 'COM4', libFolder: lib, baud: 115200 };
      expect((await new PaytmWired(cfg, runner, 'win32').check()).ok).toBe(true);
      const r = await new PaytmWired(cfg, runner, 'win32').start({ merchantTxnId: 'TPX1', amount: 52_500, mode: 'CARD', reference: 'Bill 1', startedAt: Date.now() });
      expect(r).toMatchObject({ status: 'APPROVED', approvalCode: 'A55', cardLast4: '1111', paidBy: 'CARD' });
      const sale = calls.find((c) => c.env.PAYTM_OP === 'SALE')!;
      expect([sale.env.PAYTM_PORT, sale.env.PAYTM_AMOUNT, sale.env.PAYTM_MODE, sale.env.PAYTM_MID]).toEqual(['COM4', '52500', 'CARD', 'TEST123']);
      expect(sale.script.includes('TEST123') || sale.script.includes('COM4'), 'no shop value is written into the script').toBe(false);
      expect((await new PaytmWired(cfg, runner, 'linux').check()).message).toMatch(/main PC is a Windows PC/);
      expect((await new PaytmWired({ ...cfg, libFolder: join(lib, 'missing') }, runner, 'win32').check()).message).toMatch(/not in/);
    } finally {
      rmSync(lib, { recursive: true, force: true });
    }
  });
});
