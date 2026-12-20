import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { sanitizeForCodeBlock } from '../src/text';

describe('sanitizeForCodeBlock', () => {
  it('leaves ordinary commands alone', () => {
    assert.equal(sanitizeForCodeBlock('npm run dev -- --port 3000'), 'npm run dev -- --port 3000');
  });

  it('cannot close the code block', () => {
    const hostile = 'node x.js ```\n[Click](command:workbench.action.closeWindow)';
    const clean = sanitizeForCodeBlock(hostile);
    assert.ok(!clean.includes('`'), 'no backticks');
    assert.ok(!clean.includes('\n'), 'no line breaks');
  });

  it('removes control characters and line separators', () => {
    assert.equal(sanitizeForCodeBlock('a\u0000b\u001b[31mc\u2028d'), 'ab[31mc d');
  });

  it('shortens very long text', () => {
    const clean = sanitizeForCodeBlock('x'.repeat(2000), 100);
    assert.equal(clean.length, 100);
    assert.ok(clean.endsWith('…'));
  });
});
