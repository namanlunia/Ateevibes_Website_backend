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
    const contentPrefix = file.buffer ? file.buffer.slice(0, 1024).toString('utf8').toLowerCase() : '';
    if (contentPrefix.includes('<svg') || contentPrefix.includes('<?xml')) {
      throw new BadRequestException('Only JPEG, PNG, and WEBP image files are permitted. SVG content is not allowed.');
    }

    const safeExt = ['.jpg', '.jpeg', '.png', '.webp'].includes(ext) ? ext : '.jpg';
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
