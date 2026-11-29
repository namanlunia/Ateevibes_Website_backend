import { Injectable, BadRequestException } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';

@Injectable()
export class MediaService {
  private readonly uploadDir = path.resolve(process.cwd(), 'uploads');

  constructor() {
    if (!fs.existsSync(this.uploadDir)) {
      fs.mkdirSync(this.uploadDir, { recursive: true });
    }
  }

  private detectImageFormat(buffer?: Buffer): 'jpeg' | 'png' | 'webp' | null {
    if (!buffer || buffer.length < 12) return null;

    // JPEG magic bytes: FF D8 FF
    if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
      return 'jpeg';
    }

    // PNG magic bytes: 89 50 4E 47 0D 0A 1A 0A
    if (
      buffer[0] === 0x89 &&
      buffer[1] === 0x50 &&
      buffer[2] === 0x4e &&
      buffer[3] === 0x47 &&
      buffer[4] === 0x0d &&
      buffer[5] === 0x0a &&
      buffer[6] === 0x1a &&
      buffer[7] === 0x0a
    ) {
      return 'png';
    }

    // WEBP magic bytes: RIFF....WEBP
    if (
      buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buffer.subarray(8, 12).toString('ascii') === 'WEBP'
    ) {
      return 'webp';
    }

    return null;
  }

  async saveFile(file: { originalname: string; mimetype: string; buffer: Buffer; size: number }) {
    const allowedMimes = ['image/jpeg', 'image/png', 'image/webp'];
    const lowerMime = (file.mimetype || '').toLowerCase();
    const ext = path.extname(file.originalname || '').toLowerCase();

    if (
      lowerMime.includes('svg') ||
      ext === '.svg' ||
      !allowedMimes.includes(lowerMime)
    ) {
      throw new BadRequestException('Only JPEG, PNG, and WEBP image files are permitted. SVG uploads are not allowed.');
    }

    if (file.size > 5 * 1024 * 1024) {
      throw new BadRequestException('File size must not exceed 5MB.');
    }

    // Check file content signature for SVG (e.g. <?xml, <svg)
    const contentPrefix = file.buffer ? file.buffer.subarray(0, 1024).toString('utf8').toLowerCase() : '';
    if (contentPrefix.includes('<svg') || contentPrefix.includes('<?xml')) {
      throw new BadRequestException('Only JPEG, PNG, and WEBP image files are permitted. SVG content is not allowed.');
    }

    // Validate binary magic bytes and verify format matches claimed MIME type
    const detectedFormat = this.detectImageFormat(file.buffer);
    const mimeToFormat: Record<string, 'jpeg' | 'png' | 'webp'> = {
      'image/jpeg': 'jpeg',
      'image/png': 'png',
      'image/webp': 'webp',
    };

    if (!detectedFormat || mimeToFormat[lowerMime] !== detectedFormat) {
      throw new BadRequestException('Invalid image file signature. Uploaded binary does not match claimed JPEG/PNG/WEBP format.');
    }

    const extByFormat: Record<'jpeg' | 'png' | 'webp', string> = {
      jpeg: '.jpg',
      png: '.png',
      webp: '.webp',
    };
    const safeExt = extByFormat[detectedFormat];
    const randomName = `${Date.now()}-${crypto.randomBytes(8).toString('hex')}${safeExt}`;
    const filePath = path.join(this.uploadDir, randomName);

    await fs.promises.writeFile(filePath, file.buffer);

    return {
      url: `/uploads/${randomName}`,
      filename: randomName,
      mimetype: lowerMime,
      size: file.size,
    };
  }
}
