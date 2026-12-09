import { brandCues, parseReview } from './creative.service';
import { imageInfo } from './image-info';

describe('imageInfo', () => {
  it('reads PNG, JPEG and WebP sizes from bytes', () => {
    const pngHead = Buffer.alloc(24);
    pngHead.writeUInt32BE(0x89504e47, 0);
    pngHead.write('IHDR', 12, 'ascii');
    pngHead.writeUInt32BE(640, 16);
    pngHead.writeUInt32BE(480, 20);
    expect(imageInfo(pngHead)).toEqual({ mimeType: 'image/png', width: 640, height: 480 });

    // SOI, APP0 (len 4), SOF0 (len 17: precision, height 300, width 200)
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x01, 0x2c, 0x00, 0xc8, 0, 0, 0, 0, 0, 0, 0]);
    expect(imageInfo(jpeg)).toEqual({ mimeType: 'image/jpeg', width: 200, height: 300 });

    const webp = Buffer.alloc(30);
    webp.write('RIFF', 0, 'ascii');
    webp.write('WEBP', 8, 'ascii');
    webp.write('VP8X', 12, 'ascii');
    webp.writeUIntLE(1919, 24, 3);
    webp.writeUIntLE(1079, 27, 3);
    expect(imageInfo(webp)).toEqual({ mimeType: 'image/webp', width: 1920, height: 1080 });
  });

  it('rejects anything else (SVG, HTML, truncated files)', () => {
    expect(imageInfo(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBeNull();
    expect(imageInfo(Buffer.from('<html><script>alert(1)</script>'))).toBeNull();
    expect(imageInfo(Buffer.from([0xff, 0xd8, 0x00]))).toBeNull();
  });
});

describe('brandCues', () => {
  it('keeps visual rules and the campaign, drops the rest, and stays short', () => {
    const rules = [
      { section: 'Colour', statement: 'Use teal #0FA3A3.' },
      { section: 'Legal', statement: 'Never promise returns.' },
      { section: 'Tone', statement: 'Photography should feel candid.' },
      ...Array.from({ length: 50 }, (_, i) => ({ section: 'Visual', statement: `Rule number ${i} about imagery and layout.` })),
    ];
    const cues = brandCues(rules, '  Spring\nsale ');
    expect(cues.startsWith('Brand guidelines: Use teal #0FA3A3.; Photography should feel candid.')).toBe(true);
    expect(cues).not.toContain('Never promise');
    expect(cues.endsWith('Campaign: Spring sale.')).toBe(true);
    expect(cues.length).toBeLessThan(700);
    expect(brandCues([], null)).toBe('');
  });
});

describe('parseReview', () => {
  it('extracts and validates JSON wrapped in prose or code fences', () => {
    const r = parseReview('```json\n{"summary":"ok","scores":{"brandAlignment":5,"clarity":"4","composition":2.4,"textLegibility":1}}\n```');
    expect(r).toEqual({ summary: 'ok', scores: { brandAlignment: 5, clarity: 4, composition: 2, textLegibility: 1 }, strengths: [], issues: [], suggestions: [] });
  });

  it('returns null for prose, broken JSON or out-of-range scores', () => {
    expect(parseReview('Looks great!')).toBeNull();
    expect(parseReview('{"summary": "x", "scores": {')).toBeNull();
    expect(parseReview('{"summary":"x","scores":{"brandAlignment":9,"clarity":1,"composition":1,"textLegibility":1}}')).toBeNull();
  });
});
