import { describe, expect, it } from 'vitest';
import { customerKey, phoneDigits } from './customers.js';

describe('phoneDigits / customerKey', () => {
  it('reads an Indian mobile however it was typed', () => {
    for (const p of ['9845012345', '+91 98450 12345', '091-9845012345', '00919845012345', '098450 12345']) expect(phoneDigits(p)).toBe('9845012345');
  });
  it('keeps other numbers whole and gives null for no digits', () => {
    expect(phoneDigits('+44 20 7946 0958')).toBe('442079460958');
    expect(phoneDigits('080 2222 3333')).toBe('8022223333');
    expect(phoneDigits(' - ')).toBeNull();
    expect(phoneDigits(null)).toBeNull();
  });
  it('keys by mobile first, then by the name in lower case, else null', () => {
    expect(customerKey('Ravi', '+91 98450 12345')).toBe('m:9845012345');
    expect(customerKey('  Ravi   Kumar ', null)).toBe('n:ravi kumar');
    expect(customerKey('  ', '')).toBeNull();
  });
});
