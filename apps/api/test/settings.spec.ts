import { describe, it, expect } from 'vitest';
import { SettingsService } from '../src/modules/settings/settings.service';

describe('SettingsService - Public Policy Accuracy', () => {
  const dummyPrisma = { isConnected: false } as any;
  const service = new SettingsService(dummyPrisma);

  it('contains authoritative return and exchange terms in default public settings', async () => {
    const settings = await service.getPublicSettings();
    expect(settings).toBeDefined();
    expect(typeof settings.returnPolicy).toBe('string');

    // Required policy facts
    expect(settings.returnPolicy).toContain('24 hours');
    expect(settings.returnPolicy).toContain('50 days');
    expect(settings.returnPolicy).toContain('₹250');

    // Forbidden legacy phrases
    expect(settings.returnPolicy).not.toContain('7-day');
    expect(settings.returnPolicy).not.toContain('7 day');
    expect(settings.returnPolicy).not.toContain('transit damage');
    expect(settings.returnPolicy).not.toContain('sales final unless');
  });
});
