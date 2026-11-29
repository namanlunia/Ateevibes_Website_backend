import { BadRequestException } from '@nestjs/common';
import * as fs from 'fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MediaService } from '../src/modules/media/media.service';

describe('MediaService magic-byte upload validation', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const jpegHeader = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);
  const pngHeader = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
  const webpHeader = Buffer.from([
    0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
  ]);

  it('accepts valid JPEG, PNG, and WEBP magic-byte headers and derives extension from binary signature', async () => {
    vi.spyOn(fs.promises, 'writeFile').mockResolvedValue(undefined);
    const service = new MediaService();

    const jpgRes = await service.saveFile({
      originalname: 'photo.png',
      mimetype: 'image/jpeg',
      buffer: jpegHeader,
      size: jpegHeader.length,
    });
    expect(jpgRes.filename.endsWith('.jpg')).toBe(true);

    const pngRes = await service.saveFile({
      originalname: 'photo.jpg',
      mimetype: 'image/png',
      buffer: pngHeader,
      size: pngHeader.length,
    });
    expect(pngRes.filename.endsWith('.png')).toBe(true);

    const webpRes = await service.saveFile({
      originalname: 'photo.webp',
      mimetype: 'image/webp',
      buffer: webpHeader,
      size: webpHeader.length,
    });
    expect(webpRes.filename.endsWith('.webp')).toBe(true);
  });

  it('rejects plain text/HTML or mismatched binary signatures masquerading as image/jpeg', async () => {
    const writeSpy = vi.spyOn(fs.promises, 'writeFile').mockResolvedValue(undefined);
    const service = new MediaService();

    const spoofedHtml = Buffer.from('<script>alert(1)</script>paddingbytes', 'utf8');
    await expect(
      service.saveFile({
        originalname: 'avatar.jpg',
        mimetype: 'image/jpeg',
        buffer: spoofedHtml,
        size: spoofedHtml.length,
      }),
    ).rejects.toThrow(BadRequestException);

    // PNG bytes claiming to be image/jpeg
    await expect(
      service.saveFile({
        originalname: 'mismatched.jpg',
        mimetype: 'image/jpeg',
        buffer: pngHeader,
        size: pngHeader.length,
      }),
    ).rejects.toThrow(BadRequestException);

    // SVG masquerading as image/png
    const svgBuffer = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>', 'utf8');
    await expect(
      service.saveFile({
        originalname: 'icon.png',
        mimetype: 'image/png',
        buffer: svgBuffer,
        size: svgBuffer.length,
      }),
    ).rejects.toThrow(BadRequestException);

    expect(writeSpy).not.toHaveBeenCalled();
  });
});
