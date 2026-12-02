import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

/** Story 23.3 (AC8, NFR-23.1): the Pago Móvil placeholder account must never come back. */
function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

describe('checkout has no placeholder payment account', () => {
  const root = join(__dirname);
  const files = walk(root).filter(
    (f) => f.endsWith('.ts') && !f.endsWith('no-placeholder.spec.ts'),
  );

  it('no file in src/checkout mentions PLACEHOLDER or the removed constant', () => {
    for (const f of files) {
      const text = readFileSync(f, 'utf8');
      expect(text, f).not.toMatch(/PLACEHOLDER/);
      expect(text, f).not.toMatch(/pago-movil-instructions/);
    }
  });

  it('the removed constant identifier appears nowhere in src', () => {
    const all = walk(join(__dirname, '..')).filter(
      (f) => f.endsWith('.ts') && !f.endsWith('no-placeholder.spec.ts'),
    );
    for (const f of all)
      expect(readFileSync(f, 'utf8'), f).not.toContain(
        'PAGO_MOVIL_PLACEHOLDER_ACCOUNT',
      );
  });

  it('the constant file is gone', () => {
    expect(
      files.some((f) => f.endsWith('pago-movil-instructions.constant.ts')),
    ).toBe(false);
  });
});
