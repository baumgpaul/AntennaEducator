import { describe, it, expect } from 'vitest';

// Every drei <Text> must use the bundled font: without `font`, troika fetches
// fonts from cdn.jsdelivr.net, which the CSP blocks (labels disappear).
const sources = import.meta.glob('/src/**/*.tsx', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;

const IMPORTS_DREI_TEXT = /import \{[^}]*\bText\b[^}]*\} from '@react-three\/drei'/;

describe('3D text labels under the CSP', () => {
  it('pass the bundled font to every drei <Text>', () => {
    const offenders: string[] = [];
    for (const [path, src] of Object.entries(sources)) {
      if (path.includes('__tests__') || !IMPORTS_DREI_TEXT.test(src)) continue;
      for (const tag of src.match(/<Text\b[^>]*>/gs) ?? []) {
        if (!tag.includes('font={TEXT_FONT_URL}')) offenders.push(`${path}: ${tag.slice(0, 60)}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  // threeTextConfig.ts switches off troika's blob: worker on the copy *we* import.
  // If drei gets its own nested copy (a version bump on one side only), drei's
  // <Text> still starts the worker, the CSP blocks it and the labels fail.
  it('ships a single troika-three-text copy, shared with drei', () => {
    const lock = Object.values(
      import.meta.glob('/package-lock.json', { query: '?raw', import: 'default', eager: true }),
    )[0] as string;
    const copies = Object.keys(JSON.parse(lock).packages).filter((p) =>
      /(^|\/)node_modules\/troika-(three-text|three-utils|worker-utils)$/.test(p),
    );
    expect(copies.sort()).toEqual([
      'node_modules/troika-three-text',
      'node_modules/troika-three-utils',
      'node_modules/troika-worker-utils',
    ]);
  });

  it('finds the 3D label components (the scan is not vacuous)', () => {
    const withText = Object.values(sources).filter((src) => IMPORTS_DREI_TEXT.test(src));
    expect(withText.length).toBeGreaterThanOrEqual(3);
  });
});
